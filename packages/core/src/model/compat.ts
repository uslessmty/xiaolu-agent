import type { ProviderConfig } from '../config/types.js';
import type { ModelProfile } from './capabilities.js';

/** 兼容线路上"怎么发思考控制"的具名策略；出现新形状时在这里加值，并补上适配器里对应的分支。 */
export type ReasoningRequestStrategy =
  'none' | 'openai-effort' | 'zhipu-thinking' | 'qwen-enable-thinking';

/** 鉴权头的样式。 */
export type AuthStyle = 'bearer' | 'x-api-key' | 'api-key' | 'none';

/** 兼容线路的 quirk：厂商级给默认值，模型级浅合并覆盖。 */
export interface CompatOptions {
  readonly auth?: AuthStyle;
  readonly reasoningRequest?: ReasoningRequestStrategy;
  /** delta 里承载思考内容的字段名；缺省表示这条线路没有思考内容。 */
  readonly reasoningField?: string;
  /** by-reasoning：推理模型才换成 max_completion_tokens。 */
  readonly maxTokensField?: 'max_tokens' | 'max_completion_tokens' | 'by-reasoning';
  readonly sendStreamOptions?: boolean;
  readonly dropTemperatureForReasoning?: boolean;
}

type AllCompatKeysRequired = { readonly [K in keyof CompatOptions]-?: CompatOptions[K] };

/** 合并后的 compat：除 reasoningField 外每个键都有值；reasoningField 缺省就表示这条线路没有思考内容。 */
export type MergedCompat = Omit<AllCompatKeysRequired, 'reasoningField'> &
  Pick<CompatOptions, 'reasoningField'>;

type MutableCompatOptions = { -readonly [K in keyof CompatOptions]: CompatOptions[K] };

const COMPAT_KEYS = [
  'auth',
  'reasoningRequest',
  'reasoningField',
  'maxTokensField',
  'sendStreamOptions',
  'dropTemperatureForReasoning',
] as const satisfies readonly (keyof CompatOptions)[];

export const DEFAULT_COMPAT: MergedCompat = {
  auth: 'bearer',
  reasoningRequest: 'none',
  maxTokensField: 'max_tokens',
  sendStreamOptions: true,
  dropTemperatureForReasoning: false,
};

/** openai 线路固定使用，配置不可覆盖。 */
export const OPENAI_COMPAT: MergedCompat = {
  auth: 'bearer',
  reasoningRequest: 'openai-effort',
  maxTokensField: 'by-reasoning',
  sendStreamOptions: true,
  dropTemperatureForReasoning: true,
};

/** 浅合并：DEFAULT_COMPAT ← 厂商级 compat ← 模型级 compat；值为 undefined 的键视为未设置。 */
export function mergeCompat(profile: ModelProfile, provider?: ProviderConfig): MergedCompat {
  return {
    ...DEFAULT_COMPAT,
    ...definedOnly(provider?.compat),
    ...definedOnly(profile.compat),
  };
}

/** 只保留有值的键，免得显式的 undefined 在展开时盖掉默认值。 */
function definedOnly(options: CompatOptions | undefined): CompatOptions {
  const defined: MutableCompatOptions = {};
  for (const key of COMPAT_KEYS) setDefined(defined, key, options?.[key]);
  return defined;
}

function setDefined<K extends keyof CompatOptions>(
  target: MutableCompatOptions,
  key: K,
  value: CompatOptions[K] | undefined,
): void {
  if (value !== undefined) target[key] = value;
}
