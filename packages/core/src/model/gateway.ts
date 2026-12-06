import type { ModelRequest } from './request.js';
import type { StreamEvent } from './stream.js';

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
  readonly signal?: AbortSignal;
}

/** 核心库的统一入口：按任务解析别名与回退链，对调用方表现为一条流。 */
export interface ModelGateway {
  resolve(alias: string): ResolvedAlias;
  stream(request: ModelRequest, options: GatewayStreamOptions): AsyncIterable<StreamEvent>;
}
