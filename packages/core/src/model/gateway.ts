import { ConfigError, isConfigError } from '../config/errors.js';
import type { MergedConfig } from '../config/merge.js';
import type { AvailabilityError, ErrorRecord, HarnessError } from '../errors/index.js';
import {
  CancelledError,
  InvalidRequestError,
  isAvailabilityError,
  isHarnessError,
  ProviderError,
  serializeError,
} from '../errors/index.js';
import type { Part } from './message.js';
import type { ModelRequest } from './request.js';
import type { ResolvedModelWithProfile } from './resolve.js';
import { createModelCatalog } from './resolve.js';
import type { ModelProvider, StreamEvent, StreamOptions } from './stream.js';

export interface ResolvedModel {
  readonly provider: string;
  readonly model: string;
}

export interface ResolvedAlias {
  readonly primary: ResolvedModel;
  readonly fallbacks: readonly ResolvedModel[];
}

export interface GatewayStreamOptions {
  readonly task: string;
  /** 别名或模型引用；给了就覆盖任务绑定。 */
  readonly model?: string;
  readonly signal?: AbortSignal;
  /** 不进回退链的模型（如缺凭证的回退模型）；主模型在其中属于配置错误。 */
  readonly skip?: readonly ResolvedModel[];
  readonly observe?: (event: GatewayEvent) => void;
}

/** 网关经 observe 吐出的诊断事件，与模型流的 StreamEvent 是两回事。 */
export type GatewayEvent =
  | {
      readonly type: 'attempt';
      readonly provider: string;
      readonly model: string;
      readonly attempt: number;
      readonly maxAttempts: number;
    }
  | {
      readonly type: 'retry';
      readonly provider: string;
      readonly model: string;
      readonly attempt: number;
      readonly delayMs: number;
      readonly error: ErrorRecord;
    }
  | {
      readonly type: 'fallback';
      readonly from: ResolvedModel;
      readonly to: ResolvedModel;
      readonly error: ErrorRecord;
    };

export interface GatewayTiming {
  /** 同模型内的最多重试次数，不含首次尝试。 */
  readonly maxRetries: number;
  /** 退避基准：第 n 次重试前等 min(maxDelayMs, baseDelayMs × 2^(n−1))。 */
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  /** 抖动比例：实际等待落在 [等待 × (1 − 比例), 等待 × (1 + 比例)] 内。 */
  readonly jitterRatio: number;
  /** Retry-After 超过它就不等，本模型的剩余尝试作废、直接换下一个模型。 */
  readonly maxRetryAfterMs: number;
}

export const DEFAULT_GATEWAY_TIMING: GatewayTiming = {
  maxRetries: 3,
  baseDelayMs: 1000,
  maxDelayMs: 8000,
  jitterRatio: 0.5,
  maxRetryAfterMs: 30000,
};

/** 照等 Retry-After 时额外加的抖动上限，避免各家客户端在同一时刻一起重试。 */
const RETRY_AFTER_JITTER_MS = 250;

/** 请求里可能出现的四种输入模态，以及判断它们的能力位与中文名称。 */
const MODALITIES = {
  image: { capability: 'supportsImageInput', label: '图片' },
  video: { capability: 'supportsVideoInput', label: '视频' },
  audio: { capability: 'supportsAudioInput', label: '音频' },
  file: { capability: 'supportsFileInput', label: '文件' },
} as const;

type Modality = keyof typeof MODALITIES;

export interface GatewayOptions {
  /** 别名与任务取自 merged.config。 */
  readonly merged: MergedConfig;
  /** 每条可用线路一个；引用不在表里的厂商属于配置错误。 */
  readonly providers: ReadonlyMap<string, ModelProvider>;
  readonly timing?: Partial<GatewayTiming>;
  /** 等待函数，测试可注入。 */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** 核心库的统一入口：按任务解析别名与回退链，对调用方表现为一条流。 */
export interface ModelGateway {
  resolve(alias: string): ResolvedAlias;
  stream(request: ModelRequest, options: GatewayStreamOptions): AsyncIterable<StreamEvent>;
}

/** 一个模型被放弃的原因：可重试的可用性错误，且还没有任何内容产出。 */
interface Abandonment {
  readonly error: HarnessError;
}

/**
 * 解析别名与回退链，并在一个模型失败时按策略重试或换下一个模型。
 * 只有可用性错误（限流、过载、网络、超时）才重试与回退，且必须发生在首个内容增量之前；
 * 配置错误与调用方取消原样抛出。
 */
export function createGateway(options: GatewayOptions): ModelGateway {
  const catalog = createModelCatalog(options.merged.config);
  const timing: GatewayTiming = { ...DEFAULT_GATEWAY_TIMING, ...options.timing };
  const maxAttempts = timing.maxRetries + 1;
  const sleep = options.sleep ?? sleepUnlessAborted;

  function referenceFor(streamOptions: GatewayStreamOptions): string {
    if (streamOptions.model !== undefined) return streamOptions.model;
    const binding = options.merged.config.tasks?.[streamOptions.task];
    if (binding === undefined) {
      throw new ConfigError([
        {
          path: `tasks.${streamOptions.task}`,
          message: '任务没有绑定模型；用 --model 指定，或先设置默认模型',
        },
      ]);
    }
    return binding;
  }

  /** 解析链、确认每条线路可用；主模型必须可用，回退模型按模态与 skip 剔除。 */
  function usableChainOf(
    reference: string,
    request: ModelRequest,
    skip: readonly ResolvedModel[] | undefined,
  ): readonly ResolvedModelWithProfile[] {
    const chain = catalog.aliasChain(reference);
    const models = [chain.primary, ...chain.fallbacks];
    ensureLinesAvailable(models, reference, options.providers);

    const primary = chain.primary;
    if (isSkipped(primary, skip)) {
      throw new ConfigError([
        { path: reference, message: `主模型 ${primary.provider}/${primary.model} 被列为不使用` },
      ]);
    }
    const required = requiredModalitiesOf(request);
    for (const modality of required) {
      if (!primary.profile[MODALITIES[modality].capability]) {
        throw new InvalidRequestError(`${primary.model} 不支持${MODALITIES[modality].label}输入`);
      }
    }
    return [
      primary,
      ...chain.fallbacks.filter(
        model =>
          !isSkipped(model, skip) &&
          [...required].every(modality => model.profile[MODALITIES[modality].capability]),
      ),
    ];
  }

  return {
    resolve(reference) {
      const chain = catalog.aliasChain(reference);
      ensureLinesAvailable([chain.primary, ...chain.fallbacks], reference, options.providers);
      return {
        primary: toResolvedModel(chain.primary),
        fallbacks: chain.fallbacks.map(toResolvedModel),
      };
    },

    async *stream(request, streamOptions) {
      const chain = usableChainOf(referenceFor(streamOptions), request, streamOptions.skip);
      const observe = (event: GatewayEvent): void => streamOptions.observe?.(event);
      const signal = streamOptions.signal;
      let lastAbandonment: Abandonment | undefined;

      for (const [index, target] of chain.entries()) {
        const previous = chain[index - 1];
        if (previous !== undefined && lastAbandonment !== undefined) {
          observe({
            type: 'fallback',
            from: toResolvedModel(previous),
            to: toResolvedModel(target),
            error: serializeError(lastAbandonment.error),
          });
        }
        const provider = options.providers.get(target.provider);
        if (provider === undefined) throw new Error('解析链时已确认线路可用');
        const abandonment = yield* attemptOn(provider, target, request, signal, observe);
        if (abandonment === undefined) return;
        lastAbandonment = abandonment;
      }

      throw lastAbandonment?.error ?? new Error('回退链为空');
    },
  };

  /** 在一个模型上依次尝试；流正常结束返回 undefined，该模型被放弃时返回放弃原因。 */
  async function* attemptOn(
    provider: ModelProvider,
    target: ResolvedModelWithProfile,
    request: ModelRequest,
    signal: AbortSignal | undefined,
    observe: (event: GatewayEvent) => void,
  ): AsyncGenerator<StreamEvent, Abandonment | undefined> {
    for (let attempt = 1; ; attempt += 1) {
      observe({
        type: 'attempt',
        provider: target.provider,
        model: target.model,
        attempt,
        maxAttempts,
      });
      let sawContent = false;
      try {
        const streamOptions: StreamOptions =
          signal === undefined ? { model: target.model } : { model: target.model, signal };
        for await (const event of provider.stream(request, streamOptions)) {
          if (isContentEvent(event)) sawContent = true;
          yield event;
        }
        return undefined;
      } catch (error) {
        const failure = normalizeFailure(error, signal);
        // 配置错误、取消、非可用性错误，或已经有内容产出：都不再重试，直接交给调用方。
        const availabilityFailure = isAvailabilityError(failure) ? failure : undefined;
        if (availabilityFailure === undefined || sawContent) throw failure;

        const retryAfter =
          availabilityFailure.kind === 'rate-limit' ? availabilityFailure.retryAfter : undefined;
        if (attempt >= maxAttempts || (retryAfter ?? 0) > timing.maxRetryAfterMs) {
          return { error: availabilityFailure };
        }
        const delayMs = delayBeforeRetry(availabilityFailure, attempt, timing);
        observe({
          type: 'retry',
          provider: target.provider,
          model: target.model,
          attempt,
          delayMs,
          error: serializeError(availabilityFailure),
        });
        await waitForRetry(delayMs, signal, sleep);
      }
    }
  }
}

/** 回退链上的每一家都必须有可用线路，否则属于配置错误。 */
function ensureLinesAvailable(
  models: readonly ResolvedModel[],
  reference: string,
  providers: ReadonlyMap<string, ModelProvider>,
): void {
  for (const model of models) {
    if (!providers.has(model.provider)) {
      throw new ConfigError([
        {
          path: reference,
          message: `厂商 ${model.provider} 没有可用的线路，无法使用 ${model.provider}/${model.model}`,
        },
      ]);
    }
  }
}

/** 等待后重试；等待被打断时以规范化错误抛出，不再继续。 */
async function waitForRetry(
  delayMs: number,
  signal: AbortSignal | undefined,
  wait: (ms: number, signal?: AbortSignal) => Promise<void>,
): Promise<void> {
  try {
    await wait(delayMs, signal);
  } catch (error) {
    throw isHarnessError(error) ? error : new CancelledError('等待重试时被中止', { cause: error });
  }
}

function isContentEvent(event: StreamEvent): boolean {
  return (
    event.type === 'text-delta' ||
    event.type === 'reasoning-delta' ||
    event.type === 'tool-call-start' ||
    event.type === 'tool-call-delta'
  );
}

/** 把 provider 抛出的任何东西归成规范化错误；配置错误原样保留。 */
function normalizeFailure(error: unknown, signal: AbortSignal | undefined): HarnessError {
  if (isConfigError(error)) throw error;
  if (isHarnessError(error)) {
    if (error.kind === 'cancelled') return error;
    if (signal?.aborted === true) {
      return new CancelledError('请求已被调用方取消', { cause: error });
    }
    return error;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new ProviderError(`厂商线路抛出了未归类的错误：${detail}`, { cause: error });
}

/** 第 attempt 次尝试失败后、下一次重试前的等待时长。 */
function delayBeforeRetry(
  error: AvailabilityError,
  attempt: number,
  timing: GatewayTiming,
): number {
  if (error.kind === 'rate-limit' && error.retryAfter !== undefined) {
    return error.retryAfter + Math.random() * RETRY_AFTER_JITTER_MS;
  }
  const base = Math.min(timing.maxDelayMs, timing.baseDelayMs * 2 ** (attempt - 1));
  return base + (Math.random() * 2 - 1) * base * timing.jitterRatio;
}

/** 等待若干毫秒；调用方中止时以 CancelledError 结束。 */
function sleepUnlessAborted(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new CancelledError('等待重试时被调用方取消'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new CancelledError('等待重试时被调用方取消'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isSkipped(model: ResolvedModel, skip: readonly ResolvedModel[] | undefined): boolean {
  return (
    skip?.some(entry => entry.provider === model.provider && entry.model === model.model) === true
  );
}

function toResolvedModel(model: ResolvedModelWithProfile): ResolvedModel {
  return { provider: model.provider, model: model.model };
}

/** 请求里用到的输入模态（含 tool 结果里嵌套的媒体）。 */
function requiredModalitiesOf(request: ModelRequest): ReadonlySet<Modality> {
  const modalities = new Set<Modality>();
  const visit = (parts: readonly Part[]): void => {
    for (const part of parts) {
      if (
        part.type === 'image' ||
        part.type === 'video' ||
        part.type === 'audio' ||
        part.type === 'file'
      ) {
        modalities.add(part.type);
      } else if (part.type === 'tool-result') {
        visit(part.content);
      }
    }
  };
  for (const message of request.messages) visit(message.parts);
  return modalities;
}
