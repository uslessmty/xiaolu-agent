import type { HarnessError } from '@xiaolu-agent/core';
import { CancelledError, isHarnessError, NetworkError, TimeoutError } from '@xiaolu-agent/core';

import { mapHttpError, MAX_ERROR_BODY_LENGTH } from './errors.js';

/**
 * 两段超时。firstByteMs 从发请求计到第一块正文，覆盖连接、响应头与等待首块的全过程；
 * idleMs 是首块之后两块正文之间允许的最长空闲。
 */
export interface StreamTimeouts {
  readonly firstByteMs: number;
  readonly idleMs: number;
}

export const DEFAULT_STREAM_TIMEOUTS: StreamTimeouts = { firstByteMs: 90_000, idleMs: 60_000 };

export interface PostStreamOptions {
  /** 只给其中一项时，另一项仍是默认值。 */
  readonly timeouts?: Partial<StreamTimeouts>;
  /** 发请求用的 fetch；缺省用全局 fetch。 */
  readonly fetch?: typeof globalThis.fetch;
}

type TimeoutKind = 'first-byte' | 'idle';

/** 从响应正文读到的下一块：要么已经读完，要么是一块字节。 */
type ChunkRead = { readonly done: true } | { readonly done: false; readonly value: Uint8Array };

/**
 * 发一次流式请求。返回的响应带原始状态码与响应头，正文被包了一层：两段超时任一触发就中止连接。
 * 非 2xx 在这里读错误体并抛规范化错误。失败一律以 HarnessError 抛出：调用方取消 → CancelledError，
 * 两段超时 → TimeoutError，连接层出错（含流中途断开）→ NetworkError。
 */
export async function postStream(
  url: string,
  init: RequestInit,
  options: PostStreamOptions = {},
): Promise<Response> {
  const timeouts: StreamTimeouts = {
    firstByteMs: options.timeouts?.firstByteMs ?? DEFAULT_STREAM_TIMEOUTS.firstByteMs,
    idleMs: options.timeouts?.idleMs ?? DEFAULT_STREAM_TIMEOUTS.idleMs,
  };
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const callerSignal = init.signal ?? undefined;
  const controller = new AbortController();
  const signal =
    callerSignal === undefined
      ? controller.signal
      : AbortSignal.any([callerSignal, controller.signal]);
  let timeoutKind: TimeoutKind | undefined;

  const firstByteTimer = setTimeout(() => {
    timeoutKind = 'first-byte';
    controller.abort();
  }, timeouts.firstByteMs);

  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal });
  } catch (error) {
    clearTimeout(firstByteTimer);
    throw toHarnessError(error, callerSignal, timeoutKind);
  }

  if (!response.ok) {
    try {
      throw mapHttpError(response.status, await readBodyPrefix(response), response.headers);
    } catch (error) {
      clearTimeout(firstByteTimer);
      throw toHarnessError(error, callerSignal, timeoutKind);
    }
  }

  const reader = bodyStreamOf(response).getReader();
  let firstByteSeen = false;
  let idleTimer: NodeJS.Timeout | undefined;
  const armIdleTimer = (): void => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      timeoutKind = 'idle';
      controller.abort();
    }, timeouts.idleMs);
  };
  const releaseTimers = (): void => {
    clearTimeout(firstByteTimer);
    clearTimeout(idleTimer);
  };

  const body = new ReadableStream<Uint8Array>({
    async pull(streamController) {
      try {
        const chunk = await readChunk(reader);
        if (chunk.done) {
          releaseTimers();
          streamController.close();
          return;
        }
        if (!firstByteSeen) {
          firstByteSeen = true;
          clearTimeout(firstByteTimer);
        }
        armIdleTimer();
        streamController.enqueue(chunk.value);
      } catch (error) {
        releaseTimers();
        streamController.error(toHarnessError(error, callerSignal, timeoutKind));
      }
    },
    cancel(reason) {
      releaseTimers();
      return reader.cancel(reason);
    },
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function toHarnessError(
  error: unknown,
  callerSignal: AbortSignal | undefined,
  timeoutKind: TimeoutKind | undefined,
): HarnessError {
  if (isHarnessError(error)) return error;
  if (isAbortError(error)) {
    if (callerSignal?.aborted === true)
      return new CancelledError('请求已被调用方取消', { cause: error });
    if (timeoutKind === 'first-byte') return new TimeoutError('等待首块正文超时', { cause: error });
    if (timeoutKind === 'idle') return new TimeoutError('流空闲超时', { cause: error });
    return new CancelledError('请求已被中止', { cause: error });
  }
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return new NetworkError(`网络错误：${detail}`, { cause: error });
}

/** fetch 被中止时抛的是 name 为 AbortError 的错误；调用方取消与超时中止形状相同，靠外部状态区分。 */
function isAbortError(error: unknown): boolean {
  return (error instanceof Error || error instanceof DOMException) && error.name === 'AbortError';
}

/** 响应正文；没有正文的响应给一个空流，调用方不必判空。 */
function bodyStreamOf(response: Response): ReadableStream<Uint8Array> {
  if (response.body === null) {
    return new ReadableStream<Uint8Array>({
      start: stream => {
        stream.close();
      },
    });
  }
  return response.body;
}

/** 读下一块并做运行时检查：读取器的类型声明给的是 any，不能直接信。 */
async function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<ChunkRead> {
  const result: unknown = await reader.read();
  if (typeof result !== 'object' || result === null) {
    throw new Error('读响应正文得到意外的结果');
  }
  if ('done' in result && result.done === true) return { done: true };
  if ('value' in result && result.value instanceof Uint8Array) {
    return { done: false, value: result.value };
  }
  throw new Error('读响应正文得到意外的结果');
}

/** 读响应体的前若干字符，超出的部分不再读。 */
async function readBodyPrefix(response: Response): Promise<string> {
  const reader = bodyStreamOf(response).getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (text.length < MAX_ERROR_BODY_LENGTH) {
    const chunk = await readChunk(reader);
    if (chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
  }
  await reader.cancel().catch(() => undefined);
  return text.length > MAX_ERROR_BODY_LENGTH ? text.slice(0, MAX_ERROR_BODY_LENGTH) : text;
}
