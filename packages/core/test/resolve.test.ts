import { describe, expect, it } from 'vitest';

import type { HarnessConfig, ModelProfile } from '../src/index.js';
import {
  ConfigError,
  createModelCatalog,
  OPEN_PROVIDER_DEFAULT_PROFILE,
  parseModelReference,
} from '../src/index.js';

function profileOf(id: string): ModelProfile {
  return {
    id,
    supportsTools: true,
    supportsParallelToolCalls: true,
    reasoning: 'none',
    structuredOutput: 'none',
    supportsImageInput: false,
    supportsVideoInput: false,
    supportsAudioInput: false,
    supportsFileInput: false,
    promptCaching: 'none',
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    systemPrompt: 'system',
    toolResult: 'role',
  };
}

const config: HarnessConfig = {
  providers: {
    'zhipuai-coding-plan': {
      kind: 'openai-compatible',
      models: [profileOf('glm-5.4'), profileOf('glm-5.3')],
    },
    zai: { kind: 'openai-compatible', models: [profileOf('glm-5.4')] },
    openai: { kind: 'openai', models: [profileOf('gpt-5.4')] },
    ollama: { kind: 'openai-compatible' },
  },
  models: {
    main: { use: 'zhipuai-coding-plan/glm-5.4', fallbacks: ['gpt-5.4', 'ollama/llama3'] },
    bare: { use: 'glm-5.3' },
  },
};

const catalog = createModelCatalog(config);

/** 解析失败的 ConfigError：返回它的说明文本，便于断言。 */
function resolveError(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return error.message;
  }
  throw new Error('预期解析失败，实际成功了');
}

describe('parseModelReference', () => {
  it('只按第一个 / 切；前缀是已知厂商才是限定写法', () => {
    expect(parseModelReference('openrouter/openai/gpt-4o', ['openai', 'openrouter'])).toEqual({
      provider: 'openrouter',
      model: 'openai/gpt-4o',
    });
    expect(parseModelReference('openrouter/openai/gpt-4o', ['openai'])).toEqual({
      model: 'openrouter/openai/gpt-4o',
    });
    expect(parseModelReference('glm-5.4', ['openai'])).toEqual({ model: 'glm-5.4' });
    expect(parseModelReference('/leading', ['openai'])).toEqual({ model: '/leading' });
  });
});

describe('createModelCatalog：模型引用', () => {
  it('裸写唯一命中', () => {
    expect(catalog.resolve('gpt-5.4')).toEqual({
      provider: 'openai',
      model: 'gpt-5.4',
      profile: profileOf('gpt-5.4'),
    });
    expect(catalog.resolve('glm-5.3').provider).toBe('zhipuai-coding-plan');
  });

  it('裸写命中多家 → 配置错误，列出全部候选的限定写法', () => {
    const message = resolveError(() => catalog.resolve('glm-5.4'));

    expect(message).toContain('zhipuai-coding-plan/glm-5.4');
    expect(message).toContain('zai/glm-5.4');
    expect(message).not.toContain('ollama/glm-5.4');
  });

  it('裸写一家都没有 → 配置错误，提示用 models list 查看', () => {
    expect(resolveError(() => catalog.resolve('no-such-model'))).toContain('models list');
  });

  it('限定写法命中', () => {
    expect(catalog.resolve('zai/glm-5.4').provider).toBe('zai');
    expect(catalog.resolve('zhipuai-coding-plan/glm-5.3').model).toBe('glm-5.3');
  });

  it('限定写法查不到 → 配置错误，点名厂商与模型', () => {
    const message = resolveError(() => catalog.resolve('openai/glm-5.4'));

    expect(message).toContain('openai');
    expect(message).toContain('glm-5.4');
  });

  it('开放厂商接受任意模型 id，能力位是保守默认', () => {
    const resolved = catalog.resolve('ollama/llama3');

    expect(resolved).toEqual({
      provider: 'ollama',
      model: 'llama3',
      profile: { ...OPEN_PROVIDER_DEFAULT_PROFILE, id: 'llama3' },
    });
    expect(resolved.profile.supportsImageInput).toBe(false);
    expect(resolved.profile.contextWindow).toBe(128_000);
  });

  it('开放厂商不参与裸写查找', () => {
    expect(resolveError(() => catalog.resolve('llama3'))).toContain('找不到模型 llama3');
  });

  it('配置里的厂商都在目录里，带各自的配置', () => {
    expect([...catalog.providers.keys()].sort()).toEqual([
      'ollama',
      'openai',
      'zai',
      'zhipuai-coding-plan',
    ]);
    expect(catalog.providers.get('openai')?.config.kind).toBe('openai');
    expect(catalog.providers.get('openai')?.profileFor('glm-5.4')).toBeUndefined();
  });

  it('解析失败是 ConfigError，问题路径就是传入的引用', () => {
    expect(resolveError(() => catalog.resolve('no-such-model'))).toContain('no-such-model');
  });
});

describe('createModelCatalog：别名链', () => {
  it('别名优先于模型引用：取 use 为主模型，fallbacks 依次解析', () => {
    const chain = catalog.aliasChain('main');

    expect(chain.primary).toMatchObject({ provider: 'zhipuai-coding-plan', model: 'glm-5.4' });
    expect(chain.fallbacks).toEqual([
      { provider: 'openai', model: 'gpt-5.4', profile: profileOf('gpt-5.4') },
      {
        provider: 'ollama',
        model: 'llama3',
        profile: { ...OPEN_PROVIDER_DEFAULT_PROFILE, id: 'llama3' },
      },
    ]);
  });

  it('不是别名的值当作模型引用，回退为空', () => {
    expect(catalog.aliasChain('gpt-5.4')).toEqual({
      primary: { provider: 'openai', model: 'gpt-5.4', profile: profileOf('gpt-5.4') },
      fallbacks: [],
    });
    expect(catalog.aliasChain('bare').primary.model).toBe('glm-5.3');
  });

  it('别名名字与某个模型 id 相同时，别名表优先', () => {
    const shadowing = createModelCatalog({
      ...config,
      models: { 'gpt-5.4': { use: 'zai/glm-5.4' } },
    });

    expect(shadowing.aliasChain('gpt-5.4').primary.provider).toBe('zai');
  });

  it('别名指向不存在的模型 → 配置错误，路径指向别名表的那一项', () => {
    const broken = createModelCatalog({
      ...config,
      models: { main: { use: 'no-such-model', fallbacks: ['gpt-5.4', 'also-missing'] } },
    });
    const caught: unknown = (() => {
      try {
        broken.aliasChain('main');
        return undefined;
      } catch (error) {
        return error;
      }
    })();

    expect(caught).toBeInstanceOf(ConfigError);
    if (!(caught instanceof ConfigError)) throw new Error('预期 ConfigError');
    expect(caught.issues.map(issue => issue.path)).toEqual(['models.main.use']);
  });

  it('回退链里有解析不了的模型 → 配置错误，路径带下标', () => {
    const broken = createModelCatalog({
      ...config,
      models: { main: { use: 'gpt-5.4', fallbacks: ['gpt-5.4', 'also-missing'] } },
    });
    const message = resolveError(() => broken.aliasChain('main'));

    expect(message).toContain('models.main.fallbacks[1]');
  });
});
