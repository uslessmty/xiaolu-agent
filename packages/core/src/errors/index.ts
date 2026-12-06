export const ERROR_KINDS = [
  'auth',
  'rate-limit',
  'overloaded',
  'network',
  'timeout',
  'context-overflow',
  'invalid-request',
  'cancelled',
  'provider',
] as const;

export type ErrorKind = (typeof ERROR_KINDS)[number];

const KNOWN_KINDS: ReadonlySet<string> = new Set(ERROR_KINDS);
const AVAILABILITY_KINDS: ReadonlySet<ErrorKind> = new Set<ErrorKind>([
  'rate-limit',
  'overloaded',
  'network',
  'timeout',
]);

export interface HarnessErrorOptions {
  readonly cause?: unknown;
  readonly status?: number;
  readonly raw?: unknown;
}

export interface ErrorRecord {
  readonly kind: ErrorKind | 'unknown';
  readonly message: string;
  readonly status?: number;
  readonly retryAfter?: number;
  readonly raw?: unknown;
}

/** 落盘时 raw 允许的最大长度（字符）。 */
export const MAX_RAW_LENGTH_FOR_RECORD = 2048;

/** JSON.stringify 对 undefined、函数、Symbol 实际返回 undefined，而其类型声明只写了 string；这里按实际行为标注。 */
const stringifyJson: (value: unknown) => string | undefined = JSON.stringify;

/**
 * 规范化错误的基类。分流与落盘都依据 kind 字符串，不依赖 instanceof；
 * raw 是厂商返回的原始错误体，只在内存里完整保留，落盘时截断。
 */
export abstract class HarnessError extends Error {
  abstract readonly kind: ErrorKind;
  declare readonly status?: number;
  declare readonly raw?: unknown;

  constructor(message: string, options?: HarnessErrorOptions) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    if (options?.status !== undefined) this.status = options.status;
    if (options?.raw !== undefined) this.raw = options.raw;
  }

  /** 子类独有的、允许落盘的字段；cause 永不落盘。 */
  protected additionalRecordFields(): Partial<ErrorRecord> {
    return {};
  }

  /** 可落盘的记录：不含 cause，raw 已截断。 */
  toRecord(): ErrorRecord {
    return {
      kind: this.kind,
      message: this.message,
      ...(this.status === undefined ? {} : { status: this.status }),
      ...this.additionalRecordFields(),
      ...(this.raw === undefined ? {} : { raw: truncateForRecord(this.raw) }),
    };
  }
}

export class AuthError extends HarnessError {
  override readonly kind = 'auth' as const;
}

export class OverloadedError extends HarnessError {
  override readonly kind = 'overloaded' as const;
}

export class NetworkError extends HarnessError {
  override readonly kind = 'network' as const;
}

export class TimeoutError extends HarnessError {
  override readonly kind = 'timeout' as const;
}

export class ContextOverflowError extends HarnessError {
  override readonly kind = 'context-overflow' as const;
}

export class InvalidRequestError extends HarnessError {
  override readonly kind = 'invalid-request' as const;
}

export class CancelledError extends HarnessError {
  override readonly kind = 'cancelled' as const;
}

/** 无法映射到其余类别的厂商错误。 */
export class ProviderError extends HarnessError {
  override readonly kind = 'provider' as const;
}

export class RateLimitError extends HarnessError {
  override readonly kind = 'rate-limit' as const;
  declare readonly retryAfter?: number;

  constructor(message: string, options?: HarnessErrorOptions & { readonly retryAfter?: number }) {
    super(message, options);
    if (options?.retryAfter !== undefined) this.retryAfter = options.retryAfter;
  }

  protected override additionalRecordFields(): Partial<ErrorRecord> {
    return this.retryAfter === undefined ? {} : { retryAfter: this.retryAfter };
  }
}

export type AvailabilityError = RateLimitError | OverloadedError | NetworkError | TimeoutError;

/** 按 kind 判别；来自另一个模块副本的 HarnessError 同样成立。 */
export function isHarnessError(error: unknown): error is HarnessError {
  return (
    error instanceof Error &&
    'kind' in error &&
    typeof error.kind === 'string' &&
    KNOWN_KINDS.has(error.kind)
  );
}

export function isAvailabilityError(error: unknown): error is AvailabilityError {
  return isHarnessError(error) && AVAILABILITY_KINDS.has(error.kind);
}

export function serializeError(error: unknown): ErrorRecord {
  if (isHarnessError(error)) return error.toRecord();
  return { kind: 'unknown', message: error instanceof Error ? error.message : String(error) };
}

function truncateForRecord(raw: unknown): unknown {
  if (typeof raw === 'string') {
    return raw.length <= MAX_RAW_LENGTH_FOR_RECORD ? raw : raw.slice(0, MAX_RAW_LENGTH_FOR_RECORD);
  }
  let serialized: string | undefined;
  try {
    serialized = stringifyJson(raw);
  } catch {
    return '<unserializable>';
  }
  if (serialized === undefined) return '<unserializable>';
  return serialized.length <= MAX_RAW_LENGTH_FOR_RECORD
    ? serialized
    : serialized.slice(0, MAX_RAW_LENGTH_FOR_RECORD);
}
