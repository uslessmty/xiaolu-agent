/** 假模型服务器收到的请求，按到达顺序记录。 */
export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  /** 能解析为 JSON 时是解析结果，否则是原始字符串。 */
  readonly body: unknown;
  readonly receivedAt: number;
}

export interface FakeModelServer {
  /** 形如 `http://127.0.0.1:<port>/v1`，请求路径拼在其后。 */
  readonly url: string;
  readonly requests: readonly RecordedRequest[];
  close(): Promise<void>;
}

/** 流式响应中的一帧：标准的 chat.completion chunk，或原样发出的厂商怪形状。 */
export type FakeChunk =
  | { readonly delta: object; readonly delayMs?: number }
  | { readonly finish: string }
  | { readonly usage: object }
  // 原样作为一帧 data 发出、不包 choices：用于流中 error 帧、缺 index 的 tool_call 片段等。
  | { readonly raw: object }
  | 'done';

/** 服务器给出的一种响应；delayMs 在发出响应头之前等待。 */
export type FakeResponse =
  | { readonly kind: 'stream'; readonly chunks: readonly FakeChunk[]; readonly delayMs?: number }
  | {
      readonly kind: 'json';
      readonly status: number;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body: unknown;
      readonly delayMs?: number;
    };

/** 服务器按顺序逐个出队的响应；用尽后再来的请求得到 500。 */
export type FakeScript = readonly FakeResponse[];
