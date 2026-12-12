import type { HarnessError, HarnessErrorOptions } from '@xiaolu-agent/core';
import {
  AuthError,
  ContextOverflowError,
  InvalidRequestError,
  OverloadedError,
  ProviderError,
  RateLimitError,
  TimeoutError,
} from '@xiaolu-agent/core';

/** 错误体最多读这么多字符，超出截断：一个巨大的 HTML 错误页不该撑爆内存。 */
export const MAX_ERROR_BODY_LENGTH = 64 * 1024;

/** 状态是 400 且报文出现这些字样时，按上下文超限处理。 */
const CONTEXT_OVERFLOW_PATTERN =
  /context (length|window)|maximum context|too (long|many tokens)|exceeds max length|上下文/i;
/** 报文里没有可识别字样、要靠错误码认出来的上下文超限。 */
const CONTEXT_OVERFLOW_CODES: ReadonlySet<string> = new Set(['1261']);

type HarnessErrorConstructor = new (message: string, options?: HarnessErrorOptions) => HarnessError;

/** 流内 error 帧的 code / type 名称（不区分大小写）→ 规范化错误；不在表里的名称走 error.status，再不行归 provider。 */
const STREAM_ERROR_CONSTRUCTORS: ReadonlyMap<string, HarnessErrorConstructor> = new Map<
  string,
  HarnessErrorConstructor
>([
  ['rate_limit_exceeded', RateLimitError],
  ['rate_limit_error', RateLimitError],
  ['rate_limit', RateLimitError],
  ['tokens', RateLimitError],
  ['insufficient_quota', AuthError],
  ['invalid_api_key', AuthError],
  ['authentication_error', AuthError],
  ['permission_error', AuthError],
  ['overloaded_error', OverloadedError],
  ['context_length_exceeded', ContextOverflowError],
  ['context_overflow', ContextOverflowError],
  ['invalid_request_error', InvalidRequestError],
  ['bad_request', InvalidRequestError],
  ['validation_error', InvalidRequestError],
]);

/** HTTP 状态 → 规范化错误。错误体是 JSON 就原样留在 raw 里，不是 JSON（如 HTML 页）就截断后留字符串；解析不看 content-type。 */
export function mapHttpError(
  status: number,
  bodyText: string,
  headers: Headers = new Headers(),
): HarnessError {
  const boundedText =
    bodyText.length > MAX_ERROR_BODY_LENGTH ? bodyText.slice(0, MAX_ERROR_BODY_LENGTH) : bodyText;
  const raw: unknown = parseJsonOrKeepText(boundedText);
  const vendorError = vendorErrorOf(raw);
  const message = vendorMessageOf(vendorError) ?? `厂商返回 HTTP ${String(status)}`;
  const options: HarnessErrorOptions = { status, raw };

  if (status === 401 || status === 403) return new AuthError(message, options);
  if (status === 408 || status === 504) return new TimeoutError(message, options);
  if (status === 429) {
    const retryAfter = retryAfterMs(headers, Date.now());
    return retryAfter === undefined
      ? new RateLimitError(message, options)
      : new RateLimitError(message, { ...options, retryAfter });
  }
  if (status === 502 || status === 503 || status === 529)
    return new OverloadedError(message, options);
  if (status === 413 || (status === 400 && mentionsContextOverflow(boundedText, vendorError))) {
    return new ContextOverflowError(message, options);
  }
  if (status >= 400 && status < 500) return new InvalidRequestError(message, options);
  return new ProviderError(message, options);
}

/** 流内 error 帧的 error 对象（也接受包着它的整帧）→ 规范化错误。 */
export function mapStreamError(errorObject: unknown): HarnessError {
  const vendorError =
    vendorErrorOf(errorObject) ?? (isRecord(errorObject) ? errorObject : undefined);
  const message = vendorMessageOf(vendorError) ?? '厂商在流中返回了错误';
  const options: HarnessErrorOptions = { raw: errorObject };

  for (const name of [vendorError?.code, vendorError?.type]) {
    if (typeof name !== 'string') continue;
    const ErrorConstructor = STREAM_ERROR_CONSTRUCTORS.get(name.toLowerCase());
    if (ErrorConstructor !== undefined) return new ErrorConstructor(message, options);
  }
  const status = vendorError?.status;
  if (typeof status === 'number') {
    return mapHttpError(
      status,
      typeof errorObject === 'string' ? errorObject : JSON.stringify(errorObject),
    );
  }
  return new ProviderError(message, options);
}

/** retry-after 头 → 应等待的毫秒数：整数秒或 HTTP 日期；缺失或看不懂返回 undefined。 */
export function retryAfterMs(headers: Headers, now: number): number | undefined {
  const value = headers.get('retry-after');
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const retryAt = Date.parse(trimmed);
  if (Number.isNaN(retryAt)) return undefined;
  return Math.max(0, retryAt - now);
}

function parseJsonOrKeepText(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return text;
  }
}

function vendorErrorOf(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) && isRecord(value.error) ? value.error : undefined;
}

function vendorMessageOf(vendorError: Record<string, unknown> | undefined): string | undefined {
  const message = vendorError?.message;
  return typeof message === 'string' && message.trim().length > 0 ? message : undefined;
}

function mentionsContextOverflow(
  bodyText: string,
  vendorError: Record<string, unknown> | undefined,
): boolean {
  if (CONTEXT_OVERFLOW_PATTERN.test(bodyText)) return true;
  const code = vendorError?.code;
  return (
    (typeof code === 'string' || typeof code === 'number') &&
    CONTEXT_OVERFLOW_CODES.has(String(code))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
