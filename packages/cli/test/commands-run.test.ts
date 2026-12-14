import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { ModelProfile } from '@xiaolu-agent/core';
import type { FakeModelServer, FakeScript } from '@xiaolu-agent/fake-model';
import { afterEach, describe, expect, it } from 'vitest';

import { createCredentialStore, createMemoryCredentialStore } from '../src/index.js';
import type { CliHarness, RunOverrides } from './support/cli.js';
import {
  createCliHarness,
  parseObject,
  removeTemporaryDirectories,
  writeUserConfig,
} from './support/cli.js';
import {
  closeFakeModels,
  FAKE_KEY_ENV,
  fakeModelProfile,
  fakeProvider,
  recordOf,
  requestBodyOf,
  startFakeModelFor,
  waitUntil,
} from './support/run.js';

const OTHER_KEY_ENV = 'XIAOLU_RUN_TEST_OTHER_KEY';
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_BASE64 = PNG_BYTES.toString('base64');
const PDF_BYTES = Buffer.from('%PDF-1.4 a tiny pdf', 'utf8');
const PDF_BASE64 = PDF_BYTES.toString('base64');
/** 流到一半留出的空档：给测试在这段时间里按 Ctrl-C。 */
const SLOW_CHUNK_DELAY_MS = 800;
/** 带空档的那条流要跑完至少需要上面那么多时间，测试时限留足余量。 */
const CANCEL_TEST_TIMEOUT_MS = 10_000;

/** 级别型模型，也是默认模型：能读图片与 PDF，听不了音频。 */
const REASONING_MODEL = fakeModelProfile();
/** 开关型模型：看不了图片，也读不了 PDF。 */
const SWITCH_MODEL = fakeModelProfile({
  id: 'plain',
  reasoning: 'onoff',
  supportsImageInput: false,
  supportsFileInput: false,
});

const USAGE_FRAME = {
  usage: {
    prompt_tokens: 12,
    completion_tokens: 340,
    total_tokens: 352,
    completion_tokens_details: { reasoning_tokens: 210 },
  },
};

/** 先想一下，再分两段回答，带用量。 */
const HELLO_STREAM: FakeScript[number] = {
  kind: 'stream',
  chunks: [
    { delta: { reasoning_content: '想一想' } },
    { delta: { content: '你' } },
    { delta: { content: '好' } },
    USAGE_FRAME,
    { finish: 'stop' },
    'done',
  ],
};

/** 只回答，不给用量。 */
const BARE_STREAM: FakeScript[number] = {
  kind: 'stream',
  chunks: [{ delta: { content: '好' } }, { finish: 'stop' }, 'done'],
};

/** 限流，并让客户端 2 秒后再来。 */
const RATE_LIMITED: FakeScript[number] = {
  kind: 'json',
  status: 429,
  headers: { 'retry-after': '2' },
  body: { error: { message: 'slow down', type: 'rate_limit_error' } },
};

/** 限流，但要等 60 秒：网关不等，直接放弃这个模型去试下一个。 */
const GIVE_UP_RATE_LIMITED: FakeScript[number] = {
  kind: 'json',
  status: 429,
  headers: { 'retry-after': '60' },
  body: { error: { message: 'slow down', type: 'rate_limit_error' } },
};

const AUTH_FAILED: FakeScript[number] = {
  kind: 'json',
  status: 401,
  body: { error: { message: 'Invalid API key', type: 'authentication_error' } },
};

afterEach(async () => {
  await closeFakeModels();
  removeTemporaryDirectories();
});

interface RunSandbox {
  readonly server: FakeModelServer;
  readonly harness: CliHarness;
}

/** 起假模型，并写一份指向它的用户级配置。 */
async function startRunSandbox(
  script: FakeScript,
  configOf: (server: FakeModelServer) => unknown = defaultConfig,
): Promise<RunSandbox> {
  const server = await startFakeModelFor(script);
  const harness = createCliHarness(sandbox => {
    writeUserConfig(sandbox, JSON.stringify(configOf(server)));
  });
  return { server, harness };
}

/** 厂商 fake 带两个模型，任务 loop 默认用 fake/x。 */
function defaultConfig(server: FakeModelServer): unknown {
  return {
    providers: { fake: fakeProvider(server.url, [REASONING_MODEL, SWITCH_MODEL]) },
    models: { main: { use: 'fake/x' } },
    tasks: { loop: 'main' },
  };
}

/** fake/x 为主模型，other/y 为回退模型。 */
function configWithFallback(
  server: FakeModelServer,
  options: { readonly model?: ModelProfile; readonly envName?: string } = {},
): unknown {
  const fallback = fakeProvider(server.url, [options.model ?? fakeModelProfile({ id: 'y' })]);
  return {
    providers: {
      fake: fakeProvider(server.url, [REASONING_MODEL]),
      other: { ...fallback, apiKeyEnv: options.envName ?? FAKE_KEY_ENV },
    },
    models: { main: { use: 'fake/x', fallbacks: ['other/y'] } },
    tasks: { loop: 'main' },
  };
}

/** 进程环境里带着 fake 与 other 的 key；不要哪一家就把它从表里去掉。 */
function withKeys(envNames: readonly string[] = [FAKE_KEY_ENV]): RunOverrides {
  const env: Record<string, string | undefined> = {};
  for (const envName of envNames) env[envName] = 'test-key';
  return { env };
}

function stderrText(harness: CliHarness): string {
  return harness.stderr.join('');
}

/** 往临时 home 里放一个文件，返回它的路径。 */
function putFile(harness: CliHarness, name: string, bytes: Buffer): string {
  const path = join(harness.sandbox.home, name);
  writeFileSync(path, bytes);
  return path;
}

/** 一个每次读数都往后走一步的时钟，读数用完后停在最后一个。 */
function sequenceClock(...readings: readonly number[]): () => number {
  let next = 0;
  return () => {
    const reading = readings[next] ?? readings[readings.length - 1] ?? 0;
    next += 1;
    return reading;
  };
}

/** diagnostics 里每个事件的类型，以及它是第几次尝试。 */
function diagnosticsOutline(document: Record<string, unknown>): readonly (readonly unknown[])[] {
  const diagnostics = document['diagnostics'];
  if (!Array.isArray(diagnostics)) throw new Error('diagnostics 不是数组');
  return diagnostics.map(event => {
    const record = recordOf(event, 'diagnostics 里的事件');
    return [record['type'], record['attempt']];
  });
}

describe('run：回答与摘要', () => {
  it('回答实时写到标准输出，末尾补一个换行；用量与费用的摘要写到标准错误', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);

    expect(await harness.run(['run', '你好'], withKeys())).toBe(0);

    expect(harness.stdout).toEqual(['你', '好', '\n']);
    // 单价 in 1 / out 2（每 100 万 token）：12 × 1 + 340 × 2 = 692，即 $0.000692。
    expect(harness.stderr).toEqual([
      'x via fake · 0.0s · in 12 / out 340（reasoning 210）· $0.000692\n',
    ]);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.headers.authorization).toBe('Bearer test-key');
    expect(requestBodyOf(server)).toMatchObject({
      model: 'x',
      stream: true,
      messages: [{ role: 'user', content: '你好' }],
    });
  });

  it('摘要里的用时取自时钟', async () => {
    const { harness } = await startRunSandbox([HELLO_STREAM]);

    await harness.run(['run', '你好'], { ...withKeys(), now: sequenceClock(0, 3200) });

    expect(harness.stderr).toEqual([
      'x via fake · 3.2s · in 12 / out 340（reasoning 210）· $0.000692\n',
    ]);
  });

  it('金额为 0 显示 $0；没有单价显示 cost unknown；厂商没给用量时不估费用', async () => {
    const free = fakeModelProfile({ id: 'free', cost: { input: 0, output: 0 } });
    const unpriced = fakeModelProfile({ id: 'unpriced', cost: undefined });
    const { harness } = await startRunSandbox(
      [HELLO_STREAM, HELLO_STREAM, BARE_STREAM],
      server => ({
        providers: { fake: fakeProvider(server.url, [free, unpriced, REASONING_MODEL]) },
        tasks: { loop: 'fake/free' },
      }),
    );

    expect(await harness.run(['run', '你好'], withKeys())).toBe(0);
    expect(await harness.run(['run', '你好', '--model', 'fake/unpriced'], withKeys())).toBe(0);
    expect(await harness.run(['run', '你好', '--model', 'fake/x'], withKeys())).toBe(0);

    expect(harness.stderr).toEqual([
      'free via fake · 0.0s · in 12 / out 340（reasoning 210）· $0\n',
      'unpriced via fake · 0.0s · in 12 / out 340（reasoning 210）· cost unknown\n',
      'x via fake · 0.0s · in - / out - · cost unknown\n',
    ]);
  });

  it('--system、--max-tokens、--effort 进请求体', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);

    const exitCode = await harness.run(
      ['run', '你好', '--system', '要简短', '--max-tokens', '100', '--effort', 'low'],
      withKeys(),
    );

    expect(exitCode).toBe(0);
    expect(requestBodyOf(server)).toMatchObject({
      max_tokens: 100,
      thinking: { type: 'enabled' },
      reasoning_effort: 'low',
      messages: [
        { role: 'system', content: '要简短' },
        { role: 'user', content: '你好' },
      ],
    });
  });

  it('--thinking off 打到开关型模型：请求体里带 thinking.type=disabled', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);

    const exitCode = await harness.run(
      ['run', '你好', '--model', 'fake/plain', '--thinking', 'off'],
      withKeys(),
    );

    expect(exitCode).toBe(0);
    expect(requestBodyOf(server)).toMatchObject({
      model: 'plain',
      thinking: { type: 'disabled' },
    });
  });

  it('本地图片读成 base64、图片地址原样转发，都排在提示词前面', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);
    const imagePath = putFile(harness, 'photo.png', PNG_BYTES);

    const exitCode = await harness.run(
      ['run', '图里是什么', '--image', imagePath, '--image', 'https://example.com/cat.jpg'],
      withKeys(),
    );

    expect(exitCode).toBe(0);
    expect(requestBodyOf(server)).toMatchObject({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_BASE64}` } },
            { type: 'image_url', image_url: { url: 'https://example.com/cat.jpg' } },
            { type: 'text', text: '图里是什么' },
          ],
        },
      ],
    });
  });

  it('--file 读 PDF：文件块带文件名与字节', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);
    const pdfPath = putFile(harness, 'note.pdf', PDF_BYTES);

    const exitCode = await harness.run(['run', '讲了什么', '--file', pdfPath], withKeys());

    expect(exitCode).toBe(0);
    expect(requestBodyOf(server)).toMatchObject({
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'file',
              file: {
                filename: 'note.pdf',
                file_data: `data:application/pdf;base64,${PDF_BASE64}`,
              },
            },
            { type: 'text', text: '讲了什么' },
          ],
        },
      ],
    });
  });

  it('--audio 读 wav：模型收得了音频时按音频块发出', async () => {
    const ears = fakeModelProfile({ id: 'ears', supportsAudioInput: true });
    const { server, harness } = await startRunSandbox([HELLO_STREAM], server => ({
      providers: { fake: fakeProvider(server.url, [ears]) },
      tasks: { loop: 'fake/ears' },
    }));
    const audioPath = putFile(harness, 'sound.wav', Buffer.from('RIFF'));

    const exitCode = await harness.run(['run', '说了什么', '--audio', audioPath], withKeys());

    expect(exitCode).toBe(0);
    expect(requestBodyOf(server)).toMatchObject({
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'input_audio',
              input_audio: { data: Buffer.from('RIFF').toString('base64'), format: 'wav' },
            },
            { type: 'text', text: '说了什么' },
          ],
        },
      ],
    });
  });

  it('凭证从存储里取出后，请求头带上它', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);
    const credentialStore = createMemoryCredentialStore({ [FAKE_KEY_ENV]: 'from-store' });

    const exitCode = await harness.run(['run', '你好'], { credentialStore });

    expect(exitCode).toBe(0);
    expect(server.requests[0]?.headers.authorization).toBe('Bearer from-store');
  });
});

describe('run：--json', () => {
  it('标准输出只有一条 JSON；重试这类过程信息不写标准错误，只进 diagnostics', async () => {
    const { harness } = await startRunSandbox([RATE_LIMITED, HELLO_STREAM]);

    expect(await harness.run(['run', '你好', '--json'], withKeys())).toBe(0);

    expect(harness.stderr).toEqual([]);
    expect(harness.stdout).toHaveLength(1);
    const document = parseObject(harness.outputText(), 'run --json 的输出');
    expect(document).toMatchObject({
      text: '你好',
      reasoning: '想一想',
      usage: { inputTokens: 12, outputTokens: 340, reasoningTokens: 210 },
      model: { provider: 'fake', model: 'x' },
      finish: 'stop',
      durationMs: 0,
    });
    const cost = recordOf(document['cost'], 'cost');
    expect(cost['total']).toBeCloseTo(0.000692, 12);
    expect(diagnosticsOutline(document)).toEqual([
      ['attempt', 1],
      ['retry', 1],
      ['attempt', 2],
    ]);
  });

  it('厂商没给用量、模型没有单价：usage 与 cost 是 null', async () => {
    const { harness } = await startRunSandbox([BARE_STREAM], server => ({
      providers: {
        fake: fakeProvider(server.url, [fakeModelProfile({ id: 'x', cost: undefined })]),
      },
      tasks: { loop: 'fake/x' },
    }));

    expect(await harness.run(['run', '你好', '--json'], withKeys())).toBe(0);

    const document = parseObject(harness.outputText(), 'run --json 的输出');
    expect(document).toMatchObject({
      text: '好',
      reasoning: '',
      usage: null,
      cost: null,
      finish: 'stop',
    });
    expect(diagnosticsOutline(document)).toEqual([['attempt', 1]]);
  });
});

describe('run：重试与回退', () => {
  it('限流后重试：标准错误写一行重试，第二次成功', async () => {
    const { server, harness } = await startRunSandbox([RATE_LIMITED, HELLO_STREAM]);

    expect(await harness.run(['run', '你好'], withKeys())).toBe(0);

    expect(server.requests).toHaveLength(2);
    expect(harness.stderr[0]?.trimEnd()).toMatch(/^↻ 重试 1\/3：rate-limit，[0-9]+\.[0-9]s 后$/);
    expect(harness.stderr[1]).toMatch(/^x via fake · /);
  });

  it('主模型被放弃后回退：写一行回退，回答与摘要都来自回退模型', async () => {
    const { server, harness } = await startRunSandbox(
      [GIVE_UP_RATE_LIMITED, HELLO_STREAM],
      server => ({
        providers: { fake: fakeProvider(server.url, [REASONING_MODEL, SWITCH_MODEL]) },
        models: { main: { use: 'fake/x', fallbacks: ['fake/plain'] } },
        tasks: { loop: 'main' },
      }),
    );

    expect(await harness.run(['run', '你好'], withKeys())).toBe(0);

    expect(harness.stdout).toEqual(['你', '好', '\n']);
    expect(harness.stderr).toEqual([
      '⤷ 回退 → fake/plain：rate-limit\n',
      'plain via fake · 0.0s · in 12 / out 340（reasoning 210）· $0.000692\n',
    ]);
    expect(requestBodyOf(server, 1)).toMatchObject({ model: 'plain' });
  });
});

describe('run：发请求前的检查', () => {
  it('主模型没有凭证：返回 2，说清去哪里存 key，请求不发出去', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);

    expect(await harness.run(['run', '你好'])).toBe(2);

    expect(harness.stdout).toEqual([]);
    expect(stderrText(harness)).toContain('请求发不出去（1 条）：');
    expect(stderrText(harness)).toContain(`fake/x 没有凭证：环境变量 ${FAKE_KEY_ENV} 没有设置`);
    expect(stderrText(harness)).toContain('xiaolu-agent auth login fake');
    expect(server.requests).toHaveLength(0);
  });

  it('环境变量里只有空白：视同没有凭证', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);

    expect(await harness.run(['run', '你好'], { env: { [FAKE_KEY_ENV]: '   ' } })).toBe(2);

    expect(stderrText(harness)).toContain('没有凭证');
    expect(server.requests).toHaveLength(0);
  });

  it('.env 对其他用户可读：返回 2，附上修复命令', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);
    mkdirSync(dirname(harness.sandbox.dotenvFile), { recursive: true });
    writeFileSync(harness.sandbox.dotenvFile, `${FAKE_KEY_ENV}=from-dotenv\n`);
    chmodSync(harness.sandbox.dotenvFile, 0o644);
    // 用真实的凭证存储（不挂钥匙串）才会去读 .env；平台参数写死，三个平台上都按有权限位来检查。
    const credentialStore = createCredentialStore({
      platform: 'darwin',
      env: {},
      homeDir: harness.sandbox.home,
    });

    expect(await harness.run(['run', '你好'], { credentialStore })).toBe(2);

    expect(stderrText(harness)).toContain('请求发不出去（1 条）：');
    expect(stderrText(harness)).toContain('chmod 600');
    expect(server.requests).toHaveLength(0);
  });

  it('回退模型没有凭证：提示一行并跳过它；主模型失败后没有回退可用，返回 3', async () => {
    const { server, harness } = await startRunSandbox([GIVE_UP_RATE_LIMITED], server =>
      configWithFallback(server, { envName: OTHER_KEY_ENV }),
    );

    expect(await harness.run(['run', '你好'], withKeys())).toBe(3);

    expect(harness.stderr[0]).toBe(
      `⤷ 不用回退模型 other/y：没有凭证（环境变量 ${OTHER_KEY_ENV} 没有设置）\n`,
    );
    expect(harness.stderr[1]).toMatch(
      /^模型错误：限流且重试耗尽：稍后再试或换默认模型 · rate-limit：/,
    );
    // 只有主模型那一次：回退模型没有被尝试。
    expect(server.requests).toHaveLength(1);
  });

  it('两家都有凭证时回退模型照常顶上', async () => {
    const { server, harness } = await startRunSandbox(
      [GIVE_UP_RATE_LIMITED, HELLO_STREAM],
      server => configWithFallback(server, { envName: OTHER_KEY_ENV }),
    );

    expect(await harness.run(['run', '你好'], withKeys([FAKE_KEY_ENV, OTHER_KEY_ENV]))).toBe(0);

    expect(harness.stderr[0]).toBe('⤷ 回退 → other/y：rate-limit\n');
    expect(requestBodyOf(server, 1)).toMatchObject({ model: 'y' });
  });

  it('回退模型收不了 --effort：提示一行并跳过它，主模型照常回答', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM], server =>
      configWithFallback(server, { model: fakeModelProfile({ id: 'y', reasoning: 'onoff' }) }),
    );

    expect(await harness.run(['run', '你好', '--effort', 'low'], withKeys())).toBe(0);

    expect(harness.stderr[0]).toBe(
      '⤷ 不用回退模型 other/y：y 不支持按级别控制思考；这个模型用 --thinking on|off 控制思考\n',
    );
    expect(requestBodyOf(server)).toMatchObject({ reasoning_effort: 'low' });
  });

  it('回退模型收不了这次的图片：同样跳过并提示', async () => {
    const { harness } = await startRunSandbox([HELLO_STREAM], server =>
      configWithFallback(server, {
        model: fakeModelProfile({ id: 'y', supportsImageInput: false }),
      }),
    );
    const imagePath = putFile(harness, 'photo.png', PNG_BYTES);

    expect(await harness.run(['run', '看看', '--image', imagePath], withKeys())).toBe(0);

    expect(harness.stderr[0]).toBe('⤷ 不用回退模型 other/y：y 不支持图片输入\n');
  });

  it('任务没有绑定模型、也没给 --model：返回 2，提示两条出路', async () => {
    const harness = createCliHarness();

    expect(await harness.run(['run', '你好'])).toBe(2);

    expect(stderrText(harness)).toContain('任务 loop 没有绑定模型');
    expect(stderrText(harness)).toContain('--model');
    expect(stderrText(harness)).toContain('xiaolu-agent auth login');
  });

  it('--task 指向没有绑定的任务：同样返回 2，点名那个任务', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);

    expect(await harness.run(['run', '你好', '--task', 'review'], withKeys())).toBe(2);

    expect(stderrText(harness)).toContain('任务 review 没有绑定模型');
    expect(server.requests).toHaveLength(0);
  });

  it('主模型不支持图片输入：返回 2，点名模型与模态', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);
    const imagePath = putFile(harness, 'photo.png', PNG_BYTES);

    expect(
      await harness.run(['run', '看看', '--model', 'fake/plain', '--image', imagePath], withKeys()),
    ).toBe(2);

    expect(stderrText(harness)).toContain('plain 不支持图片输入');
    expect(server.requests).toHaveLength(0);
  });

  it('没有模型表的厂商按保守能力位：图片输入同样被拦', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM], server => ({
      providers: {
        anywhere: { kind: 'openai-compatible', baseUrl: server.url, apiKeyEnv: FAKE_KEY_ENV },
      },
    }));
    const imagePath = putFile(harness, 'photo.png', PNG_BYTES);

    expect(
      await harness.run(
        ['run', '看看', '--model', 'anywhere/llama3', '--image', imagePath],
        withKeys(),
      ),
    ).toBe(2);

    expect(stderrText(harness)).toContain('llama3 不支持图片输入');
    expect(server.requests).toHaveLength(0);
  });

  it('--thinking off 打到级别型模型：返回 2，提示改用 --effort low', async () => {
    const harness = createCliHarness();

    // 只用内置注册表：检查发生在找凭证之前，请求也不会发往智谱的真实地址。
    expect(
      await harness.run([
        'run',
        '你好',
        '--model',
        'zhipuai-coding-plan/glm-5.4',
        '--thinking',
        'off',
      ]),
    ).toBe(2);

    expect(stderrText(harness)).toContain(
      'glm-5.4 用级别控制思考，不支持 --thinking；想少思考请用 --effort low',
    );
  });

  it('--effort 打到开关型模型：返回 2，提示改用 --thinking', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);

    expect(
      await harness.run(['run', '你好', '--model', 'fake/plain', '--effort', 'low'], withKeys()),
    ).toBe(2);

    expect(stderrText(harness)).toContain(
      'plain 不支持按级别控制思考；这个模型用 --thinking on|off 控制思考',
    );
    expect(server.requests).toHaveLength(0);
  });

  it.each(['--audio', '--file'])('%s 收到地址：返回 2，说明只能读本地文件', async flag => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);
    const extension = flag === '--audio' ? 'mp3' : 'pdf';

    expect(
      await harness.run(['run', '你好', flag, `https://example.com/a.${extension}`], withKeys()),
    ).toBe(2);

    expect(stderrText(harness)).toContain(`${flag} 不接受地址`);
    expect(stderrText(harness)).toContain('只能读本地文件');
    expect(server.requests).toHaveLength(0);
  });

  it('媒体文件读不进来：返回 2，带上原因', async () => {
    const { server, harness } = await startRunSandbox([HELLO_STREAM]);

    expect(await harness.run(['run', '看看', '--image', 'missing.png'], withKeys())).toBe(2);

    expect(stderrText(harness)).toContain('--image 的值读不进来：找不到文件：missing.png');
    expect(server.requests).toHaveLength(0);
  });

  it('配置文件有问题：逐条报出并返回 2', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, '{ 这不是合法的 JSONC');
    });

    expect(await harness.run(['run', '你好'], withKeys())).toBe(2);

    expect(stderrText(harness)).toContain('配置有问题（');
    expect(stderrText(harness)).toContain('不是合法的 JSONC');
  });
});

describe('run：模型出错', () => {
  it('401：返回 3，提示检查 key', async () => {
    const { harness } = await startRunSandbox([AUTH_FAILED]);

    expect(await harness.run(['run', '你好'], withKeys())).toBe(3);

    expect(harness.stdout).toEqual([]);
    expect(harness.stderr).toEqual([
      '模型错误：认证失败：检查 key（xiaolu-agent auth login 或环境变量） · auth：Invalid API key\n',
    ]);
  });

  it('限流重试耗尽：返回 3，同一个模型一共试了 4 次', async () => {
    const { server, harness } = await startRunSandbox([
      RATE_LIMITED,
      RATE_LIMITED,
      RATE_LIMITED,
      RATE_LIMITED,
    ]);

    expect(await harness.run(['run', '你好'], withKeys())).toBe(3);

    expect(server.requests).toHaveLength(4);
    expect(harness.stderr).toHaveLength(4);
    expect(harness.stderr[2]).toMatch(/^↻ 重试 3\/3：rate-limit，/);
    expect(harness.stderr[3]).toBe(
      '模型错误：限流且重试耗尽：稍后再试或换默认模型 · rate-limit：slow down\n',
    );
  });

  it('回答写到一半流里出错：返回 3，已写出的回答保留', async () => {
    const { harness } = await startRunSandbox([
      {
        kind: 'stream',
        chunks: [
          { delta: { content: '第一段' } },
          { raw: { error: { code: 'invalid_request_error', message: '中途出错' } } },
        ],
      },
    ]);

    expect(await harness.run(['run', '你好'], withKeys())).toBe(3);

    expect(harness.stdout).toEqual(['第一段', '\n']);
    expect(harness.stderr).toEqual(['模型错误：请求被拒绝：中途出错\n']);
  });

  it('--debug：连堆栈一起写到标准错误', async () => {
    const { harness } = await startRunSandbox([AUTH_FAILED]);

    expect(await harness.run(['run', '你好', '--debug'], withKeys())).toBe(3);

    expect(harness.stderr).toHaveLength(2);
    expect(harness.stderr[0]).toMatch(/^模型错误：认证失败/);
    expect(harness.stderr[1]).toContain('Invalid API key');
    expect(harness.stderr[1]).toContain('at mapHttpError');
  });
});

describe('run：取消', () => {
  /** 第一段立刻到，第二段要等一会儿：留出按 Ctrl-C 的空档。 */
  const SLOW_STREAM: FakeScript = [
    {
      kind: 'stream',
      chunks: [
        { delta: { content: '第一段' } },
        { delta: { content: '第二段' }, delayMs: SLOW_CHUNK_DELAY_MS },
        { finish: 'stop' },
        'done',
      ],
    },
  ];

  /** 第一块正文要等一会儿才来：留出在回答开始之前按 Ctrl-C 的空档。 */
  const SLOW_FIRST_STREAM: FakeScript = [
    {
      kind: 'stream',
      chunks: [
        { delta: { content: '太晚了' }, delayMs: SLOW_CHUNK_DELAY_MS },
        { finish: 'stop' },
        'done',
      ],
    },
  ];

  /** 跑到第一段回答写出来后按下 Ctrl-C，返回这次命令的退出码。 */
  async function runUntilInterrupted(
    harness: CliHarness,
    argv: readonly string[],
  ): Promise<number> {
    let interrupt: (() => void) | undefined;
    const running = harness.run(argv, {
      ...withKeys(),
      onInterrupt: handler => {
        interrupt = handler;
      },
    });
    await waitUntil(() => harness.outputText().includes('第一段') || harness.stderr.length > 0);
    if (interrupt === undefined) throw new Error('命令没有登记 Ctrl-C 的处理函数');
    interrupt();
    return running;
  }

  /** 回答还没开始写就按下 Ctrl-C：命令一登记处理函数就按，返回这次命令的退出码。 */
  async function interruptBeforeAnswer(
    harness: CliHarness,
    argv: readonly string[],
  ): Promise<number> {
    let interrupt: (() => void) | undefined;
    const running = harness.run(argv, {
      ...withKeys(),
      onInterrupt: handler => {
        interrupt = handler;
      },
    });
    await waitUntil(() => interrupt !== undefined, 5000, '等命令登记 Ctrl-C 的处理函数');
    if (interrupt === undefined) throw new Error('命令没有登记 Ctrl-C 的处理函数');
    interrupt();
    return running;
  }

  it(
    '流到一半按 Ctrl-C：输出"已取消"、返回 130，已写出的回答保留',
    async () => {
      const { harness } = await startRunSandbox(SLOW_STREAM);

      expect(await runUntilInterrupted(harness, ['run', '你好'])).toBe(130);

      expect(harness.stdout).toEqual(['第一段', '\n']);
      expect(harness.stderr).toEqual(['已取消\n']);
    },
    CANCEL_TEST_TIMEOUT_MS,
  );

  it(
    '--json 时取消：标准输出什么都没有',
    async () => {
      const { harness } = await startRunSandbox(SLOW_STREAM);

      // --json 不实时写回答，只能等到请求发出去再按。
      expect(await interruptBeforeAnswer(harness, ['run', '你好', '--json'])).toBe(130);

      expect(harness.stdout).toEqual([]);
      expect(harness.stderr).toEqual(['\n', '已取消\n']);
    },
    CANCEL_TEST_TIMEOUT_MS,
  );

  it(
    '回答还没写出来就按 Ctrl-C：标准输出什么都没有，标准错误上先换行再写"已取消"',
    async () => {
      const { harness } = await startRunSandbox(SLOW_FIRST_STREAM);

      expect(await interruptBeforeAnswer(harness, ['run', '你好'])).toBe(130);

      expect(harness.stdout).toEqual([]);
      // 终端在 Ctrl-C 后只回显一个 ^C、不换行，所以这里先补一个换行。
      expect(harness.stderr).toEqual(['\n', '已取消\n']);
    },
    CANCEL_TEST_TIMEOUT_MS,
  );
});

describe('run：用法', () => {
  it('--thinking 与 --effort 同时给：返回 1', async () => {
    const harness = createCliHarness();

    expect(await harness.run(['run', '你好', '--thinking', 'off', '--effort', 'low'])).toBe(1);

    expect(stderrText(harness)).toContain('两个选项不能同时用');
  });

  it('缺少提示词：返回 1', async () => {
    const harness = createCliHarness();

    expect(await harness.run(['run'])).toBe(1);

    expect(stderrText(harness)).toContain('缺少必填参数');
  });

  it.each(['abc', '0', '-5', '1.5'])('--max-tokens %s 不是正整数：返回 1', async value => {
    const harness = createCliHarness();

    expect(await harness.run(['run', '你好', '--max-tokens', value])).toBe(1);

    expect(stderrText(harness)).toContain('要填一个正整数');
  });

  it('--effort 的值不合法：返回 1，列出可选值', async () => {
    const harness = createCliHarness();

    expect(await harness.run(['run', '你好', '--effort', 'bogus'])).toBe(1);

    expect(stderrText(harness)).toContain('--effort 只能是 none / minimal / low / medium / high');
  });
});
