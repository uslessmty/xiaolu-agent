import type { CompatOptions, MediaStore, ModelProfile } from '@xiaolu-agent/core';

/** 一份能力位写全的基准 profile；测试按需覆盖其中几项。 */
export function profileOf(overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    id: 'test-model',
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
    ...overrides,
  };
}

/** openai 线路的那组 quirk：按级别控制思考、推理模型换输出上限字段并丢掉采样参数。 */
export const OPENAI_LIKE_COMPAT: CompatOptions = {
  auth: 'bearer',
  reasoningRequest: 'openai-effort',
  maxTokensField: 'by-reasoning',
  sendStreamOptions: true,
  dropTemperatureForReasoning: true,
};

/** thinking.type 开关 + 顶层 reasoning_effort 的 quirk（智谱、DeepSeek），思考内容在 delta.reasoning_content。 */
export const THINKING_TYPE_COMPAT: CompatOptions = {
  reasoningRequest: 'thinking-type',
  reasoningField: 'reasoning_content',
};

/** 把若干字节按句柄存进内存的媒体库。 */
export function memoryMediaStore(entries: Readonly<Record<string, string>>): MediaStore {
  return {
    put: () => Promise.reject(new Error('测试用不到 put')),
    get: (ref: string): Promise<Uint8Array> => {
      const value = entries[ref];
      if (value === undefined) return Promise.reject(new Error(`媒体库里没有 ${ref}`));
      return Promise.resolve(new TextEncoder().encode(value));
    },
  };
}
