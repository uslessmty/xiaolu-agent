import type { FakeScript } from '@xiaolu-agent/fake-model';
import { afterEach, describe, expect, it } from 'vitest';

import { createCliHarness, removeTemporaryDirectories, writeUserConfig } from './support/cli.js';
import {
  closeFakeModels,
  FAKE_KEY_ENV,
  fakeModelProfile,
  fakeProvider,
  isolatedProcessEnv,
  runCliProcess,
  startFakeModelFor,
} from './support/run.js';

const HELLO_STREAM: FakeScript[number] = {
  kind: 'stream',
  chunks: [
    { delta: { content: '你' } },
    { delta: { content: '好' } },
    { usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } },
    { finish: 'stop' },
    'done',
  ],
};

afterEach(async () => {
  await closeFakeModels();
  removeTemporaryDirectories();
});

/** 临时 home 里放一份指向假模型的配置；返回能跑真实进程的环境。 */
async function prepareProcessSandbox(configText: (baseUrl: string) => string): Promise<{
  readonly home: string;
  readonly cwd: string;
}> {
  const server = await startFakeModelFor([HELLO_STREAM, HELLO_STREAM, HELLO_STREAM]);
  const harness = createCliHarness(sandbox => {
    writeUserConfig(sandbox, configText(server.url));
  });
  return { home: harness.sandbox.home, cwd: harness.sandbox.cwd };
}

describe('dist/cli.js run', () => {
  it('跑真实的命令行进程：回答写到标准输出，摘要写到标准错误，退出码 0', async () => {
    const sandbox = await prepareProcessSandbox(
      baseUrl =>
        `{ "tasks": { "loop": "fake/x" }, "providers": ${JSON.stringify({ fake: fakeProvider(baseUrl, [fakeModelProfile()]) })} }`,
    );

    const result = await runCliProcess(['run', '你好'], {
      cwd: sandbox.cwd,
      env: isolatedProcessEnv(sandbox.home, { [FAKE_KEY_ENV]: 'cli-key' }),
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe('你好\n');
    expect(result.stderr).toMatch(/^x via fake · [0-9.]+s · in 12 \/ out 3 · \$0\.000018\n$/);
  });

  it('--json：标准输出是可以 JSON.parse 的一条文档', async () => {
    const sandbox = await prepareProcessSandbox(
      baseUrl =>
        `{ "tasks": { "loop": "fake/x" }, "providers": ${JSON.stringify({ fake: fakeProvider(baseUrl, [fakeModelProfile()]) })} }`,
    );

    const result = await runCliProcess(['run', '你好', '--json'], {
      cwd: sandbox.cwd,
      env: isolatedProcessEnv(sandbox.home, { [FAKE_KEY_ENV]: 'cli-key' }),
    });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    const document: unknown = JSON.parse(result.stdout);
    expect(document).toMatchObject({ text: '你好', model: { provider: 'fake', model: 'x' } });
  });

  it('配置文件有问题：退出码 2，原因写到标准错误', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, '{ 不是合法的 JSONC');
    });

    const result = await runCliProcess(['run', '你好'], {
      cwd: harness.sandbox.cwd,
      env: isolatedProcessEnv(harness.sandbox.home),
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('配置有问题（');
    expect(result.stderr).toContain('不是合法的 JSONC');
    expect(result.stdout).toBe('');
  });

  it('--thinking 与 --effort 同时给：退出码 1', async () => {
    const harness = createCliHarness();

    const result = await runCliProcess(['run', '你好', '--thinking', 'off', '--effort', 'low'], {
      cwd: harness.sandbox.cwd,
      env: isolatedProcessEnv(harness.sandbox.home),
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('两个选项不能同时用');
  });
});
