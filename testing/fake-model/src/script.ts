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

/** 流式响应中的一个 OpenAI chat.completions chunk。 */
export type FakeChunk =
  | { readonly delta: object; readonly delayMs?: number }
  | { readonly finish: string }
  | { readonly usage: object }
  | 'done';

export type FakeResponse =
  | { readonly kind: 'stream'; readonly chunks: readonly FakeChunk[] }
  | {
      readonly kind: 'json';
      readonly status: number;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body: unknown;
    };

/** 服务器按顺序逐个出队的响应；用尽后再来的请求得到 500。 */
export type FakeScript = readonly FakeResponse[];
