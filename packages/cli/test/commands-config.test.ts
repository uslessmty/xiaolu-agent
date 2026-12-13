import { afterEach, describe, expect, it } from 'vitest';

import { createMemoryCredentialStore } from '../src/index.js';
import {
  createCliHarness,
  parseObject,
  removeTemporaryDirectories,
  writeProjectConfig,
  writeUserConfig,
} from './support/cli.js';

const ZHIPU = 'zhipuai-coding-plan';
const CONFIG_WITH_ALIAS = [
  '{',
  `  "models": { "main": { "use": "${ZHIPU}/glm-5.4", "fallbacks": ["kimi/kimi-k3"] } },`,
  '  "tasks": { "loop": "main" }',
  '}',
].join(String.fromCharCode(10));

afterEach(removeTemporaryDirectories);

describe('config check', () => {
  it('没有问题时返回 0：列出配置层、别名、任务与凭证；回退模型缺凭证只进警告', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_ALIAS);
    });
    const store = createMemoryCredentialStore({ ZHIPU_API_KEY: 'stored-value' });

    const exitCode = await harness.run(['config', 'check'], { credentialStore: store });

    expect(exitCode).toBe(0);
    const text = harness.outputText();
    expect(text).toContain('配置层：');
    expect(text).toContain('内置注册表（内置）');
    expect(text).toContain(`${harness.sandbox.userConfig}（用户）`);
    expect(text).toContain('配置问题：无');
    expect(text).toContain('别名：');
    expect(text).toContain(`main → ${ZHIPU}/glm-5.4（回退：kimi/kimi-k3）`);
    expect(text).toContain('任务：');
    expect(text).toContain('loop → main');
    expect(text).toContain('凭证：');
    expect(text).toContain('别名 main');
    expect(text).toContain(`主模型  ${ZHIPU}/glm-5.4  钥匙串`);
    expect(text).toContain('回退 1  kimi/kimi-k3  未配置');
    expect(text).toContain('警告（1 条）：');
    expect(text).toContain(`别名 main 的回退 1 kimi/kimi-k3 没有凭证；用到它时这个模型会被跳过`);
    expect(text).not.toContain('stored-value');
    expect(harness.stderr).toEqual([]);
  });

  it('项目级配置也在列表里', async () => {
    const harness = createCliHarness();
    writeProjectConfig(harness.sandbox, '{ "tasks": { "review": "kimi/kimi-k3" } }');

    const exitCode = await harness.run(['config', 'check']);

    expect(exitCode).toBe(0);
    expect(harness.outputText()).toContain(`${harness.sandbox.projectConfig}（项目）`);
    expect(harness.outputText()).toContain('任务：');
    expect(harness.outputText()).toContain('review → kimi/kimi-k3');
    expect(harness.outputText()).toContain('任务 review');
  });

  it('有配置问题时返回 2，问题带路径', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, '{ "tasks": { "loop": "nope" } }');
    });

    const exitCode = await harness.run(['config', 'check']);

    expect(exitCode).toBe(2);
    const text = harness.outputText();
    expect(text).toContain('配置问题（1 条）：');
    expect(text).toContain('tasks.loop');
    expect(text).toContain('找不到模型 nope');
    expect(harness.stderr).toEqual([]);
  });

  it('主模型没有凭证：只是警告，提示去登录，退出码仍是 0', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_ALIAS);
    });

    const exitCode = await harness.run(['config', 'check']);

    expect(exitCode).toBe(0);
    expect(harness.outputText()).toContain(`主模型  ${ZHIPU}/glm-5.4  未配置`);
    expect(harness.outputText()).toContain(
      `别名 main 的主模型 ${ZHIPU}/glm-5.4 没有凭证；运行前先 xiaolu-agent auth login ${ZHIPU}`,
    );
  });

  it('环境变量里有 key 时凭证显示"环境变量"', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_ALIAS);
    });

    const exitCode = await harness.run(['config', 'check'], { env: { ZHIPU_API_KEY: 'from-env' } });

    expect(exitCode).toBe(0);
    expect(harness.outputText()).toContain(`主模型  ${ZHIPU}/glm-5.4  环境变量`);
    expect(harness.outputText()).not.toContain('from-env');
  });

  it('任务里直接写模型引用时，也列进凭证检查', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, `{ "tasks": { "quick": "${ZHIPU}/glm-5.3-flash" } }`);
    });

    const exitCode = await harness.run(['config', 'check'], {
      credentialStore: createMemoryCredentialStore({ ZHIPU_API_KEY: 'stored' }),
    });

    expect(exitCode).toBe(0);
    expect(harness.outputText()).toContain('任务：');
    expect(harness.outputText()).toContain(`quick → ${ZHIPU}/glm-5.3-flash`);
    expect(harness.outputText()).toContain('任务 quick');
    expect(harness.outputText()).toContain(`主模型  ${ZHIPU}/glm-5.3-flash  钥匙串`);
  });

  it('设了代理变量但没开开关：警告里写明怎么开，退出码不受影响', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['config', 'check'], {
      env: { HTTPS_PROXY: 'http://127.0.0.1:7890' },
    });

    expect(exitCode).toBe(0);
    const text = harness.outputText();
    expect(text).toContain('NODE_USE_ENV_PROXY');
    expect(text).toContain('只在进程启动时读取');
    expect(text).toContain('警告（1 条）：');
  });

  it('没有别名与任务：各段都说明一句', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['config', 'check']);

    expect(exitCode).toBe(0);
    const text = harness.outputText();
    expect(text).toContain('别名：无');
    expect(text).toContain('任务：无');
    expect(text).toContain('凭证：没有别名与任务，没有要检查的引用。');
    expect(text).toContain('警告：无');
  });

  it('--print-merged：把合并后的配置以 JSON 打印，里面没有密钥字段', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['config', 'check', '--print-merged']);

    expect(exitCode).toBe(0);
    const merged = parseObject(harness.outputText(), 'merged');
    expect(merged['providers']).toMatchObject({
      [ZHIPU]: { kind: 'openai-compatible', apiKeyEnv: 'ZHIPU_API_KEY' },
      ollama: { kind: 'openai-compatible' },
    });
    expect(harness.outputText()).not.toContain('"apiKey"');
    expect(harness.outputText()).not.toContain('配置层：');
  });

  it('--print-merged 遇到配置问题：照样打印 JSON，返回 2', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, '{ "tasks": { "loop": "nope" } }');
    });

    const exitCode = await harness.run(['config', 'check', '--print-merged']);

    expect(exitCode).toBe(2);
    expect(parseObject(harness.outputText(), 'merged')['tasks']).toEqual({ loop: 'nope' });
  });
});
