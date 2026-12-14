import type { ProviderConfig } from '@xiaolu-agent/core';

import type { DotenvRejectionReason } from './dotenv.js';
import { DotenvRejectedError } from './dotenv.js';
import type { CredentialStore } from './store.js';

/** 一个厂商的 key 现在从哪里来，或者为什么没配上。 */
export type CredentialStatus =
  | { readonly state: 'not-needed' }
  | { readonly state: 'env' }
  | { readonly state: 'keychain' }
  | { readonly state: 'dotenv' }
  | { readonly state: 'rejected'; readonly reason: DotenvRejectionReason }
  | { readonly state: 'missing' };

/** 默认的鉴权方式：请求头带 Bearer token。 */
const DEFAULT_AUTH = 'bearer';

/** 这个厂商的请求要不要带 key：chat.completions 两条线路要，除非把鉴权方式设成了 none。 */
export function providerNeedsApiKey(provider: ProviderConfig): boolean {
  const usesKey = provider.kind === 'openai' || provider.kind === 'openai-compatible';
  return usesKey && (provider.compat?.auth ?? DEFAULT_AUTH) !== 'none';
}

/** 发请求时要读的环境变量名；不需要 key 的厂商是 undefined。 */
export function requiredApiKeyEnvOf(provider: ProviderConfig | undefined): string | undefined {
  if (provider === undefined || !providerNeedsApiKey(provider)) return undefined;
  return provider.apiKeyEnv;
}

export interface CredentialStatusContext {
  readonly env: Record<string, string | undefined>;
  readonly store: CredentialStore;
}

/**
 * 按与发请求时相同的顺序找一遍：进程里已有的环境变量、钥匙串、`.env`。
 * 这里只查不写，不会把 key 注入 `env`。
 */
export async function credentialStatusOf(
  provider: ProviderConfig,
  context: CredentialStatusContext,
): Promise<CredentialStatus> {
  const envName = provider.apiKeyEnv;
  if (!providerNeedsApiKey(provider) || envName === undefined) return { state: 'not-needed' };

  const fromEnv = context.env[envName];
  if (fromEnv !== undefined && fromEnv.trim().length > 0) return { state: 'env' };

  try {
    const stored = await context.store.get(envName);
    return stored === undefined ? { state: 'missing' } : { state: stored.source };
  } catch (error) {
    if (error instanceof DotenvRejectedError) return { state: 'rejected', reason: error.reason };
    throw error;
  }
}

/** 给人看的一句话。 */
export function describeCredentialStatus(status: CredentialStatus): string {
  switch (status.state) {
    case 'not-needed':
      return '无需 key';
    case 'env':
      return '环境变量';
    case 'keychain':
      return '钥匙串';
    case 'dotenv':
      return '.env';
    case 'rejected':
      return status.reason === 'permissions'
        ? '.env 权限过宽，已拒绝加载'
        : '.env 有读不懂的行，已拒绝加载';
    case 'missing':
      return '未配置';
  }
}

/** `--json` 里用的固定取值。 */
export function credentialStateOfJson(status: CredentialStatus): string {
  if (status.state === 'rejected') return 'dotenv-rejected';
  return status.state;
}
