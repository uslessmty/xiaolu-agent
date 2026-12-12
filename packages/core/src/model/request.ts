import type { ReasoningEffort } from './capabilities.js';
import type { Message } from './message.js';

/** JSON Schema 的真身：SDK 不解析、只透传给厂商。 */
export type JsonSchema = { readonly [key: string]: unknown };

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
}

/** 与 ModelCapabilities.reasoning 对应：onoff 取 enabled，effort 取 effort，budget 取 budgetTokens。 */
export type ReasoningParams =
  | { readonly enabled: boolean }
  | { readonly effort: ReasoningEffort }
  | { readonly budgetTokens: number };

export interface RequestParams {
  readonly maxTokens?: number;
  readonly temperature?: number;
  readonly topP?: number;
  readonly stopSequences?: readonly string[];
  readonly reasoning?: ReasoningParams;
  readonly seed?: number;
}

/** system 提示以 role 为 system 的消息留在 messages 中，与会话投影的形状一致。 */
export interface ModelRequest {
  readonly messages: readonly Message[];
  readonly tools?: readonly ToolDefinition[];
  readonly params?: RequestParams;
}
