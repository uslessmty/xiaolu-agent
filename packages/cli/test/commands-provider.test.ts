import { existsSync, readFileSync } from 'node:fs';

import type { ModelProfile } from '@xiaolu-agent/core';
import { afterEach, describe, expect, it } from 'vitest';

import { validUserConfig } from './samples/valid.js';
import type { PromptScript } from './support/cli.js';
import {
  createCliHarness,
  readUserConfig,
  removeTemporaryDirectories,
  scriptedPrompt,
  writeProjectConfig,
  writeUserConfig,
} from './support/cli.js';

const LINE_FEED = String.fromCharCode(10);
const RELAY = 'my-relay';
const RELAY_URL = 'https://relay.example.com/v1';
const RELAY_ENV = 'MY_RELAY_API_KEY';
const OTHER_RELAY_URL = 'https://other.example.com/v1';

const ADD_ARGUMENTS = [
  'provider',
  'add',
  RELAY,
  '--base-url',
  RELAY_URL,
  '--api-key-env',
  RELAY_ENV,
] as const;

/** 一份带注释、带另一个厂商的用户级配置。 */
const CONFIG_WITH_COMMENT = [
  '// 别删这行注释',
  '{',
  '  "providers": {',
  `    "other-relay": { "kind": "openai-compatible", "baseUrl": "${OTHER_RELAY_URL}", "apiKeyEnv": "OTHER_RELAY_API_KEY" }`,
  '  }',
  '}',
  '',
].join(LINE_FEED);

const USER_CONFIG_WITH_OPENAI_OVERRIDE = [
  '{',
  '  "providers": {',
  `    "${RELAY}": { "kind": "openai-compatible", "baseUrl": "${RELAY_URL}", "apiKeyEnv": "MY_RELAY_API_KEY" },`,
  '    "openai": { "kind": "openai", "baseUrl": "https://my-openai.example.com/v1", "apiKeyEnv": "OPENAI_API_KEY" },',
  '  }',
  '}',
].join(LINE_FEED);

afterEach(removeTemporaryDirectories);

function interactive(script: PromptScript): {
  readonly isTTY: true;
  readonly prompt: ReturnType<typeof scriptedPrompt>;
} {
  return { isTTY: true, prompt: scriptedPrompt(script) };
}

function outputLinesOf(text: string): readonly string[] {
  return text.split(LINE_FEED).filter(line => line.length > 0);
}

function lineOf(lines: readonly string[], prefix: string): string {
  const line = lines.find(candidate => candidate.startsWith(prefix));
  if (line === undefined) throw new Error(`输出里没有以 ${prefix} 开头的行`);
  return line;
}

/** 一份写全了能力位的模型条目，取自有效样例。 */
function sampleModelProfile(): ModelProfile {
  const profile = validUserConfig.providers['my-relay'].models[0];
  if (profile === undefined) throw new Error('有效样例里没有可用的模型条目');
  return profile;
}

describe('provider add', () => {
  it('用户级配置还不存在：建一份带注释的骨架，再写进这个厂商', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(ADD_ARGUMENTS);

    expect(exitCode).toBe(0);
    const text = readFileSync(harness.sandbox.userConfig, 'utf8');
    expect(text).toContain('// xiaolu-agent 的用户级配置');
    expect(text).toContain('auth login');
    expect(readUserConfig(harness.sandbox)['providers']).toEqual({
      [RELAY]: { kind: 'openai-compatible', baseUrl: RELAY_URL, apiKeyEnv: RELAY_ENV },
    });
    expect(harness.outputText()).toContain(
      `已添加厂商 ${RELAY}（openai-compatible，${RELAY_URL}）`,
    );
    expect(harness.outputText()).toContain('如需声明模型能力');
    expect(harness.outputText()).toContain(`xiaolu-agent auth login ${RELAY}`);
    expect(harness.stderr).toEqual([]);
  });

  it('已有的配置：注释、别的厂商与顺序原样保留', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_COMMENT);
    });

    const exitCode = await harness.run(ADD_ARGUMENTS);

    expect(exitCode).toBe(0);
    const text = readFileSync(harness.sandbox.userConfig, 'utf8');
    expect(text.startsWith('// 别删这行注释')).toBe(true);
    expect(text.indexOf('"other-relay"')).toBeLessThan(text.indexOf(`"${RELAY}"`));
    expect(readUserConfig(harness.sandbox)['providers']).toEqual({
      'other-relay': {
        kind: 'openai-compatible',
        baseUrl: OTHER_RELAY_URL,
        apiKeyEnv: 'OTHER_RELAY_API_KEY',
      },
      [RELAY]: { kind: 'openai-compatible', baseUrl: RELAY_URL, apiKeyEnv: RELAY_ENV },
    });
  });

  it('--auth 写进 compat.auth；--auth none 的厂商可以不带 --api-key-env', async () => {
    const withHeaderKey = createCliHarness();

    expect(
      await withHeaderKey.run([
        'provider',
        'add',
        RELAY,
        '--base-url',
        RELAY_URL,
        '--api-key-env',
        RELAY_ENV,
        '--auth',
        'x-api-key',
      ]),
    ).toBe(0);
    expect(readUserConfig(withHeaderKey.sandbox)['providers']).toEqual({
      [RELAY]: {
        kind: 'openai-compatible',
        baseUrl: RELAY_URL,
        apiKeyEnv: RELAY_ENV,
        compat: { auth: 'x-api-key' },
      },
    });

    const noKey = createCliHarness();

    const exitCode = await noKey.run([
      'provider',
      'add',
      'local-relay',
      '--base-url',
      'http://127.0.0.1:11434/v1',
      '--auth',
      'none',
    ]);

    expect(exitCode).toBe(0);
    expect(readUserConfig(noKey.sandbox)['providers']).toEqual({
      'local-relay': {
        kind: 'openai-compatible',
        baseUrl: 'http://127.0.0.1:11434/v1',
        compat: { auth: 'none' },
      },
    });
    expect(noKey.outputText()).not.toContain('接着存 key');
  });

  it('需要 key 却没给 --api-key-env：现在就说清楚，不写一份过不了校验的配置', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['provider', 'add', RELAY, '--base-url', RELAY_URL]);

    expect(exitCode).toBe(1);
    expect(harness.errorText()).toContain('这个厂商需要 key');
    expect(harness.errorText()).toContain('--api-key-env');
    expect(harness.errorText()).toContain('--auth none');
    expect(existsSync(harness.sandbox.userConfig)).toBe(false);
  });

  it('地址不是 http(s)、厂商名或环境变量名不合规：返回 1，什么都不写', async () => {
    const badUrl = createCliHarness();
    expect(
      await badUrl.run([
        'provider',
        'add',
        RELAY,
        '--base-url',
        'ftp://relay.example.com',
        '--auth',
        'none',
      ]),
    ).toBe(1);
    expect(badUrl.errorText()).toContain('http:// 或 https://');

    const badName = createCliHarness();
    expect(
      await badName.run(['provider', 'add', 'my/relay', '--base-url', RELAY_URL, '--auth', 'none']),
    ).toBe(1);
    expect(badName.errorText()).toContain('厂商名只能有');

    const badEnv = createCliHarness();
    expect(
      await badEnv.run([
        'provider',
        'add',
        RELAY,
        '--base-url',
        RELAY_URL,
        '--api-key-env',
        '1BAD-NAME',
      ]),
    ).toBe(1);
    expect(badEnv.errorText()).toContain('环境变量名只能有');

    expect(existsSync(badUrl.sandbox.userConfig)).toBe(false);
    expect(existsSync(badName.sandbox.userConfig)).toBe(false);
    expect(existsSync(badEnv.sandbox.userConfig)).toBe(false);
  });

  it('openai 线路的鉴权方式不能用 --auth 改', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run([
      'provider',
      'add',
      'my-openai',
      '--base-url',
      RELAY_URL,
      '--kind',
      'openai',
      '--auth',
      'none',
    ]);

    expect(exitCode).toBe(1);
    expect(harness.errorText()).toContain('openai 线路的鉴权方式是写死的');
  });

  it('已存在同名厂商：不是终端又没加 --yes 时返回 1，配置不动', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_COMMENT);
    });

    const exitCode = await harness.run([
      'provider',
      'add',
      'other-relay',
      '--base-url',
      RELAY_URL,
      '--api-key-env',
      RELAY_ENV,
    ]);

    expect(exitCode).toBe(1);
    expect(harness.errorText()).toContain('已经有一个叫 other-relay 的厂商（用户）');
    expect(harness.errorText()).toContain('--yes');
    expect(readUserConfig(harness.sandbox)['providers']).toEqual({
      'other-relay': {
        kind: 'openai-compatible',
        baseUrl: OTHER_RELAY_URL,
        apiKeyEnv: 'OTHER_RELAY_API_KEY',
      },
    });
  });

  it('已存在同名厂商：--yes 直接覆盖', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_COMMENT);
    });

    const exitCode = await harness.run([
      'provider',
      'add',
      'other-relay',
      '--base-url',
      RELAY_URL,
      '--api-key-env',
      RELAY_ENV,
      '--yes',
    ]);

    expect(exitCode).toBe(0);
    expect(readUserConfig(harness.sandbox)['providers']).toEqual({
      'other-relay': {
        kind: 'openai-compatible',
        baseUrl: RELAY_URL,
        apiKeyEnv: RELAY_ENV,
      },
    });
    expect(harness.outputText()).toContain('已在用户级配置里覆盖厂商 other-relay');
  });

  it('已存在同名厂商：在终端里先确认；说不就不动', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_COMMENT);
    });

    const exitCode = await harness.run(
      ['provider', 'add', 'other-relay', '--base-url', RELAY_URL, '--api-key-env', RELAY_ENV],
      interactive({ confirm: [false] }),
    );

    expect(exitCode).toBe(0);
    expect(harness.stderr).toEqual([]);
    expect(harness.outputText()).toContain('已取消');
    expect(readUserConfig(harness.sandbox)['providers']).toEqual({
      'other-relay': {
        kind: 'openai-compatible',
        baseUrl: OTHER_RELAY_URL,
        apiKeyEnv: 'OTHER_RELAY_API_KEY',
      },
    });
  });

  it('确认文案里的"是"：在终端里同意后才覆盖', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_COMMENT);
    });
    const prompt = scriptedPrompt({ confirm: [true] });

    const exitCode = await harness.run(
      ['provider', 'add', 'other-relay', '--base-url', RELAY_URL, '--api-key-env', RELAY_ENV],
      { isTTY: true, prompt },
    );

    expect(exitCode).toBe(0);
    expect(prompt.confirmTitles).toEqual([
      '已经有一个叫 other-relay 的厂商（用户）。要在用户级配置里覆盖它吗？',
    ]);
    expect(readUserConfig(harness.sandbox)['providers']).toEqual({
      'other-relay': {
        kind: 'openai-compatible',
        baseUrl: RELAY_URL,
        apiKeyEnv: RELAY_ENV,
      },
    });
  });

  it('与内置厂商同名：确认文案标出来源，确认后写进用户级配置', async () => {
    const harness = createCliHarness();
    const prompt = scriptedPrompt({ confirm: [true] });

    const exitCode = await harness.run(
      [
        'provider',
        'add',
        'openai',
        '--base-url',
        RELAY_URL,
        '--kind',
        'openai',
        '--api-key-env',
        'OPENAI_API_KEY',
      ],
      { isTTY: true, prompt },
    );

    expect(exitCode).toBe(0);
    expect(prompt.confirmTitles).toEqual([
      '已经有一个叫 openai 的厂商（内置）。要在用户级配置里覆盖它吗？',
    ]);
    expect(readUserConfig(harness.sandbox)['providers']).toEqual({
      openai: { kind: 'openai', baseUrl: RELAY_URL, apiKeyEnv: 'OPENAI_API_KEY' },
    });
  });

  it('配置有问题：逐条报出并返回 2，配置不动', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, '{ "provider": {} }');
    });

    const exitCode = await harness.run(ADD_ARGUMENTS);

    expect(exitCode).toBe(2);
    expect(harness.errorText()).toContain('配置有问题');
    expect(readUserConfig(harness.sandbox)).toEqual({ provider: {} });
  });
});

describe('provider remove', () => {
  it('从用户级配置删除指定厂商，其他内容留着', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_COMMENT);
    });

    const exitCode = await harness.run(['provider', 'remove', 'other-relay', '--yes']);

    expect(exitCode).toBe(0);
    expect(readUserConfig(harness.sandbox)['providers']).toEqual({});
    expect(readFileSync(harness.sandbox.userConfig, 'utf8')).toContain('// 别删这行注释');
    expect(harness.outputText()).toContain('已从用户级配置删除厂商 other-relay');
    expect(harness.stderr).toEqual([]);
  });

  it('删除后别名还在引用它：删成功，但把新出现的配置问题列出来', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(
        sandbox,
        JSON.stringify(
          {
            models: { main: { use: `${RELAY}/relay-model` } },
            providers: {
              [RELAY]: {
                kind: 'openai-compatible',
                baseUrl: RELAY_URL,
                apiKeyEnv: RELAY_ENV,
                models: [sampleModelProfile()],
              },
            },
          },
          null,
          2,
        ),
      );
    });

    const exitCode = await harness.run(['provider', 'remove', RELAY, '--yes']);

    expect(exitCode).toBe(0);
    expect(readUserConfig(harness.sandbox)['providers']).toEqual({});
    expect(harness.errorText()).toContain('删除后配置里有 1 条问题');
    expect(harness.errorText()).toContain('models.main');
  });

  it('内置厂商、不存在的厂商：返回 1', async () => {
    const builtin = createCliHarness();

    expect(await builtin.run(['provider', 'remove', 'openai', '--yes'])).toBe(1);

    expect(builtin.errorText()).toContain('不是用户级配置添加的');

    const missing = createCliHarness();

    expect(await missing.run(['provider', 'remove', 'no-such-provider', '--yes'])).toBe(1);

    expect(missing.errorText()).toContain('找不到厂商');
  });

  it('不加 --yes：不是终端返回 1；在终端里先确认，说不就不动', async () => {
    const noTty = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_COMMENT);
    });

    expect(await noTty.run(['provider', 'remove', 'other-relay'])).toBe(1);

    expect(noTty.errorText()).toContain('--yes');

    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, CONFIG_WITH_COMMENT);
    });
    const prompt = scriptedPrompt({ confirm: [false] });

    expect(await harness.run(['provider', 'remove', 'other-relay'], { isTTY: true, prompt })).toBe(
      0,
    );

    expect(prompt.confirmTitles).toEqual(['要从用户级配置删除厂商 other-relay 吗？']);
    expect(harness.outputText()).toContain('已取消');
    expect(readUserConfig(harness.sandbox)['providers']).toHaveProperty('other-relay');
  });
});

describe('provider list', () => {
  it('表格：厂商、线路、地址、模型数、来源', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, USER_CONFIG_WITH_OPENAI_OVERRIDE);
    });

    const exitCode = await harness.run(['provider', 'list']);

    expect(exitCode).toBe(0);
    const lines = outputLinesOf(harness.outputText());
    expect(lines[0]).toContain('来源');
    expect(lineOf(lines, 'ollama')).toContain('任意');
    expect(lineOf(lines, 'ollama')).toContain('内置');
    expect(lineOf(lines, RELAY)).toContain('任意');
    expect(lineOf(lines, RELAY)).toContain('用户');
    expect(lineOf(lines, 'openai')).toContain('内置 + 用户');
    expect(lineOf(lines, 'zhipuai-coding-plan')).toContain('内置');
  });

  it('项目级给厂商补了模型声明：来源里有项目', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(
        sandbox,
        '{ "providers": { "ollama": { "kind": "openai-compatible", "models": [] } } }',
      );
    });
    writeProjectConfig(harness.sandbox, '{ "providers": { "ollama": { "models": [] } } }');

    const exitCode = await harness.run(['provider', 'list', '--json']);

    expect(exitCode).toBe(0);
    const rows = JSON.parse(harness.outputText()) as { id: string; sources: string[] }[];
    expect(rows.find(row => row.id === 'ollama')?.sources).toEqual(['builtin', 'user', 'project']);
  });

  it('--json：每项带 id、kind、baseUrl、models、sources', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['provider', 'list', '--json']);

    expect(exitCode).toBe(0);
    const rows = JSON.parse(harness.outputText()) as Record<string, unknown>[];
    expect(rows.find(row => row['id'] === 'ollama')).toMatchObject({
      kind: 'openai-compatible',
      models: 0,
      sources: ['builtin'],
    });
    const zhipu = rows.find(row => row['id'] === 'zhipuai-coding-plan');
    expect(zhipu).toMatchObject({ kind: 'openai-compatible', sources: ['builtin'] });
    expect(typeof zhipu?.['models']).toBe('number');
    expect(zhipu?.['baseUrl']).toBe('https://open.bigmodel.cn/api/coding/paas/v4');
  });
});
