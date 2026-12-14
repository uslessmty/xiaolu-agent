import type {
  HarnessConfig,
  MediaStore,
  ModelProfile,
  ModelProvider,
  ProviderConfig,
} from '@xiaolu-agent/core';
import { ConfigError } from '@xiaolu-agent/core';

import type { ChatCompletionsOptions } from './chat-completions/provider.js';
import { createOpenAiProvider } from './openai/index.js';
import { createOpenAiCompatibleProvider } from './openai-compatible/index.js';

export type { ChatCompletionsOptions } from './chat-completions/provider.js';
export type {
  ChatCompletionsMessage,
  ChatCompletionsRequestBody,
  ChatCompletionsRequestContext,
} from './chat-completions/request.js';

export interface ProviderFactoryOptions {
  readonly fetch?: typeof globalThis.fetch;
  readonly mediaStore?: MediaStore;
  /** 各线路读 key 的环境变量表；缺省读进程环境。 */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * 给配置里每条可用的线路造一个 ModelProvider：kind 为 openai / openai-compatible 的厂商各一个，
 * anthropic / gemini 不产出（引用它们时由调用方按"线路不可用"报配置错误）。
 */
export function createProviders(
  config: HarnessConfig,
  options: ProviderFactoryOptions = {},
): ReadonlyMap<string, ModelProvider> {
  const providers = new Map<string, ModelProvider>();
  for (const [id, providerConfig] of Object.entries(config.providers ?? {})) {
    const provider = createProvider(id, providerConfig, options);
    if (provider !== undefined) providers.set(id, provider);
  }
  return providers;
}

function createProvider(
  id: string,
  providerConfig: ProviderConfig,
  options: ProviderFactoryOptions,
): ModelProvider | undefined {
  if (providerConfig.kind === 'openai') {
    return createOpenAiProvider(compatibleOptionsOf(id, providerConfig, options));
  }
  if (providerConfig.kind !== 'openai-compatible') return undefined;
  if (providerConfig.baseUrl === undefined) {
    throw new ConfigError([
      { path: `providers.${id}.baseUrl`, message: 'openai-compatible 厂商必须配置 baseUrl' },
    ]);
  }
  return createOpenAiCompatibleProvider(compatibleOptionsOf(id, providerConfig, options));
}

function compatibleOptionsOf(
  id: string,
  providerConfig: ProviderConfig,
  options: ProviderFactoryOptions,
): ChatCompletionsOptions {
  const profiles = new Map<string, ModelProfile>();
  for (const profile of providerConfig.models ?? []) profiles.set(profile.id, profile);
  return {
    id,
    baseUrl: providerConfig.baseUrl ?? '',
    ...(providerConfig.apiKeyEnv === undefined ? {} : { apiKeyEnv: providerConfig.apiKeyEnv }),
    profiles,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.mediaStore === undefined ? {} : { mediaStore: options.mediaStore }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(providerConfig.compat === undefined ? {} : { compat: providerConfig.compat }),
  };
}
