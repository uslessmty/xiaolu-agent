import type { MergedConfig } from '../config/merge.js';
import type { ErrorRecord } from '../errors/index.js';
import type { ModelRequest } from './request.js';
import type { ModelProvider, StreamEvent } from './stream.js';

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
