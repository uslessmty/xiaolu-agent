import type { ConfigIssue } from '@xiaolu-agent/core';

import { DotenvRejectedError } from './dotenv.js';
import type { CredentialSource, CredentialStore, StoredCredential } from './store.js';

/** 凭证的三种来源：进程里本来就有的环境变量，或者从钥匙串、`.env` 取出来后写进环境变量的。 */
export type CredentialOrigin = CredentialSource | 'env';

export interface CredentialResolution {
  /** 每个环境变量名最终从哪里来；查不到的名字不在这里。 */
  readonly sources: Readonly<Record<string, CredentialOrigin>>;
  /** 哪里都没有的名字。 */
  readonly missing: readonly string[];
  /** 取凭证时碰到的配置问题，比如 `.env` 权限过宽被拒绝加载；同一个文件只报一次。 */
  readonly issues: readonly ConfigIssue[];
}

export interface EnsureCredentialsContext {
  /** 会被写回：钥匙串或 `.env` 里取到的值写进去，之后适配器按环境变量名读。 */
  readonly env: Record<string, string | undefined>;
  readonly store: CredentialStore;
}

/**
 * 给一组环境变量名补齐凭证。优先级：进程里已有的值 > 钥匙串 > `.env`。
 * 已有的值（非空白）原样保留；从钥匙串或 `.env` 取到的写回 `env`；哪里都没有的进 `missing`。
 */
export async function ensureCredentials(
  envNames: Iterable<string>,
  context: EnsureCredentialsContext,
): Promise<CredentialResolution> {
  const sources: Record<string, CredentialOrigin> = {};
  const missing: string[] = [];
  const issues: ConfigIssue[] = [];

  for (const envName of new Set(envNames)) {
    const present = context.env[envName];
    if (present !== undefined && present.trim().length > 0) {
      sources[envName] = 'env';
      continue;
    }
    const stored = await storedCredentialOf(envName, context.store, issues);
    if (stored === undefined) {
      missing.push(envName);
      continue;
    }
    context.env[envName] = stored.value;
    sources[envName] = stored.source;
  }

  return { sources, missing, issues };
}

/** 向凭证存储要一条；`.env` 被拒绝加载这类问题记进 `issues`，按没找到处理。 */
async function storedCredentialOf(
  envName: string,
  store: CredentialStore,
  issues: ConfigIssue[],
): Promise<StoredCredential | undefined> {
  try {
    return await store.get(envName);
  } catch (error) {
    if (!(error instanceof DotenvRejectedError)) throw error;
    for (const issue of error.issues) {
      const alreadyReported = issues.some(
        seen => seen.path === issue.path && seen.message === issue.message,
      );
      if (!alreadyReported) issues.push(issue);
    }
    return undefined;
  }
}
