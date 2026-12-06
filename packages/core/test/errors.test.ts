import { describe, expect, it } from 'vitest';

import type { HarnessError } from '../src/index.js';
import {
  AuthError,
  CancelledError,
  ContextOverflowError,
  ERROR_KINDS,
  InvalidRequestError,
  isAvailabilityError,
  isHarnessError,
  MAX_RAW_LENGTH_FOR_RECORD,
  NetworkError,
  OverloadedError,
  ProviderError,
  RateLimitError,
  serializeError,
  TimeoutError,
} from '../src/index.js';

const everyNormalizedError: readonly HarnessError[] = [
  new AuthError('auth'),
  new RateLimitError('rate limit'),
  new OverloadedError('overloaded'),
  new NetworkError('network'),
  new TimeoutError('timeout'),
  new ContextOverflowError('context overflow'),
  new InvalidRequestError('invalid request'),
  new CancelledError('cancelled'),
  new ProviderError('provider'),
];

describe('规范化错误', () => {
  it('九个子类的 kind 互不相同，且与 ERROR_KINDS 一一对应', () => {
    const kinds = everyNormalizedError.map(error => error.kind);

    expect(new Set(kinds).size).toBe(ERROR_KINDS.length);
    for (const kind of ERROR_KINDS) expect(kinds).toContain(kind);
  });

  it('isAvailabilityError 只对限流、过载、网络、超时为真', () => {
    const availabilityKinds = everyNormalizedError
      .filter(isAvailabilityError)
      .map(error => error.kind);

    expect(availabilityKinds).toEqual(['rate-limit', 'overloaded', 'network', 'timeout']);
    expect(isAvailabilityError(new Error('plain'))).toBe(false);
    expect(isAvailabilityError({ kind: 'rate-limit' })).toBe(false);
  });

  it('isHarnessError 认另一个模块副本创建的错误，不认只带 kind 的普通对象', () => {
    const foreignError = Object.assign(new Error('foreign'), { kind: 'rate-limit' });

    expect(isHarnessError(foreignError)).toBe(true);
    expect(isHarnessError(new Error('no kind'))).toBe(false);
    expect(isHarnessError({ kind: 'rate-limit', message: 'not an Error' })).toBe(false);
  });

  it('未设置的可选字段不会以 undefined 出现为自有属性', () => {
    const error = new AuthError('auth');

    expect(Object.hasOwn(error, 'status')).toBe(false);
    expect(Object.hasOwn(error, 'raw')).toBe(false);
    expect('status' in serializeError(error)).toBe(false);
  });

  it('serializeError 不落 cause，raw 截断到上限', () => {
    const rawTooLong = 'x'.repeat(MAX_RAW_LENGTH_FOR_RECORD + 500);
    const error = new InvalidRequestError('bad request', {
      cause: new Error('root cause'),
      status: 400,
      raw: rawTooLong,
    });

    expect(serializeError(error)).toEqual({
      kind: 'invalid-request',
      message: 'bad request',
      status: 400,
      raw: 'x'.repeat(MAX_RAW_LENGTH_FOR_RECORD),
    });
  });

  it('RateLimitError 的 retryAfter 进入记录', () => {
    const error = new RateLimitError('slow down', { status: 429, retryAfter: 1500 });

    expect(error.retryAfter).toBe(1500);
    expect(serializeError(error)).toEqual({
      kind: 'rate-limit',
      message: 'slow down',
      status: 429,
      retryAfter: 1500,
    });
  });

  it('对象 raw 先序列化再截断；无法序列化的 raw 记为 <unserializable>', () => {
    const bulkyRaw = { text: 'y'.repeat(MAX_RAW_LENGTH_FOR_RECORD + 200) };
    const circularRaw: Record<string, unknown> = {};
    circularRaw.self = circularRaw;

    const bulkyRecord = serializeError(new ProviderError('bulky', { raw: bulkyRaw }));
    const circularRecord = serializeError(new ProviderError('circular', { raw: circularRaw }));

    expect(bulkyRecord.raw).toBe(JSON.stringify(bulkyRaw).slice(0, MAX_RAW_LENGTH_FOR_RECORD));
    expect(circularRecord.raw).toBe('<unserializable>');
  });

  it('非 HarnessError 记为 unknown', () => {
    expect(serializeError(new Error('boom'))).toEqual({ kind: 'unknown', message: 'boom' });
    expect(serializeError('not an error')).toEqual({ kind: 'unknown', message: 'not an error' });
  });
});
