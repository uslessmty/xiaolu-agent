import { OPENAI_COMPAT } from '@xiaolu-agent/core';

import type { ChatCompletionsOptions } from '../chat-completions/provider.js';
import { createChatCompletionsProvider } from '../chat-completions/provider.js';

export type { StreamTimeouts } from '../chat-completions/provider.js';

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';
const DEFAULT_OPENAI_API_KEY_ENV = 'OPENAI_API_KEY';

/** OpenAI 原生线路：quirk 写死，配置不可覆盖。 */
export function createOpenAiProvider(
  options: Omit<ChatCompletionsOptions, 'compat' | 'baseUrl'> & { readonly baseUrl?: string },
) {
  return createChatCompletionsProvider(
    {
      ...options,
      baseUrl: options.baseUrl ?? DEFAULT_OPENAI_BASE_URL,
      apiKeyEnv: options.apiKeyEnv ?? DEFAULT_OPENAI_API_KEY_ENV,
    },
    OPENAI_COMPAT,
  );
}
