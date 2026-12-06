import type { ModelProfile } from '../model/capabilities.js';
import type { PermissionRule } from '../permissions/rule.js';

export type ConfigSource = 'builtin' | 'user' | 'project' | 'cli';

export type ProviderKind = 'openai' | 'anthropic' | 'gemini' | 'openai-compatible';

export interface ProviderConfig {
  readonly kind: ProviderKind;
  readonly baseUrl?: string;
  readonly apiKeyEnv?: string;
  readonly models?: readonly ModelProfile[];
}

export interface ModelAlias {
  readonly use: string;
  readonly fallbacks?: readonly string[];
}

/** 配置的形状：对象字段深合并、数组整体替换；permissions.rules 不参与合并，按层交给权限引擎。 */
export type HarnessConfig = {
  readonly providers?: { readonly [name: string]: ProviderConfig };
  readonly models?: { readonly [alias: string]: ModelAlias };
  readonly tasks?: { readonly [task: string]: string };
  readonly permissions?: { readonly rules?: readonly PermissionRule[] };
};
