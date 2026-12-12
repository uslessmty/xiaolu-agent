import type { CompatOptions } from './compat.js';

export type ReasoningMode = 'none' | 'onoff' | 'effort' | 'budget';
export type StructuredOutputMode = 'none' | 'json_object' | 'json_schema';
export type PromptCachingMode = 'none' | 'automatic' | 'explicit';
/** system 提示的投递方式：role 为 system 的消息、role 为 developer 的消息，或厂商的顶层专用字段。 */
export type SystemPromptMode = 'system' | 'developer' | 'field';
export type ToolResultMode = 'role' | 'user-blocks';

/** 按级别控制思考时的取值；一个模型支持其中哪些级别由它的 profile 决定。 */
export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** 单价：USD / 1M tokens。cacheRead / cacheWrite 缺省时按 input 价计。 */
export interface Pricing {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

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
  /** 能否读文件输入（如 PDF）。 */
  readonly supportsFileInput: boolean;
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
  /** 缺省表示单价未知。 */
  readonly cost?: Pricing;
  /** 模型级的兼容线路 quirk，浅合并覆盖厂商级。 */
  readonly compat?: CompatOptions;
}
