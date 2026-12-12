import type { ModelProfile, ProviderConfig, ReasoningMode } from '@xiaolu-agent/core';
import { DEFAULT_COMPAT, mergeCompat } from '@xiaolu-agent/core';
import { startFakeModel } from '@xiaolu-agent/fake-model';
import { describe, expect, it } from 'vitest';

import { createProviders } from '../src/index.js';
import { createOpenAiProvider } from '../src/openai/index.js';
import { buildChatCompletionsRequest } from '../src/openai-compatible/index.js';
import { builtinConfig } from '../src/registry/data.js';

/** 视频上限没在厂商文档里核对过的模型：这些模型的 videoInputLimits 允许缺省。 */
const VIDEO_LIMITS_UNKNOWN: ReadonlySet<string> = new Set([
  'glm-4.5v',
  'glm-4.6v',
  'glm-4.6v-flash',
  'glm-5.3-flash',
  'glm-5.3-flashx',
  'glm-5.3-flashx-legal',
  'glm-5.4',
  'glm-5v-turbo',
  'qwen3.8-omni-flash',
  'qwen3.5-omni-plus',
  'kimi-k3',
  'kimi-k3.1-pro',
]);

/** 每种思考策略能表达的模型思考模式；注册表里不该出现"模型支持某种控制、线路却表达不了"的组合。 */
const MODES_EXPRESSIBLE_BY_STRATEGY: Readonly<Record<string, readonly ReasoningMode[]>> = {
  none: ['none', 'onoff', 'effort', 'budget'],
  'openai-effort': ['effort'],
  'thinking-type': ['effort', 'onoff'],
  'qwen-enable-thinking': ['onoff'],
};

const providers = builtinConfig.config.providers ?? {};
const providerEntries = Object.entries(providers);
const closedProviders = providerEntries.filter(([, config]) => (config.models ?? []).length > 0);
/** 封闭的 OpenAI 兼容厂商：思考字段名由 compat 声明；openai 线路的 quirk 写死，不在此列。 */
const compatibleClosedProviders = closedProviders.filter(
  ([, config]) => config.kind === 'openai-compatible',
);

function providerConfigOf(name: string): ProviderConfig {
  const config = providers[name];
  if (config === undefined) throw new Error(`内置注册表里没有厂商 ${name}`);
  return config;
}

function modelsOf(name: string): readonly ModelProfile[] {
  return providerConfigOf(name).models ?? [];
}

describe('内置注册表：厂商', () => {
  it('来源标记为内置层，共九个厂商', () => {
    expect(builtinConfig.source).toBe('builtin');
    expect(providerEntries.map(([name]) => name).sort()).toEqual([
      'dashscope',
      'deepseek',
      'kimi',
      'ollama',
      'openai',
      'zai',
      'zai-coding-plan',
      'zhipuai',
      'zhipuai-coding-plan',
    ]);
  });

  it.each(providerEntries)('%s：kind、展示名与 baseUrl 齐全，路径形状合法', (name, config) => {
    expect(['openai', 'openai-compatible']).toContain(config.kind);
    expect(config.name).toBeTruthy();
    expect(config.baseUrl).toMatch(/^https?:\/\//);
    expect(config.baseUrl).not.toMatch(/\/chat\/completions$/);
    expect(name).toMatch(/^[a-z0-9-]+$/);
  });

  it('需要 key 的厂商都写了 apiKeyEnv；只有本地 Ollama 不需要', () => {
    for (const [name, config] of providerEntries) {
      const needsKey =
        mergeCompat({ ...OPEN_PROVIDER_PROFILE_STUB, id: 'x' }, config).auth !== 'none';
      if (needsKey) expect(config.apiKeyEnv, name).toMatch(/^[A-Z][A-Z0-9_]+$/);
      else expect(name).toBe('ollama');
    }
  });

  it('compat 只出现在 openai-compatible 厂商上（厂商级与模型级都是）', () => {
    for (const [name, config] of providerEntries) {
      if (config.kind === 'openai') {
        expect(config.compat, name).toBeUndefined();
        for (const model of config.models ?? [])
          expect(model.compat, `${name}/${model.id}`).toBeUndefined();
      }
    }
  });

  it('Ollama 是开放厂商：没有模型表、不带 key', () => {
    expect(providers.ollama).toEqual({
      kind: 'openai-compatible',
      name: 'Ollama（本地）',
      baseUrl: 'http://127.0.0.1:11434/v1',
      compat: { auth: 'none' },
    });
  });

  it('每条内置线路都能造出 ModelProvider', () => {
    expect([...createProviders(builtinConfig.config).keys()].sort()).toEqual(
      providerEntries.map(([name]) => name).sort(),
    );
  });
});

describe('内置注册表：模型', () => {
  it.each(closedProviders)('%s：每个模型的必填能力位齐全、id 不重复', (name, config) => {
    const ids = (config.models ?? []).map(model => model.id);
    expect(new Set(ids).size, name).toBe(ids.length);
    for (const model of config.models ?? []) {
      for (const key of [
        'supportsTools',
        'supportsParallelToolCalls',
        'reasoning',
        'structuredOutput',
        'supportsImageInput',
        'supportsVideoInput',
        'supportsAudioInput',
        'supportsFileInput',
        'promptCaching',
        'contextWindow',
        'maxOutputTokens',
        'systemPrompt',
        'toolResult',
      ] as const) {
        expect(model[key], `${name}/${model.id} 缺 ${key}`).not.toBeUndefined();
      }
      expect(model.contextWindow).toBeGreaterThan(0);
      expect(model.maxOutputTokens).toBeGreaterThan(0);
    }
  });

  it.each(closedProviders)('%s：单价全部非负，输入输出价必有', (name, config) => {
    for (const model of config.models ?? []) {
      expect(model.cost, `${name}/${model.id} 缺 cost`).toBeDefined();
      for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
        const price = model.cost?.[key];
        if (price !== undefined)
          expect(price, `${name}/${model.id}.cost.${key}`).toBeGreaterThanOrEqual(0);
      }
      expect(model.cost?.input).toBeTypeOf('number');
      expect(model.cost?.output).toBeTypeOf('number');
    }
  });

  it.each(closedProviders)('%s：思考控制策略能表达每个模型的思考模式', (name, config) => {
    for (const model of config.models ?? []) {
      const merged = mergeCompat(model, config);
      const expressible = MODES_EXPRESSIBLE_BY_STRATEGY[merged.reasoningRequest];
      expect(expressible, `${merged.reasoningRequest} 不是已知策略`).toBeDefined();
      expect(
        expressible,
        `${name}/${model.id} 是 ${model.reasoning} 模式，线路策略 ${merged.reasoningRequest} 表达不了`,
      ).toContain(model.reasoning);
    }
  });

  it.each(compatibleClosedProviders)(
    '%s：思考字段名已声明，流里的思考内容才不会被丢掉',
    (_name, config) => {
      for (const model of config.models ?? []) {
        expect(mergeCompat(model, config).reasoningField).toBe('reasoning_content');
      }
    },
  );

  it('支持视频输入的模型要么带 videoInputLimits，要么在已知上限未知的名单里', () => {
    for (const [name, config] of closedProviders) {
      for (const model of config.models ?? []) {
        if (!model.supportsVideoInput) continue;
        if (model.videoInputLimits === undefined)
          expect(VIDEO_LIMITS_UNKNOWN, `${name}/${model.id}`).toContain(model.id);
      }
    }
    for (const id of VIDEO_LIMITS_UNKNOWN) {
      expect(
        closedProviders.some(([, config]) => config.models?.some(model => model.id === id)),
        id,
      ).toBe(true);
    }
  });

  it('文件输入与音频输入只出现在输入模态确实包含它们的模型上', () => {
    expect(modelsOf('zhipuai-coding-plan').map(model => model.supportsFileInput)).toEqual([
      true,
      false,
      true,
    ]);
    expect(
      modelsOf('openai').map(model => [model.supportsFileInput, model.supportsAudioInput]),
    ).toEqual([
      [true, false],
      [false, false],
      [true, false],
    ]);
    expect(
      modelsOf('dashscope')
        .filter(model => model.supportsAudioInput)
        .map(model => model.id),
    ).toEqual(['qwen3.8-omni-flash', 'qwen3.5-omni-plus']);
  });

  it('智谱与 Z.AI 开放平台收录在售的全线对话模型，两家模型 id 一致、单价各自取值', () => {
    const domestic = modelsOf('zhipuai');
    const international = modelsOf('zai');

    expect(domestic.length).toBeGreaterThanOrEqual(15);
    expect(international.length).toBeGreaterThanOrEqual(domestic.length);
    for (const model of domestic) {
      expect(
        international.map(candidate => candidate.id),
        model.id,
      ).toContain(model.id);
    }
    expect(domestic.map(model => model.id)).toEqual(
      expect.arrayContaining(['glm-4.7', 'glm-5.4', 'glm-5.3']),
    );
    const domesticGlm47 = domestic.find(model => model.id === 'glm-4.7');
    const internationalGlm47 = international.find(model => model.id === 'glm-4.7');
    expect(domesticGlm47?.cost).toEqual({ input: 0.44819, output: 2.09153, cacheRead: 0.08964 });
    expect(internationalGlm47?.cost).toEqual({ input: 0.6, output: 2.2, cacheRead: 0.11 });
  });

  it('智谱 coding plan（国内与国际）的模型 id 恰为三个套餐模型', () => {
    for (const name of ['zhipuai-coding-plan', 'zai-coding-plan']) {
      expect(modelsOf(name).map(model => model.id)).toEqual([
        'glm-5.3-flash',
        'glm-5.3',
        'glm-5.4',
      ]);
    }
  });

  it('openai 线路用内置模型表发请求：写死的 quirk 生效（reasoning_effort、max_completion_tokens、不发 temperature）', async () => {
    const server = await startFakeModel([
      { kind: 'stream', chunks: [{ delta: { content: 'ok' } }, { finish: 'stop' }, 'done'] },
    ]);
    const config = providerConfigOf('openai');
    const apiKeyEnv = config.apiKeyEnv ?? 'OPENAI_API_KEY';
    process.env[apiKeyEnv] = 'registry-test-key';
    try {
      const provider = createOpenAiProvider({
        id: 'openai',
        baseUrl: server.url,
        apiKeyEnv,
        profiles: new Map((config.models ?? []).map(model => [model.id, model])),
      });
      const events = [];
      for await (const event of provider.stream(
        {
          messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
          params: { reasoning: { effort: 'high' }, maxTokens: 64, temperature: 0.2 },
        },
        { model: 'gpt-5.4' },
      )) {
        events.push(event);
      }

      expect(server.requests[0]?.body).toMatchObject({
        model: 'gpt-5.4',
        reasoning_effort: 'high',
        max_completion_tokens: 64,
      });
      expect(server.requests[0]?.body).not.toHaveProperty('temperature');
      expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' });
    } finally {
      Reflect.deleteProperty(process.env, apiKeyEnv);
      await server.close();
    }
  });

  it('不写 compat 的字段回落到默认值：DeepSeek 与智谱只覆盖思考相关的三项', () => {
    expect(
      mergeCompat(
        modelsOf('deepseek')[0] ?? OPEN_PROVIDER_PROFILE_STUB,
        providerConfigOf('deepseek'),
      ),
    ).toEqual({
      ...DEFAULT_COMPAT,
      reasoningRequest: 'thinking-type',
      reasoningField: 'reasoning_content',
      dropTemperatureForReasoning: true,
    });
  });

  it.each([
    [
      'deepseek',
      'deepseek-flash',
      { thinking: { type: 'enabled' }, reasoning_effort: 'low' },
      false,
    ],
    ['kimi', 'kimi-k3', { reasoning_effort: 'low' }, true],
  ] as const)(
    '%s：--effort low 按官方文档写明的字段发出去',
    async (name, modelId, thinkingFields, sendsTemperature) => {
      const config = providerConfigOf(name);
      const model = modelsOf(name).find(candidate => candidate.id === modelId);
      const compat = config.compat;
      if (model === undefined || compat === undefined) throw new Error(`注册表数据不完整：${name}`);

      const body = await buildChatCompletionsRequest(
        {
          messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
          params: { reasoning: { effort: 'low' }, maxTokens: 64, temperature: 0.2 },
        },
        { profile: model, compat },
      );

      expect(body).toMatchObject(thinkingFields);
      expect(body).toHaveProperty('max_tokens', 64);
      // DeepSeek 的思考模式下采样参数不生效，不发；Kimi 照发。
      expect('temperature' in body).toBe(sendsTemperature);
      if (name === 'kimi') expect(body).not.toHaveProperty('thinking');
    },
  );

  it('模型级 compat 覆盖厂商级：不思考的 qwen3.5-omni-plus 不发思考开关', () => {
    const config = providerConfigOf('dashscope');
    const thinking = modelsOf('dashscope').find(model => model.id === 'qwen4-max');
    const nonThinking = modelsOf('dashscope').find(model => model.id === 'qwen3.5-omni-plus');

    expect(thinking !== undefined && mergeCompat(thinking, config).reasoningRequest).toBe(
      'qwen-enable-thinking',
    );
    expect(nonThinking !== undefined && mergeCompat(nonThinking, config).reasoningRequest).toBe(
      'none',
    );
  });
});

const OPEN_PROVIDER_PROFILE_STUB: ModelProfile = {
  id: 'stub',
  supportsTools: false,
  supportsParallelToolCalls: false,
  reasoning: 'none',
  structuredOutput: 'none',
  supportsImageInput: false,
  supportsVideoInput: false,
  supportsAudioInput: false,
  supportsFileInput: false,
  promptCaching: 'none',
  contextWindow: 1,
  maxOutputTokens: 1,
  systemPrompt: 'system',
  toolResult: 'role',
};
