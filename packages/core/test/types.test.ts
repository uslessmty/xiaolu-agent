import { expectTypeOf, test } from 'vitest';

import type {
  ErrorKind,
  FinishReason,
  MediaSource,
  MediaStore,
  Message,
  ModelCapabilities,
  ModelProfile,
  Part,
  StreamEvent,
  VideoInputLimits,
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

test('媒体部件的四种类型与三种来源', () => {
  type MediaPart = Extract<Part, { type: 'image' | 'video' | 'audio' | 'file' }>;

  expectTypeOf<MediaPart['type']>().toEqualTypeOf<'image' | 'video' | 'audio' | 'file'>();
  expectTypeOf<MediaPart['mime']>().toEqualTypeOf<string>();
  expectTypeOf<MediaPart['source']>().toEqualTypeOf<MediaSource>();
  expectTypeOf<MediaSource>().toEqualTypeOf<
    { readonly url: string } | { readonly data: string } | { readonly ref: string }
  >();
});

test('媒体库接口：存入字节得到句柄，按句柄取回字节', () => {
  expectTypeOf<Parameters<MediaStore['put']>[0]>().toEqualTypeOf<Uint8Array>();
  expectTypeOf<Awaited<ReturnType<MediaStore['put']>>>().toEqualTypeOf<{
    readonly ref: string;
  }>();
  expectTypeOf<Parameters<MediaStore['get']>[0]>().toEqualTypeOf<string>();
  expectTypeOf<Awaited<ReturnType<MediaStore['get']>>>().toEqualTypeOf<Uint8Array>();
});

test('ModelProfile 是能力位加 id', () => {
  expectTypeOf<ModelProfile>().toExtend<ModelCapabilities & { readonly id: string }>();
  expectTypeOf<ModelCapabilities & { readonly id: string }>().toExtend<ModelProfile>();
  expectTypeOf<ModelCapabilities['reasoning']>().toEqualTypeOf<
    'none' | 'onoff' | 'effort' | 'budget'
  >();
  expectTypeOf<ModelCapabilities['supportsImageInput']>().toEqualTypeOf<boolean>();
  expectTypeOf<ModelCapabilities['supportsVideoInput']>().toEqualTypeOf<boolean>();
  expectTypeOf<ModelCapabilities['supportsAudioInput']>().toEqualTypeOf<boolean>();
  expectTypeOf<ModelCapabilities['videoInputLimits']>().toEqualTypeOf<
    VideoInputLimits | undefined
  >();
  expectTypeOf<VideoInputLimits['maxInlineBytes']>().toEqualTypeOf<number | undefined>();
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
