export type ReasoningMode = 'none' | 'onoff' | 'effort' | 'budget';
export type StructuredOutputMode = 'none' | 'json_object' | 'json_schema';
export type PromptCachingMode = 'none' | 'automatic' | 'explicit';
export type SystemPromptMode = 'system' | 'developer' | 'prefill';
export type ToolResultMode = 'role' | 'user-blocks';

/**
 * 一个模型的能力位。适配器据此决定如何表达请求以及如何降级，不在代码里判断厂商。
 */
export interface ModelCapabilities {
  readonly supportsTools: boolean;
  readonly supportsParallelToolCalls: boolean;
  readonly reasoning: ReasoningMode;
  readonly structuredOutput: StructuredOutputMode;
  readonly supportsVision: boolean;
  readonly promptCaching: PromptCachingMode;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly systemPrompt: SystemPromptMode;
  readonly toolResult: ToolResultMode;
}

export interface ModelProfile extends ModelCapabilities {
  readonly id: string;
}
