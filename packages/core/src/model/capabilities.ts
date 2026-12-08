export type ReasoningMode = 'none' | 'onoff' | 'effort' | 'budget';
export type StructuredOutputMode = 'none' | 'json_object' | 'json_schema';
export type PromptCachingMode = 'none' | 'automatic' | 'explicit';
export type SystemPromptMode = 'system' | 'developer' | 'prefill';
export type ToolResultMode = 'role' | 'user-blocks';

/** 视频输入的厂商上限。缺省的字段表示未知，适配器不检查。 */
export interface VideoInputLimits {
  /** 超过它适配器不再内联 base64，改走上传或要求公网地址。按解码后的字节数计。 */
  readonly maxInlineBytes?: number;
  readonly maxBytes?: number;
  readonly maxDurationSeconds?: number;
}

/**
 * 一个模型的能力位。适配器据此决定如何表达请求以及如何降级，不在代码里判断厂商；
 * 网关据此在发请求前拒绝模型不支持的输入。
 */
export interface ModelCapabilities {
  readonly supportsTools: boolean;
  readonly supportsParallelToolCalls: boolean;
  readonly reasoning: ReasoningMode;
  readonly structuredOutput: StructuredOutputMode;
  readonly supportsImageInput: boolean;
  readonly supportsVideoInput: boolean;
  readonly supportsAudioInput: boolean;
  /** 仅 supportsVideoInput 为 true 时有意义。 */
  readonly videoInputLimits?: VideoInputLimits;
  readonly promptCaching: PromptCachingMode;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly systemPrompt: SystemPromptMode;
  readonly toolResult: ToolResultMode;
}

export interface ModelProfile extends ModelCapabilities {
  readonly id: string;
}
