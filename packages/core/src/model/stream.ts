import type { WithProviderMeta } from './message.js';
import type { ModelRequest } from './request.js';
import type { Usage } from './usage.js';

export type FinishReason = 'stop' | 'tool-calls' | 'length' | 'content-filter' | 'unknown';

/**
 * 适配器吐出的归一化增量。id 标识增量属于哪个部件：同一个 id 的增量属于同一个部件，取值由各线路的适配器约定
 * （chat.completions 线路为 'text'、'reasoning'、'tc:<index>'），core 按 id 组装。
 */
export type StreamEvent =
  | { readonly type: 'text-delta'; readonly id: string; readonly text: string }
  | { readonly type: 'reasoning-delta'; readonly id: string; readonly text: string }
  | {
      readonly type: 'tool-call-start';
      readonly id: string;
      readonly toolCallId: string;
      readonly name: string;
    }
  | { readonly type: 'tool-call-delta'; readonly id: string; readonly inputDelta: string }
  | ({
      readonly type: 'part-end';
      readonly id: string;
      readonly signature?: string;
    } & WithProviderMeta)
  | { readonly type: 'usage'; readonly usage: Usage }
  | ({ readonly type: 'finish'; readonly reason: FinishReason } & WithProviderMeta);

export interface StreamOptions {
  readonly model: string;
  readonly signal?: AbortSignal;
}

/**
 * 某条线路的实现。只做单次请求，只吐增量，不组装消息。
 * 流中途失败以 HarnessError 子类抛出；调用方通过 signal 取消时抛 CancelledError。
 */
export interface ModelProvider {
  readonly id: string;
  stream(request: ModelRequest, options: StreamOptions): AsyncIterable<StreamEvent>;
}
