import type { ChatCompletionsOptions } from '../chat-completions/provider.js';
import { createChatCompletionsProvider } from '../chat-completions/provider.js';

export type { StreamTimeouts } from '../chat-completions/provider.js';
export { OPEN_PROVIDER_DEFAULT_PROFILE } from '../chat-completions/provider.js';
export type {
  ChatCompletionsMessage,
  ChatCompletionsRequestBody,
  ChatCompletionsRequestContext,
} from '../chat-completions/request.js';
export { buildChatCompletionsRequest } from '../chat-completions/request.js';
export { parseChatCompletionsStream } from '../chat-completions/stream.js';

export type { ChatCompletionsOptions };

/** OpenAI 兼容线路：quirk 由厂商级 compat 与模型级 profile.compat 决定。 */
export function createOpenAiCompatibleProvider(options: ChatCompletionsOptions) {
  return createChatCompletionsProvider(options);
}
