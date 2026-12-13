import type { ModelProfile } from '../src/index.js';

/** 一份能力位写全的基准 profile；测试按需覆盖其中几项。 */
export function profileOf(overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    id: 'm',
    supportsTools: true,
    supportsParallelToolCalls: true,
    reasoning: 'none',
    structuredOutput: 'none',
    supportsImageInput: true,
    supportsVideoInput: true,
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
