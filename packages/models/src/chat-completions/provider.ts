import type {
  CompatOptions,
  MediaStore,
  MergedCompat,
  ModelProfile,
  ModelProvider,
  StreamEvent,
  StreamOptions,
} from '@xiaolu-agent/core';
import type { ModelRequest } from '@xiaolu-agent/core';
import { ConfigError, mergeCompat } from '@xiaolu-agent/core';

import type { StreamTimeouts } from '../internal/http.js';
import { DEFAULT_STREAM_TIMEOUTS, postStream } from '../internal/http.js';
import { buildChatCompletionsRequest } from './request.js';
import { parseChatCompletionsStream } from './stream.js';

const CHAT_COMPLETIONS_PATH = '/chat/completions';

/** 没有模型表的厂商：任意模型 id 都按这组保守能力位处理。 */
export const OPEN_PROVIDER_DEFAULT_PROFILE: Omit<ModelProfile, 'id'> = {
  supportsTools: true,
  supportsParallelToolCalls: false,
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

export interface ChatCompletionsOptions {
  /** 厂商 id，也是 ModelProvider.id；配置问题的路径以它开头。 */
  readonly id: string;
  /** 适配器在其后拼 /chat/completions。 */
  readonly baseUrl: string;
  readonly apiKeyEnv?: string;
  /** 厂商级默认（含 auth）；模型级在 profile.compat。 */
  readonly compat?: CompatOptions;
  /** 封闭列表；开放厂商传空 Map。 */
  readonly profiles: ReadonlyMap<string, ModelProfile>;
  readonly fetch?: typeof globalThis.fetch;
  /** 只给其中一项时，另一项仍是默认值。 */
  readonly timeouts?: Partial<StreamTimeouts>;
  /** 解析 { ref } 来源；缺省遇到 ref 即 InvalidRequestError。 */
  readonly mediaStore?: MediaStore;
}

export type { StreamTimeouts };

/**
 * 一条 chat.completions 线路：发一次请求、读一条流。只做单次请求，不重试不回退。
 */
export function createChatCompletionsProvider(
  options: ChatCompletionsOptions,
  fixedCompat?: MergedCompat,
): ModelProvider {
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const timeouts: StreamTimeouts = {
    firstByteMs: options.timeouts?.firstByteMs ?? DEFAULT_STREAM_TIMEOUTS.firstByteMs,
    idleMs: options.timeouts?.idleMs ?? DEFAULT_STREAM_TIMEOUTS.idleMs,
  };

  return {
    id: options.id,
    async *stream(
      request: ModelRequest,
      streamOptions: StreamOptions,
    ): AsyncGenerator<StreamEvent> {
      const profile = profileOf(options, streamOptions.model);
      const compat = fixedCompat ?? mergeCompat(profile, providerConfigOf(options));
      const requestBody = await buildChatCompletionsRequest(request, {
        profile,
        resolvedCompat: compat,
        model: streamOptions.model,
        ...(options.mediaStore === undefined ? {} : { mediaStore: options.mediaStore }),
      });

      const response = await postStream(
        `${baseUrl}${CHAT_COMPLETIONS_PATH}`,
        {
          method: 'POST',
          headers: requestHeadersOf(options, compat),
          body: JSON.stringify(requestBody),
          ...(streamOptions.signal === undefined ? {} : { signal: streamOptions.signal }),
        },
        { timeouts, ...(options.fetch === undefined ? {} : { fetch: options.fetch }) },
      );
      const body = response.body;
      if (body === null) return;
      yield* parseChatCompletionsStream(body, compat);
    },
  };
}

/** 模型表里查得到用查到的；开放厂商对任意 id 都给默认能力位。 */
function profileOf(options: ChatCompletionsOptions, model: string): ModelProfile {
  const profile = options.profiles.get(model);
  if (profile !== undefined) return profile;
  return { ...OPEN_PROVIDER_DEFAULT_PROFILE, id: model };
}

function providerConfigOf(options: ChatCompletionsOptions): {
  readonly kind: 'openai-compatible';
  readonly compat?: CompatOptions;
} {
  return {
    kind: 'openai-compatible',
    ...(options.compat === undefined ? {} : { compat: options.compat }),
  };
}

function requestHeadersOf(options: ChatCompletionsOptions, compat: MergedCompat): Headers {
  const headers = new Headers({
    'content-type': 'application/json',
    accept: 'text/event-stream',
  });
  if (compat.auth === 'none') return headers;
  const apiKey = readApiKey(options);
  if (compat.auth === 'bearer') headers.set('authorization', `Bearer ${apiKey}`);
  else headers.set(compat.auth, apiKey);
  return headers;
}

/** 读 key：没配环境变量名或环境变量为空都是配置错误，不发请求。 */
function readApiKey(options: ChatCompletionsOptions): string {
  const envName = options.apiKeyEnv;
  const value = envName === undefined ? undefined : process.env[envName];
  if (envName === undefined || value === undefined || value.trim().length === 0) {
    throw new ConfigError([
      {
        path: `providers.${options.id}.apiKeyEnv`,
        message:
          envName === undefined
            ? '这条线路需要 key，但没有配置 apiKeyEnv'
            : `环境变量 ${envName} 没有设置或为空`,
      },
    ]);
  }
  return value;
}
