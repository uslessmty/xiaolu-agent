import { expect, expectTypeOf, test } from 'vitest';

import type {
  CompatOptions,
  ConfigIssue,
  ErrorKind,
  FinishReason,
  GatewayEvent,
  GatewayStreamOptions,
  HarnessError,
  MediaSource,
  MediaStore,
  Message,
  ModelCapabilities,
  ModelProfile,
  Part,
  Pricing,
  ProviderConfig,
  ReasoningEffort,
  ReasoningParams,
  ResolvedModel,
  StreamEvent,
  SystemPromptMode,
  VideoInputLimits,
  WithProviderMeta,
} from '../src/index.js';
import {
  ConfigError,
  DEFAULT_COMPAT,
  DEFAULT_GATEWAY_TIMING,
  isHarnessError,
  mergeCompat,
  OPENAI_COMPAT,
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

const minimalProfile: ModelProfile = {
  id: 'm',
  supportsTools: false,
  supportsParallelToolCalls: false,
  reasoning: 'effort',
  structuredOutput: 'none',
  supportsImageInput: false,
  supportsVideoInput: false,
  supportsAudioInput: false,
  supportsFileInput: false,
  promptCaching: 'none',
  contextWindow: 128_000,
  maxOutputTokens: 8_192,
  systemPrompt: 'system',
  toolResult: 'role',
};

/** 配置解析的产物可能带显式 undefined；exactOptionalPropertyTypes 下要先落到这种形状再造出来。 */
type LooseCompat = { readonly [K in keyof CompatOptions]?: CompatOptions[K] | undefined };

test('媒体部件分两条：file 必带 name，image 不带 name', () => {
  const source: MediaSource = { url: 'https://example.com/a.pdf' };
  // @ts-expect-error file 部件缺 name 就编译不过
  const missingName: Part = { type: 'file', mime: 'application/pdf', source };
  const filePart: Part = { type: 'file', mime: 'application/pdf', source, name: 'a.pdf' };
  const imagePart: Part = { type: 'image', mime: 'image/png', source };

  type FilePart = Extract<Part, { type: 'file' }>;
  type MediaPart = Extract<Part, { type: 'image' | 'video' | 'audio' }>;
  expect(missingName.type).toBe('file');
  expectTypeOf<FilePart['name']>().toEqualTypeOf<string>();
  expectTypeOf<'name' extends keyof MediaPart ? true : false>().toEqualTypeOf<false>();
  expect(filePart).toHaveProperty('name', 'a.pdf');
  expect(imagePart).not.toHaveProperty('name');
});

test('能力位：文件输入、system 提示三值、effort 七档', () => {
  expectTypeOf<ModelCapabilities['supportsFileInput']>().toEqualTypeOf<boolean>();
  expectTypeOf<SystemPromptMode>().toEqualTypeOf<'system' | 'developer' | 'field'>();
  expectTypeOf<ReasoningEffort>().toEqualTypeOf<
    'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  >();
  const highest = { effort: 'max' } as const satisfies ReasoningParams;
  // @ts-expect-error effort 只接受 ReasoningEffort 里的值
  const outOfRange: ReasoningParams = { effort: 'ultra' };
  expectTypeOf(highest.effort).toEqualTypeOf<'max'>();
  expect(outOfRange).toEqual({ effort: 'ultra' });

  expectTypeOf<ModelProfile['cost']>().toEqualTypeOf<Pricing | undefined>();
  expectTypeOf<ModelProfile['compat']>().toEqualTypeOf<CompatOptions | undefined>();
});

test('GatewayStreamOptions：原有两个字段不变，新字段可省略', () => {
  const minimal: GatewayStreamOptions = { task: 'loop' };
  expect(minimal).toEqual({ task: 'loop' });
  expectTypeOf<GatewayStreamOptions['task']>().toEqualTypeOf<string>();
  expectTypeOf<GatewayStreamOptions['signal']>().toEqualTypeOf<AbortSignal | undefined>();
  expectTypeOf<GatewayStreamOptions['model']>().toEqualTypeOf<string | undefined>();
  expectTypeOf<GatewayStreamOptions['skip']>().toEqualTypeOf<
    readonly ResolvedModel[] | undefined
  >();
  expectTypeOf<GatewayStreamOptions['observe']>().toEqualTypeOf<
    ((event: GatewayEvent) => void) | undefined
  >();
  expectTypeOf<GatewayEvent['type']>().toEqualTypeOf<'attempt' | 'retry' | 'fallback'>();
});

test('网关与兼容线的默认数值', () => {
  expect(DEFAULT_GATEWAY_TIMING).toEqual({
    maxRetries: 3,
    baseDelayMs: 1000,
    maxDelayMs: 8000,
    jitterRatio: 0.5,
    maxRetryAfterMs: 30000,
  });
  expect(DEFAULT_COMPAT).toEqual({
    auth: 'bearer',
    reasoningRequest: 'none',
    maxTokensField: 'max_tokens',
    sendStreamOptions: true,
    dropTemperatureForReasoning: false,
  });
  expect(OPENAI_COMPAT).toEqual({
    auth: 'bearer',
    reasoningRequest: 'openai-effort',
    maxTokensField: 'by-reasoning',
    sendStreamOptions: true,
    dropTemperatureForReasoning: true,
  });
});

test('mergeCompat：厂商级与模型级浅合并，显式 undefined 视为未设置', () => {
  const provider: ProviderConfig = {
    kind: 'openai-compatible',
    compat: {
      auth: 'api-key',
      reasoningRequest: 'zhipu-thinking',
      reasoningField: 'reasoning_content',
      maxTokensField: 'max_completion_tokens',
    },
  };

  expect(mergeCompat(minimalProfile)).toEqual(DEFAULT_COMPAT);
  expect(mergeCompat(minimalProfile, provider)).toEqual({
    ...DEFAULT_COMPAT,
    auth: 'api-key',
    reasoningRequest: 'zhipu-thinking',
    reasoningField: 'reasoning_content',
    maxTokensField: 'max_completion_tokens',
  });

  const explicitUndefined: LooseCompat = { maxTokensField: undefined };
  const modelCompat = {
    auth: 'none',
    sendStreamOptions: false,
    ...explicitUndefined,
  } as CompatOptions;
  const merged = mergeCompat({ ...minimalProfile, compat: modelCompat }, provider);
  expect(merged).toEqual({
    ...DEFAULT_COMPAT,
    auth: 'none',
    reasoningRequest: 'zhipu-thinking',
    reasoningField: 'reasoning_content',
    maxTokensField: 'max_completion_tokens',
    sendStreamOptions: false,
  });
  for (const value of Object.values(merged)) expect(value).toBeDefined();
});

test('ConfigError 带问题清单，且不属于模型错误体系', () => {
  const issues: readonly ConfigIssue[] = [
    { path: 'models.main.use', message: '找不到模型', source: 'user' },
  ];
  const error = new ConfigError(issues);

  expect(error.issues).toEqual(issues);
  expect(error.message).toContain('models.main.use');
  expect(isHarnessError(error)).toBe(false);
  expectTypeOf(error).not.toExtend<HarnessError>();
});
