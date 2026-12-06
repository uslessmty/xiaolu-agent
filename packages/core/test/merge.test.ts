import { describe, expect, it } from 'vitest';

import type { ConfigLayer, HarnessConfig, PermissionRule } from '../src/index.js';
import { mergeConfig } from '../src/index.js';

/** 把松散的对象字面量当作一层的配置输入。 */
function configFrom(value: Record<string, unknown>): HarnessConfig {
  return value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJsonObject(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isPlainRecord(parsed)) throw new Error('测试输入必须是 JSON 对象');
  return parsed;
}

function deepFreeze(node: unknown): void {
  if (typeof node !== 'object' || node === null || Object.isFrozen(node)) return;
  for (const key of Reflect.ownKeys(node)) {
    const child: unknown = Reflect.get(node, key);
    deepFreeze(child);
  }
  Object.freeze(node);
}

const userLayer = (config: HarnessConfig): ConfigLayer => ({ source: 'user', config });
const projectLayer = (config: HarnessConfig): ConfigLayer => ({ source: 'project', config });
const cliLayer = (config: HarnessConfig): ConfigLayer => ({ source: 'cli', config });

const userDenyRule: PermissionRule = {
  tool: 'read',
  match: { path: '.env*' },
  decision: 'deny',
};
const projectAllowRule: PermissionRule = {
  tool: 'read',
  match: { path: '.env*' },
  decision: 'allow',
};

describe('mergeConfig', () => {
  it('嵌套对象递归深合并，后一层覆盖前一层', () => {
    const merged = mergeConfig([
      userLayer(
        configFrom({
          providers: {
            relay: {
              kind: 'openai-compatible',
              baseUrl: 'https://relay.example/v1',
              models: [{ id: 'model-a', contextWindow: 200000 }],
            },
          },
          tasks: { loop: 'main', title: 'fast' },
        }),
      ),
      projectLayer(
        configFrom({
          providers: { relay: { apiKeyEnv: 'RELAY_API_KEY' } },
          tasks: { loop: 'fast' },
        }),
      ),
    ]);

    expect(merged.config).toEqual({
      providers: {
        relay: {
          kind: 'openai-compatible',
          baseUrl: 'https://relay.example/v1',
          models: [{ id: 'model-a', contextWindow: 200000 }],
          apiKeyEnv: 'RELAY_API_KEY',
        },
      },
      tasks: { loop: 'fast', title: 'fast' },
    });
  });

  it('数组整体替换而不拼接', () => {
    const merged = mergeConfig([
      userLayer(
        configFrom({ models: { main: { use: 'model-a', fallbacks: ['model-b', 'model-c'] } } }),
      ),
      projectLayer(configFrom({ models: { main: { fallbacks: ['model-d'] } } })),
    ]);

    expect(merged.config.models?.main?.fallbacks).toEqual(['model-d']);
  });

  it('值为 undefined 的键视为不存在', () => {
    const projectConfig = configFrom({
      models: { main: { use: 'model-a', fallbacks: undefined } },
    });

    const merged = mergeConfig([
      userLayer(configFrom({ models: { main: { use: 'model-b', fallbacks: ['model-c'] } } })),
      projectLayer(projectConfig),
    ]);

    expect(merged.config.models?.main).toEqual({ use: 'model-a', fallbacks: ['model-c'] });
  });

  it('null 作为普通值覆盖', () => {
    const merged = mergeConfig([
      userLayer(configFrom({ models: { main: { use: 'model-a' } } })),
      projectLayer(configFrom({ models: { main: null } })),
    ]);

    expect(merged.config.models?.main).toBeNull();
  });

  it('忽略 __proto__、constructor、prototype 键，且不改变输出对象的原型', () => {
    const maliciousConfig = parseJsonObject(
      '{"__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted": true}}, "tasks": {"loop": "main"}}',
    );

    const merged = mergeConfig([userLayer(configFrom(maliciousConfig))]);
    const innocentObject: { polluted?: boolean } = {};

    expect(merged.config).toEqual({ tasks: { loop: 'main' } });
    expect(Object.getPrototypeOf(merged.config)).toBe(Object.prototype);
    expect(innocentObject.polluted).toBeUndefined();
  });

  it('permissions.rules 不参与合并，按层原样返回，顺序与传入顺序一致', () => {
    const merged = mergeConfig([
      userLayer(configFrom({ permissions: { rules: [userDenyRule] }, tasks: { loop: 'main' } })),
      projectLayer(configFrom({ permissions: { rules: [projectAllowRule] } })),
      cliLayer(configFrom({ models: { main: { use: 'model-a' } } })),
    ]);

    expect(merged.ruleLayers).toEqual([
      { source: 'user', rules: [userDenyRule] },
      { source: 'project', rules: [projectAllowRule] },
    ]);
    expect(merged.config.permissions).toEqual({});
  });

  it('只有一层时，合并结果等于该层去掉 rules', () => {
    const config = configFrom({
      models: { main: { use: 'model-a' } },
      permissions: { rules: [userDenyRule] },
    });

    const merged = mergeConfig([userLayer(config)]);

    expect(merged.config).toEqual({ models: { main: { use: 'model-a' } }, permissions: {} });
    expect(merged.ruleLayers).toEqual([{ source: 'user', rules: [userDenyRule] }]);
  });

  it('空输入返回空配置与空的规则层', () => {
    expect(mergeConfig([])).toEqual({ config: {}, ruleLayers: [] });
  });

  it('不修改输入', () => {
    const userConfig = configFrom({
      models: { main: { use: 'model-a', fallbacks: ['model-b'] } },
      permissions: { rules: [userDenyRule] },
    });
    const projectConfig = configFrom({ models: { main: { use: 'model-c' } } });
    const userConfigSnapshot = JSON.stringify(userConfig);
    const projectConfigSnapshot = JSON.stringify(projectConfig);
    deepFreeze(userConfig);
    deepFreeze(projectConfig);

    mergeConfig([userLayer(userConfig), projectLayer(projectConfig)]);

    expect(JSON.stringify(userConfig)).toBe(userConfigSnapshot);
    expect(JSON.stringify(projectConfig)).toBe(projectConfigSnapshot);
  });
});
