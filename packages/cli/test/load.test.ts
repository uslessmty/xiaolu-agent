import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type { ConfigIssue, ModelProfile } from '@xiaolu-agent/core';
import { afterEach, describe, expect, it } from 'vitest';

import type { LoadedConfig } from '../src/config/load.js';
import { loadConfig } from '../src/config/load.js';
import {
  jsoncMissingComma,
  projectCreatesProvider,
  projectWithApiKeyEnv,
  projectWithBaseUrl,
  projectWithCompat,
  projectWithPermissions,
  userAmbiguousReference,
  userApiKeyField,
  userCompatOnNativeKind,
  userInvalidBaseUrl,
  userMisspelledKind,
  userModelMissingCapabilities,
  userPermissionRuleBadDecision,
  userProviderMissingKind,
  userProviderNeedsKey,
  userTaskToMissingModel,
  userUnknownTopLevelField,
} from './samples/invalid.js';
import { validProjectConfig, validUserConfig } from './samples/valid.js';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

interface Sandbox {
  readonly home: string;
  readonly project: string;
  readonly userConfig: string;
  readonly projectConfig: string;
}

/** 造一个临时目录树：home/.xiaolu-agent/config.json 是用户级配置，home/work/project 是当前项目。 */
function makeSandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'xiaolu-agent-load-'));
  temporaryDirectories.push(root);
  const home = join(root, 'home');
  const project = join(home, 'work', 'project');
  mkdirSync(project, { recursive: true });
  return {
    home,
    project,
    userConfig: join(home, '.xiaolu-agent', 'config.json'),
    projectConfig: join(project, '.xiaolu-agent', 'config.json'),
  };
}

function writeConfig(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function load(sandbox: Sandbox, env: Record<string, string | undefined> = {}): LoadedConfig {
  return loadConfig({ env, homeDir: sandbox.home, cwd: sandbox.project });
}

function profileOf(id: string, overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    id,
    supportsTools: true,
    supportsParallelToolCalls: true,
    reasoning: 'effort',
    structuredOutput: 'json_schema',
    supportsImageInput: true,
    supportsVideoInput: false,
    supportsAudioInput: false,
    supportsFileInput: false,
    promptCaching: 'automatic',
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    systemPrompt: 'system',
    toolResult: 'role',
    ...overrides,
  };
}

function issueAt(issues: readonly ConfigIssue[], path: string): ConfigIssue | undefined {
  return issues.find(issue => issue.path === path);
}

describe('loadConfig：没有配置文件时', () => {
  it('只剩内置层：没有问题、没有提醒，模型表来自内置注册表', () => {
    const loaded = load(makeSandbox());

    expect(loaded.issues).toEqual([]);
    expect(loaded.warnings).toEqual([]);
    expect(loaded.layers).toEqual([{ source: 'builtin', path: '内置注册表' }]);
    expect(loaded.merged.config.providers?.['zhipuai-coding-plan']?.baseUrl).toBe(
      'https://open.bigmodel.cn/api/coding/paas/v4',
    );
  });
});

describe('loadConfig：有效配置', () => {
  it('用户级与项目级样例全部通过，并按 内置 < 用户 < 项目 合并', () => {
    const sandbox = makeSandbox();
    writeConfig(sandbox.userConfig, JSON.stringify(validUserConfig, null, 2));
    writeConfig(sandbox.projectConfig, JSON.stringify(validProjectConfig, null, 2));

    const loaded = load(sandbox);

    expect(loaded.issues).toEqual([]);
    expect(loaded.layers.map(layer => [layer.source, layer.path])).toEqual([
      ['builtin', '内置注册表'],
      ['user', sandbox.userConfig],
      ['project', sandbox.projectConfig],
    ]);
    expect(loaded.merged.config.providers?.['my-relay']?.apiKeyEnv).toBe('MY_RELAY_API_KEY');
    expect(loaded.merged.config.providers?.['my-relay']?.models?.map(model => model.id)).toEqual([
      'relay-model',
      'relay-model-v2',
    ]);
    expect(loaded.merged.config.tasks?.review).toBe('quick');
    expect(loaded.merged.config.models?.quick).toEqual({ use: 'local-ollama/llama3' });
  });

  it('内置 + 用户深合并：apiKeyEnv 被覆盖，baseUrl 保留，models 整表替换', () => {
    const sandbox = makeSandbox();
    writeConfig(
      sandbox.userConfig,
      JSON.stringify({
        providers: {
          'zhipuai-coding-plan': {
            kind: 'openai-compatible',
            apiKeyEnv: 'MY_ZHIPU_KEY',
            models: [profileOf('glm-5.4', { supportsImageInput: false })],
          },
        },
      }),
    );

    const loaded = load(sandbox);

    expect(loaded.issues).toEqual([]);
    const provider = loaded.merged.config.providers?.['zhipuai-coding-plan'];
    expect(provider?.baseUrl).toBe('https://open.bigmodel.cn/api/coding/paas/v4');
    expect(provider?.apiKeyEnv).toBe('MY_ZHIPU_KEY');
    expect(provider?.models).toHaveLength(1);
    expect(provider?.models?.[0]?.supportsImageInput).toBe(false);
  });

  it('空的用户级配置文件不算错', () => {
    const sandbox = makeSandbox();
    writeConfig(sandbox.userConfig, '');

    const loaded = load(sandbox);

    expect(loaded.issues).toEqual([]);
    expect(loaded.layers.map(layer => layer.source)).toEqual(['builtin', 'user']);
  });
});

describe('loadConfig：用户级配置的问题逐条报出，带路径', () => {
  it.each([
    ['kind 拼错', userMisspelledKind, 'providers.x.kind', 'openai-compatible'],
    ['厂商缺 kind', userProviderMissingKind, 'providers.x', '缺少必填字段 kind'],
    ['顶层出现未知字段', userUnknownTopLevelField, '(顶层).provider', 'provider'],
    ['出现 apiKey 字段', userApiKeyField, 'providers.x.apiKey', 'apiKey'],
    ['compat 写在非兼容线路上', userCompatOnNativeKind, 'providers.x.compat', 'openai-compatible'],
    ['模型条目能力位不全', userModelMissingCapabilities, 'providers.x.models.0', '缺少必填字段'],
    ['baseUrl 不是 URL', userInvalidBaseUrl, 'providers.x.baseUrl', 'URL'],
    ['需要 key 的厂商没写 apiKeyEnv', userProviderNeedsKey, 'providers.x.apiKeyEnv', 'apiKeyEnv'],
    ['任务指向不存在的模型', userTaskToMissingModel, 'tasks.loop', 'no-such-model'],
    ['裸写命中多家', userAmbiguousReference, 'models.main', 'zai/glm-5.4'],
    [
      '权限规则的 decision 不合法',
      userPermissionRuleBadDecision,
      'permissions.rules.0.decision',
      'allow',
    ],
  ] as const)('%s', (_label, content, path, messagePart) => {
    const sandbox = makeSandbox();
    writeConfig(sandbox.userConfig, content);

    const loaded = load(sandbox);
    const issue = issueAt(loaded.issues, path);

    expect(loaded.issues.length).toBeGreaterThan(0);
    expect(issue?.message, path).toContain(messagePart);
    expect(issue?.source).toBe('user');
  });

  it('裸写命中多家时把全部候选列出来', () => {
    const sandbox = makeSandbox();
    writeConfig(sandbox.userConfig, userAmbiguousReference);

    const message = issueAt(load(sandbox).issues, 'models.main')?.message ?? '';

    expect(message).toContain('zhipuai-coding-plan/glm-5.4');
    expect(message).toContain('zai-coding-plan/glm-5.4');
    expect(message).toContain('zhipuai/glm-5.4');
    expect(message).toContain('zai/glm-5.4');
  });

  it('同一处缺多个必填字段时合并成一条，不逐个刷屏', () => {
    const sandbox = makeSandbox();
    writeConfig(sandbox.userConfig, userModelMissingCapabilities);

    const loaded = load(sandbox);
    const issuesAtModel = loaded.issues.filter(issue => issue.path === 'providers.x.models.0');

    expect(issuesAtModel).toHaveLength(1);
    expect(issuesAtModel[0]?.message).toContain(
      '缺少必填字段 supportsParallelToolCalls、reasoning、',
    );
    expect(issuesAtModel[0]?.message).toContain('toolResult');
  });

  it('JSONC 语法错误：带上行列，并跳过这一层', () => {
    const sandbox = makeSandbox();
    writeConfig(sandbox.userConfig, jsoncMissingComma);

    const loaded = load(sandbox);

    expect(loaded.issues).toHaveLength(1);
    expect(loaded.issues[0]?.path).toContain('第 4 行');
    expect(loaded.issues[0]?.source).toBe('user');
    expect(loaded.layers.map(layer => layer.source)).toEqual(['builtin']);
  });
});

describe('loadConfig：项目级配置只能写安全的字段', () => {
  it.each([
    ['新建厂商', projectCreatesProvider, 'providers.brand-new', '不能新建厂商'],
    ['改 baseUrl', projectWithBaseUrl, 'providers.zhipuai-coding-plan.baseUrl', 'baseUrl'],
    ['写 compat', projectWithCompat, 'providers.zhipuai-coding-plan.compat', 'compat'],
    ['改 apiKeyEnv', projectWithApiKeyEnv, 'providers.zhipuai-coding-plan.apiKeyEnv', 'apiKeyEnv'],
    ['带 permissions', projectWithPermissions, '(顶层).permissions', 'permissions'],
  ] as const)('%s：报出问题并跳过项目层', (_label, content, path, messagePart) => {
    const sandbox = makeSandbox();
    writeConfig(sandbox.projectConfig, content);

    const loaded = load(sandbox);
    const issue = issueAt(loaded.issues, path);

    expect(issue?.message, path).toContain(messagePart);
    expect(issue?.source).toBe('project');
    expect(loaded.layers.map(layer => layer.source)).toEqual(['builtin']);
  });

  it('项目级把任务指向不存在的模型：问题归在项目层', () => {
    const sandbox = makeSandbox();
    writeConfig(sandbox.projectConfig, `{ "tasks": { "review": "no-such-model" } }`);

    const issue = issueAt(load(sandbox).issues, 'tasks.review');

    expect(issue?.message).toContain('no-such-model');
    expect(issue?.source).toBe('project');
  });
});

describe('loadConfig：代理提醒', () => {
  it('设了代理变量而开关没开 → 一条提醒；不影响 issues', () => {
    const loaded = load(makeSandbox(), { HTTPS_PROXY: 'http://127.0.0.1:7890' });

    expect(loaded.warnings).toHaveLength(1);
    expect(loaded.warnings[0]).toContain('NODE_USE_ENV_PROXY');
    expect(loaded.issues).toEqual([]);
  });

  it.each([
    ['小写变量同样算', { https_proxy: 'http://127.0.0.1:7890' }, 1],
    ['开关已开就不提醒', { HTTPS_PROXY: 'http://127.0.0.1:7890', NODE_USE_ENV_PROXY: '1' }, 0],
    ['只设 NO_PROXY 不算用代理', { NO_PROXY: '127.0.0.1' }, 0],
  ] as const)('%s', (_label, env, warningCount) => {
    expect(load(makeSandbox(), env).warnings).toHaveLength(warningCount);
  });
});
