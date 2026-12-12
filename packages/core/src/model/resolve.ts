import { ConfigError } from '../config/errors.js';
import type { HarnessConfig, ProviderConfig } from '../config/types.js';
import type { ModelProfile } from './capabilities.js';
import type { ResolvedModel } from './gateway.js';

/** 模型引用的两种写法：`<模型 id>`，或 `<厂商 id>/<模型 id>`。 */
export interface ModelReference {
  /** 缺省表示裸写，要在所有有模型表的厂商里找。 */
  readonly provider?: string;
  readonly model: string;
}

/** 只按第一个 `/` 切，且前缀在 knownProviders 里才视为限定写法。 */
export function parseModelReference(
  value: string,
  knownProviders: Iterable<string>,
): ModelReference {
  const slashIndex = value.indexOf('/');
  if (slashIndex <= 0) return { model: value };
  const prefix = value.slice(0, slashIndex);
  if (!new Set(knownProviders).has(prefix)) return { model: value };
  return { provider: prefix, model: value.slice(slashIndex + 1) };
}

/** 开放厂商（无模型表）任意模型 id 的能力位：保守默认。 */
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

export interface CatalogProvider {
  readonly id: string;
  readonly config: ProviderConfig;
  /** 封闭厂商查表，查不到 undefined；开放厂商任何 id 都返回默认 profile。 */
  profileFor(modelId: string): ModelProfile | undefined;
}

export interface ResolvedModelWithProfile extends ResolvedModel {
  readonly profile: ModelProfile;
}

export interface ModelCatalog {
  readonly providers: ReadonlyMap<string, CatalogProvider>;
  /** 模型引用（两种写法）。0 家 / ≥2 家 / 限定写法查不到 → ConfigError（歧义与候选写进 message）。 */
  resolve(reference: string): ResolvedModelWithProfile;
  /** 先查 config.models 别名表（取 use 与 fallbacks），否则把 value 当模型引用。 */
  aliasChain(value: string): {
    readonly primary: ResolvedModelWithProfile;
    readonly fallbacks: readonly ResolvedModelWithProfile[];
  };
}

export function createModelCatalog(config: HarnessConfig): ModelCatalog {
  const providers = new Map<string, CatalogProvider>();
  const closedModels = new Map<string, ReadonlyMap<string, ModelProfile>>();
  for (const [id, providerConfig] of Object.entries(config.providers ?? {})) {
    const modelsById = new Map((providerConfig.models ?? []).map(model => [model.id, model]));
    if (modelsById.size > 0) closedModels.set(id, modelsById);
    providers.set(id, {
      id,
      config: providerConfig,
      profileFor: modelId => profileFor(modelsById, modelId),
    });
  }

  function resolveReference(reference: string, path: string): ResolvedModelWithProfile {
    const { provider, model } = parseModelReference(reference, providers.keys());

    if (provider !== undefined) {
      const catalogProvider = providers.get(provider);
      const profile = catalogProvider?.profileFor(model);
      if (catalogProvider === undefined || profile === undefined) {
        throw new ConfigError([
          { path, message: `厂商 ${provider} 下没有模型 ${model}（引用：${reference}）` },
        ]);
      }
      return { provider, model, profile };
    }

    const candidateIds: string[] = [];
    let candidateProfile: ModelProfile | undefined;
    for (const [id, models] of closedModels) {
      const profile = models.get(model);
      if (profile === undefined) continue;
      candidateIds.push(id);
      candidateProfile = profile;
    }
    const onlyProvider = candidateIds.length === 1 ? candidateIds[0] : undefined;
    if (onlyProvider !== undefined && candidateProfile !== undefined) {
      return { provider: onlyProvider, model, profile: candidateProfile };
    }
    if (candidateIds.length === 0) {
      throw new ConfigError([
        {
          path,
          message: `找不到模型 ${model}（引用：${reference}）；用 xiaolu-agent models list 查看可用模型`,
        },
      ]);
    }
    throw new ConfigError([
      {
        path,
        message: `模型 ${model} 同时属于多家厂商：${candidateIds.map(id => `${id}/${model}`).join('、')}；请写成 厂商/模型`,
      },
    ]);
  }

  return {
    providers,
    resolve: reference => resolveReference(reference, reference),
    aliasChain(value) {
      const aliasTable = config.models ?? {};
      const alias = Object.hasOwn(aliasTable, value) ? aliasTable[value] : undefined;
      if (alias === undefined) {
        return { primary: resolveReference(value, value), fallbacks: [] };
      }
      return {
        primary: resolveReference(alias.use, `models.${value}.use`),
        fallbacks:
          alias.fallbacks?.map((fallback, index) =>
            resolveReference(fallback, `models.${value}.fallbacks[${String(index)}]`),
          ) ?? [],
      };
    },
  };
}

/** 有模型表的厂商查表；没有模型表的厂商对任何 id 都返回默认能力位。 */
function profileFor(
  modelsById: ReadonlyMap<string, ModelProfile>,
  modelId: string,
): ModelProfile | undefined {
  if (modelsById.size === 0) return { ...OPEN_PROVIDER_DEFAULT_PROFILE, id: modelId };
  return modelsById.get(modelId);
}
