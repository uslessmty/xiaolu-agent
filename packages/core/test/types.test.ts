import { expectTypeOf, test } from 'vitest';

import type {
  ErrorKind,
  FinishReason,
  Message,
  ModelCapabilities,
  ModelProfile,
  Part,
  StreamEvent,
  WithProviderMeta,
} from '../src/index.js';

test('StreamEvent 按 type 收窄到对应成员', () => {
  const event = {} as StreamEvent;

  if (event.type === 'finish') expectTypeOf(event.reason).toEqualTypeOf<FinishReason>();
  if (event.type === 'tool-call-start') expectTypeOf(event.name).toEqualTypeOf<string>();
  if (event.type === 'usage') expectTypeOf(event.usage.inputTokens).toEqualTypeOf<number>();
  if (event.type === 'text-delta') expectTypeOf(event.text).toEqualTypeOf<string>();
});

test('Message 与 Part 的形状', () => {
  expectTypeOf<Message['parts']>().toEqualTypeOf<readonly Part[]>();
  expectTypeOf<Message['role']>().toEqualTypeOf<'system' | 'user' | 'assistant' | 'tool'>();
  expectTypeOf<Extract<Part, { type: 'tool-call' }>>().toEqualTypeOf<
    {
      readonly type: 'tool-call';
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
    } & WithProviderMeta
  >();
  expectTypeOf<Extract<Part, { type: 'text' }>['cache']>().toEqualTypeOf<boolean | undefined>();
});

test('ModelProfile 是能力位加 id', () => {
  expectTypeOf<ModelProfile>().toExtend<ModelCapabilities & { readonly id: string }>();
  expectTypeOf<ModelCapabilities & { readonly id: string }>().toExtend<ModelProfile>();
  expectTypeOf<ModelCapabilities['reasoning']>().toEqualTypeOf<
    'none' | 'onoff' | 'effort' | 'budget'
  >();
});

test('ErrorKind 覆盖九个类别', () => {
  expectTypeOf<ErrorKind>().toEqualTypeOf<
    | 'auth'
    | 'rate-limit'
    | 'overloaded'
    | 'network'
    | 'timeout'
    | 'context-overflow'
    | 'invalid-request'
    | 'cancelled'
    | 'provider'
  >();
});
