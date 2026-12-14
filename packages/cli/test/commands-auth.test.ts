import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { CredentialStore } from '../src/index.js';
import { createCredentialStore, createMemoryCredentialStore } from '../src/index.js';
import type { PromptScript, Sandbox, SelectCall } from './support/cli.js';
import {
  createCliHarness,
  DOTENV_PLATFORM,
  fakeKeychain,
  outputLines,
  readUserConfig,
  removeTemporaryDirectories,
  scriptedPrompt,
  writeUserConfig,
} from './support/cli.js';

const LINE_FEED = String.fromCharCode(10);
const TEST_SECRET = 'sk-test-secret-value';
const ZHIPU = 'zhipuai-coding-plan';
const KIMI_DEFAULT = 'kimi/kimi-k3';

const CONFIG_WITH_OLD_DEFAULT = [
  '// 我的配置：别删这行注释',
  '{',
  '  "models": {',
  `    "main": { "use": "${KIMI_DEFAULT}" }`,
  '  },',
  '  "tasks": { "loop": "main" },',
  '  "providers": {}',
  '}',
  '',
].join(LINE_FEED);

afterEach(removeTemporaryDirectories);

/** 在一次选择里挑出指定值的选项；没有就让测试失败。 */
function pick(call: SelectCall, value: string): string {
  const option = call.options.find(candidate => candidate.value === value);
  if (option === undefined) {
    throw new Error(
      `选项里没有 ${value}：${call.options.map(candidate => candidate.value).join(', ')}`,
    );
  }
  return option.value;
}

/** 有终端、按脚本回答的运行参数。 */
function interactive(script: PromptScript): {
  readonly isTTY: true;
  readonly prompt: ReturnType<typeof scriptedPrompt>;
} {
  return { isTTY: true, prompt: scriptedPrompt(script) };
}

function writeDotenv(sandbox: Sandbox, text: string, mode: number = 0o600): void {
  const path = sandbox.dotenvFile;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  if (process.platform !== 'win32') chmodSync(path, mode);
}

describe('auth login', () => {
  it('全流程：存 key、设默认模型；配置里的注释与其他内容原样保留', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_OLD_DEFAULT);
    });
    const prompt = scriptedPrompt({
      password: [TEST_SECRET],
      confirm: [true],
      select: [call => pick(call, 'glm-5.4')],
    });
    const store = createMemoryCredentialStore();

    const exitCode = await harness.run(['auth', 'login', ZHIPU], {
      isTTY: true,
      prompt,
      credentialStore: store,
    });

    expect(exitCode).toBe(0);
    expect(store.entries.get('ZHIPU_API_KEY')).toEqual({ value: TEST_SECRET, source: 'keychain' });
    const text = readFileSync(harness.sandbox.userConfig, 'utf8');
    expect(text).toContain('// 我的配置：别删这行注释');
    expect(readUserConfig(harness.sandbox)['models']).toEqual({
      main: { use: `${ZHIPU}/glm-5.4` },
    });
    expect(readUserConfig(harness.sandbox)['tasks']).toEqual({ loop: 'main' });
    expect(prompt.confirmTitles).toEqual([
      `已经有默认模型 ${KIMI_DEFAULT}；要换成 ${ZHIPU} 下的模型吗？`,
    ]);
    expect(prompt.selectCalls[0]?.title).toBe('用哪个模型做默认模型？');
    expect(harness.outputText()).toContain('已把 ZHIPU_API_KEY 存进钥匙串');
    expect(harness.outputText()).toContain(`已把默认模型设为 ${ZHIPU}/glm-5.4`);
    expect(harness.outputText()).not.toContain(TEST_SECRET);
    expect(harness.stderr).toEqual([]);
  });

  it('不设置默认模型时只存 key，原来的默认模型不动', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_OLD_DEFAULT);
    });
    const store = createMemoryCredentialStore();
    const prompt = scriptedPrompt({ password: [TEST_SECRET], confirm: [false] });

    const exitCode = await harness.run(['auth', 'login', ZHIPU], {
      isTTY: true,
      prompt,
      credentialStore: store,
    });

    expect(exitCode).toBe(0);
    expect(store.entries.get('ZHIPU_API_KEY')?.value).toBe(TEST_SECRET);
    expect(readUserConfig(harness.sandbox)['models']).toEqual({ main: { use: KIMI_DEFAULT } });
    expect(prompt.selectCalls).toEqual([]);
  });

  it('选默认模型时取消：key 已经存了，默认模型不变', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_OLD_DEFAULT);
    });
    const store = createMemoryCredentialStore();

    const exitCode = await harness.run(['auth', 'login', ZHIPU], {
      ...interactive({ password: [TEST_SECRET], confirm: [true], select: [() => undefined] }),
      credentialStore: store,
    });

    expect(exitCode).toBe(0);
    expect(store.entries.get('ZHIPU_API_KEY')?.value).toBe(TEST_SECRET);
    expect(readUserConfig(harness.sandbox)['models']).toEqual({ main: { use: KIMI_DEFAULT } });
    expect(harness.errorText()).toContain('已取消，默认模型没有改');
  });

  it('输入 key 时取消：什么都没存', async () => {
    const harness = createCliHarness();
    const store = createMemoryCredentialStore();

    const exitCode = await harness.run(['auth', 'login', ZHIPU], {
      ...interactive({ password: [undefined] }),
      credentialStore: store,
    });

    expect(exitCode).toBe(1);
    expect(store.entries.size).toBe(0);
    expect(harness.errorText()).toContain('已取消');
  });

  it('key 是空白：报错、不存', async () => {
    const harness = createCliHarness();
    const store = createMemoryCredentialStore();

    const exitCode = await harness.run(['auth', 'login', ZHIPU], {
      ...interactive({ password: ['   '] }),
      credentialStore: store,
    });

    expect(exitCode).toBe(1);
    expect(store.entries.size).toBe(0);
    expect(harness.errorText()).toContain('key 不能为空');
  });

  it('不是终端又没给 --api-key-stdin：提示怎么在脚本里用，返回 1', async () => {
    const harness = createCliHarness();
    const store = createMemoryCredentialStore();

    const exitCode = await harness.run(['auth', 'login', ZHIPU], { credentialStore: store });

    expect(exitCode).toBe(1);
    expect(store.entries.size).toBe(0);
    expect(harness.errorText()).toContain('--api-key-stdin');
  });

  it('--api-key-stdin：读标准输入并去掉首尾空白；不是终端就不问默认模型', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_OLD_DEFAULT);
    });
    const store = createMemoryCredentialStore();

    const exitCode = await harness.run(['auth', 'login', ZHIPU, '--api-key-stdin'], {
      credentialStore: store,
      stdin: `  ${TEST_SECRET}${LINE_FEED}${LINE_FEED}`,
    });

    expect(exitCode).toBe(0);
    expect(store.entries.get('ZHIPU_API_KEY')?.value).toBe(TEST_SECRET);
    expect(readUserConfig(harness.sandbox)['models']).toEqual({ main: { use: KIMI_DEFAULT } });
    expect(harness.outputText()).toContain('当前不是终端，没有设置默认模型');
  });

  it('--api-key-stdin 但标准输入是空的：返回 1', async () => {
    const harness = createCliHarness();
    const store = createMemoryCredentialStore();

    const exitCode = await harness.run(['auth', 'login', ZHIPU, '--api-key-stdin'], {
      credentialStore: store,
      stdin: LINE_FEED,
    });

    expect(exitCode).toBe(1);
    expect(store.entries.size).toBe(0);
    expect(harness.errorText()).toContain('没有读到 key');
  });

  it('不给厂商名：列出全部厂商并标上凭证来源，选哪个就存哪个', async () => {
    const harness = createCliHarness();
    const store = createMemoryCredentialStore({ DEEPSEEK_API_KEY: 'stored-elsewhere' });
    const prompt = scriptedPrompt({
      select: [call => pick(call, 'openai')],
      password: ['sk-openai-test'],
      confirm: [false],
    });

    const exitCode = await harness.run(['auth', 'login'], {
      isTTY: true,
      prompt,
      credentialStore: store,
      env: { ZHIPU_API_KEY: 'from-environment' },
    });

    expect(exitCode).toBe(0);
    expect(store.entries.get('OPENAI_API_KEY')?.value).toBe('sk-openai-test');
    const options = prompt.selectCalls[0]?.options ?? [];
    expect(
      options.some(option => option.value === ZHIPU && option.label.includes('（环境变量）')),
    ).toBe(true);
    expect(
      options.some(option => option.value === 'deepseek' && option.label.includes('（钥匙串）')),
    ).toBe(true);
    expect(
      options.some(option => option.value === 'kimi' && option.label.includes('（未配置）')),
    ).toBe(true);
    expect(
      options.some(option => option.value === 'ollama' && option.label.includes('（无需 key）')),
    ).toBe(true);
    expect(options.find(option => option.value === ZHIPU)?.hint).toBe('ZHIPU_API_KEY');
  });

  it('不给厂商名且不是终端：返回 1 并提示直接写厂商名', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['auth', 'login']);

    expect(exitCode).toBe(1);
    expect(harness.errorText()).toContain('auth login zhipuai-coding-plan');
  });

  it('不需要 key 的厂商：说明一声就返回 0', async () => {
    const harness = createCliHarness();
    const store = createMemoryCredentialStore();

    const exitCode = await harness.run(['auth', 'login', 'ollama'], { credentialStore: store });

    expect(exitCode).toBe(0);
    expect(store.entries.size).toBe(0);
    expect(harness.outputText()).toContain('不需要 key');
  });

  it('厂商不存在：返回 1', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['auth', 'login', 'no-such-provider']);

    expect(exitCode).toBe(1);
    expect(harness.errorText()).toContain('找不到厂商 no-such-provider');
  });

  it('配置有问题：逐条报出并返回 2', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, '{ "provider": {} }');
    });

    const exitCode = await harness.run(['auth', 'login', ZHIPU]);

    expect(exitCode).toBe(2);
    expect(harness.errorText()).toContain('配置有问题（1 条）');
    expect(harness.errorText()).toContain('(顶层).provider');
  });
});

describe('auth logout', () => {
  it('指定厂商：钥匙串里的 key 被删掉，并提醒环境变量里的不会被动', async () => {
    const harness = createCliHarness();
    const store = createMemoryCredentialStore({ ZHIPU_API_KEY: TEST_SECRET });

    const exitCode = await harness.run(['auth', 'logout', ZHIPU], { credentialStore: store });

    expect(exitCode).toBe(0);
    expect(store.entries.has('ZHIPU_API_KEY')).toBe(false);
    expect(harness.outputText()).toContain('环境变量 ZHIPU_API_KEY 里如果设了值，那一份不会被动');
  });

  it('指定厂商：.env 里的那一行被删掉，别的行留着', async () => {
    const harness = createCliHarness(sandbox => {
      const dotenvFile = sandbox.dotenvFile;
      mkdirSync(dirname(dotenvFile), { recursive: true });
      writeFileSync(
        dotenvFile,
        `# 凭证${LINE_FEED}ZHIPU_API_KEY=${TEST_SECRET}${LINE_FEED}KIMI_API_KEY=keep-me${LINE_FEED}`,
      );
      if (process.platform !== 'win32') chmodSync(dotenvFile, 0o600);
    });
    const store = createCredentialStore({
      platform: DOTENV_PLATFORM,
      env: {},
      homeDir: harness.sandbox.home,
    });

    const exitCode = await harness.run(['auth', 'logout', ZHIPU], { credentialStore: store });

    expect(exitCode).toBe(0);
    const text = readFileSync(harness.sandbox.dotenvFile, 'utf8');
    expect(text).not.toContain(TEST_SECRET);
    expect(text).toContain('# 凭证');
    expect(text).toContain('KIMI_API_KEY=keep-me');
  });

  it('厂商不存在：返回 1', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['auth', 'logout', 'no-such-provider']);

    expect(exitCode).toBe(1);
    expect(harness.errorText()).toContain('找不到厂商');
  });

  it('不需要 key 的厂商：说明一声，返回 0', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['auth', 'logout', 'ollama']);

    expect(exitCode).toBe(0);
    expect(harness.outputText()).toContain('没有可退出的凭证');
  });

  it('不给厂商名：只列出存过 key 的厂商，选中的被退出', async () => {
    const harness = createCliHarness();
    const store = createMemoryCredentialStore({ ZHIPU_API_KEY: TEST_SECRET });
    const prompt = scriptedPrompt({ select: [call => pick(call, ZHIPU)] });

    const exitCode = await harness.run(['auth', 'logout'], {
      isTTY: true,
      prompt,
      credentialStore: store,
      env: { OPENAI_API_KEY: 'from-environment' },
    });

    expect(exitCode).toBe(0);
    const offered = prompt.selectCalls[0]?.options.map(option => option.value) ?? [];
    // 几家智谱厂商共用同一个环境变量名，所以都算存过 key；kimi 与 ollama 不在其中。
    expect(offered).toContain(ZHIPU);
    expect(offered).toContain('openai');
    expect(offered).not.toContain('kimi');
    expect(offered).not.toContain('ollama');
    expect(store.entries.size).toBe(0);
  });

  it('不给厂商名且没有存过 key：直接说明，返回 0', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['auth', 'logout']);

    expect(exitCode).toBe(0);
    expect(harness.outputText()).toContain('没有存过任何厂商的 key');
  });

  it('不给厂商名且不是终端：返回 1', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['auth', 'logout'], {
      credentialStore: createMemoryCredentialStore({ ZHIPU_API_KEY: TEST_SECRET }),
    });

    expect(exitCode).toBe(1);
    expect(harness.errorText()).toContain('auth logout zhipuai-coding-plan');
  });
});

describe('auth list', () => {
  function prepare(sandbox: Sandbox): void {
    writeDotenv(sandbox, `# 凭证${LINE_FEED}MOONSHOT_API_KEY=sk-from-dotenv${LINE_FEED}`);
  }

  /**
   * 真实的凭证存储：钥匙串是假的（里面放着 DeepSeek 的 key），.env 读临时 home 下的那份。
   * `.env` 缺省按所在平台的权限语义读；专门测权限的用例自己指定平台。
   */
  function storeOf(
    harness: { readonly sandbox: Sandbox },
    platform: NodeJS.Platform = DOTENV_PLATFORM,
  ): CredentialStore {
    return createCredentialStore({
      platform,
      env: {},
      homeDir: harness.sandbox.home,
      keychain: fakeKeychain({ DEEPSEEK_API_KEY: 'sk-from-keychain' }),
    });
  }

  it('表格：每个厂商一行，标出 key 从哪来；不输出 key 的值', async () => {
    const harness = createCliHarness(prepare);

    const exitCode = await harness.run(['auth', 'list'], {
      credentialStore: storeOf(harness),
      env: { ZHIPU_API_KEY: 'sk-from-environment' },
    });

    expect(exitCode).toBe(0);
    const lines = outputLines(harness);
    expect(lines[0]).toContain('key 来源');
    expect(lineOf(lines, ZHIPU)).toContain('环境变量');
    expect(lineOf(lines, 'deepseek')).toContain('钥匙串');
    expect(lineOf(lines, 'kimi')).toContain('.env');
    expect(lineOf(lines, 'openai')).toContain('未配置');
    expect(lineOf(lines, 'ollama')).toContain('无需 key');
    expect(lineOf(lines, 'kimi')).toContain('MOONSHOT_API_KEY');
    const output = harness.outputText();
    expect(output).not.toContain('sk-from-environment');
    expect(output).not.toContain('sk-from-keychain');
    expect(output).not.toContain('sk-from-dotenv');
  });

  it('--json：每项带 id、name、apiKeyEnv、source', async () => {
    const harness = createCliHarness(prepare);

    const exitCode = await harness.run(['auth', 'list', '--json'], {
      credentialStore: storeOf(harness),
      env: { ZHIPU_API_KEY: 'sk-from-environment' },
    });

    expect(exitCode).toBe(0);
    const rows = parseArray(harness.outputText());
    expect(rowOf(rows, ZHIPU)).toMatchObject({
      id: ZHIPU,
      apiKeyEnv: 'ZHIPU_API_KEY',
      source: 'env',
    });
    expect(rowOf(rows, 'deepseek')).toMatchObject({ source: 'keychain' });
    expect(rowOf(rows, 'kimi')).toMatchObject({ source: 'dotenv' });
    expect(rowOf(rows, 'openai')).toMatchObject({ source: 'missing' });
    expect(rowOf(rows, 'ollama')).toMatchObject({ apiKeyEnv: null, source: 'not-needed' });
    expect(harness.outputText()).not.toContain('sk-from-keychain');
  });

  it('.env 权限过宽：来源标成已拒绝', async () => {
    const harness = createCliHarness(current => {
      writeDotenv(current, 'MOONSHOT_API_KEY=sk-from-dotenv' + LINE_FEED, 0o644);
    });

    // 写死 POSIX 的权限语义：Windows 上 chmod 不起作用、文件一律是 666，同样会被判成过宽。
    const exitCode = await harness.run(['auth', 'list', '--json'], {
      credentialStore: storeOf(harness, 'darwin'),
    });

    expect(exitCode).toBe(0);
    expect(rowOf(parseArray(harness.outputText()), 'kimi')).toMatchObject({
      source: 'dotenv-rejected',
    });
  });

  it('配置有问题：逐条报出并返回 2', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, '{ "provider": {} }');
    });

    const exitCode = await harness.run(['auth', 'list']);

    expect(exitCode).toBe(2);
    expect(harness.errorText()).toContain('配置有问题');
  });
});

function lineOf(lines: readonly string[], prefix: string): string {
  const line = lines.find(candidate => candidate.startsWith(prefix));
  if (line === undefined) throw new Error(`输出里没有以 ${prefix} 开头的行`);
  return line;
}

function parseArray(text: string): Record<string, unknown>[] {
  const value: unknown = JSON.parse(text);
  if (!Array.isArray(value)) throw new Error('输出不是数组');
  return value as Record<string, unknown>[];
}

function rowOf(rows: readonly Record<string, unknown>[], id: string): Record<string, unknown> {
  const row = rows.find(candidate => candidate['id'] === id);
  if (row === undefined) throw new Error(`输出里没有厂商 ${id}`);
  return row;
}
