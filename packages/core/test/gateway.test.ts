import { describe, expect, it } from 'vitest';

import type {
  GatewayEvent,
  GatewayStreamOptions,
  GatewayTiming,
  HarnessConfig,
  ModelProfile,
  ModelProvider,
  ModelRequest,
  StreamEvent,
} from '../src/index.js';
import {
  AuthError,
  CancelledError,
  ConfigError,
  createGateway,
  InvalidRequestError,
  isHarnessError,
  mergeConfig,
  NetworkError,
  OverloadedError,
  ProviderError,
  RateLimitError,
} from '../src/index.js';
import { profileOf } from './profiles.js';

/** 假线路的一步：先吐若干事件，再（可选地）抛一个错误。 */
interface ScriptStep {
  readonly events?: readonly StreamEvent[];
  readonly error?: Error;
}

interface ScriptedProvider extends ModelProvider {
  /** 到目前为止被调用的次数。 */
  readonly calls: () => number;
}

interface Harness {
  readonly gateway: ReturnType<typeof createGateway>;
  readonly observes: GatewayEvent[];
  readonly sleeps: readonly number[];
}

interface HarnessOptions {
  readonly providers: Readonly<Record<string, ScriptedProvider>>;
  /** 各厂商的模型表；缺省每家一个 id 为 m 的模型。 */
  readonly profiles?: Readonly<Record<string, readonly ModelProfile[]>>;
  readonly aliases?: HarnessConfig['models'];
  readonly tasks?: HarnessConfig['tasks'];
  readonly timing?: Partial<GatewayTiming>;
  /** 缺省是"记下毫秒数、立即返回"的假等待；传 'real' 用网关自带的真实等待。 */
  readonly sleep?: ((ms: number, signal?: AbortSignal) => Promise<void>) | 'real';
}

const text = (text: string): StreamEvent => ({ type: 'text-delta', id: 'text', text });
const okStream = (): readonly StreamEvent[] => [text('ok'), { type: 'finish', reason: 'stop' }];

function scriptedProvider(id: string, steps: readonly ScriptStep[]): ScriptedProvider {
  let calls = 0;
  return {
    id,
    calls: () => calls,
    stream(): AsyncIterable<StreamEvent> {
      const step = steps[calls];
      calls += 1;
      if (step === undefined) throw new Error(`${id} 的脚本已用尽`);
      return eventsThenError(step);
    },
  };
}

/** 一个按脚本出队的异步迭代：事件吐完后，有错误就抛。 */
function eventsThenError(step: ScriptStep): AsyncIterable<StreamEvent> {
  const pending: StreamEvent[] = [...(step.events ?? [])];
  return {
    [Symbol.asyncIterator]: () => ({
      next: (): Promise<IteratorResult<StreamEvent>> => {
        const event = pending.shift();
        if (event !== undefined) return Promise.resolve({ value: event, done: false });
        if (step.error !== undefined) return Promise.reject(step.error);
        return Promise.resolve({ value: undefined, done: true });
      },
    }),
  };
}

function harnessOf(options: HarnessOptions): Harness {
  const config: HarnessConfig = {
    providers: Object.fromEntries(
      Object.keys(options.providers).map(id => [
        id,
        { kind: 'openai-compatible' as const, models: options.profiles?.[id] ?? [profileOf()] },
      ]),
    ),
    models: options.aliases ?? { main: { use: 'a/m', fallbacks: ['b/m'] } },
    tasks: options.tasks ?? { loop: 'main' },
  };
  const observes: GatewayEvent[] = [];
  const sleeps: number[] = [];
  const gateway = createGateway({
    merged: mergeConfig([{ source: 'builtin', config }]),
    providers: new Map<string, ModelProvider>(Object.entries(options.providers)),
    ...(options.timing === undefined ? {} : { timing: options.timing }),
    ...(options.sleep === 'real'
      ? {}
      : {
          sleep:
            options.sleep ??
            ((ms: number): Promise<void> => {
              sleeps.push(ms);
              return Promise.resolve();
            }),
        }),
  });
  return { gateway, observes, sleeps };
}

interface StreamOutcome {
  readonly events: readonly StreamEvent[];
  readonly error: unknown;
}

async function runStream(
  harness: Harness,
  streamOptions: GatewayStreamOptions = { task: 'loop' },
  request: ModelRequest = textRequest('hi'),
): Promise<StreamOutcome> {
  const events: StreamEvent[] = [];
  try {
    for await (const event of harness.gateway.stream(request, {
      ...streamOptions,
      observe: event => harness.observes.push(event),
    })) {
      events.push(event);
    }
  } catch (error) {
    return { events, error };
  }
  return { events, error: undefined };
}

/** 观察事件的简写序列：attempt:a#1、retry:a#1、fallback:a->b。 */
function sequenceOf(observes: readonly GatewayEvent[]): string[] {
  return observes.map(event => {
    if (event.type === 'attempt') return `attempt:${event.provider}#${String(event.attempt)}`;
    if (event.type === 'retry') return `retry:${event.provider}#${String(event.attempt)}`;
    return `fallback:${event.from.provider}->${event.to.provider}`;
  });
}

function textRequest(textValue: string): ModelRequest {
  return { messages: [{ role: 'user', parts: [{ type: 'text', text: textValue }] }] };
}

const videoRequest: ModelRequest = {
  messages: [
    {
      role: 'user',
      parts: [
        { type: 'video', mime: 'video/mp4', source: { url: 'https://example.com/v.mp4' } },
        { type: 'text', text: '看看这个视频' },
      ],
    },
  ],
};

/** 只有一家线路、没有回退的装配。 */
function singleModelHarness(
  steps: readonly ScriptStep[],
  timing?: Partial<GatewayTiming>,
): Harness {
  const provider = scriptedProvider('a', steps);
  return harnessOf({
    providers: { a: provider },
    aliases: { main: { use: 'a/m' } },
    ...(timing === undefined ? {} : { timing }),
  });
}

describe('createGateway：同模型重试', () => {
  it('429 两次后成功：事件完整、两条 retry，等待依次落在 1s 与 2s 的 ±50% 内', async () => {
    const provider = scriptedProvider('a', [
      { error: new RateLimitError('slow down') },
      { error: new RateLimitError('slow down') },
      { events: okStream() },
    ]);
    const harness = harnessOf({ providers: { a: provider, b: scriptedProvider('b', []) } });

    const outcome = await runStream(harness);

    expect(outcome.error).toBeUndefined();
    expect(outcome.events).toEqual(okStream());
    expect(sequenceOf(harness.observes)).toEqual([
      'attempt:a#1',
      'retry:a#1',
      'attempt:a#2',
      'retry:a#2',
      'attempt:a#3',
    ]);
    expect(harness.sleeps).toHaveLength(2);
    expect(harness.sleeps[0]).toBeGreaterThanOrEqual(500);
    expect(harness.sleeps[0]).toBeLessThanOrEqual(1500);
    expect(harness.sleeps[1]).toBeGreaterThanOrEqual(1000);
    expect(harness.sleeps[1]).toBeLessThanOrEqual(3000);
    expect(provider.calls()).toBe(3);
    for (const event of harness.observes) {
      if (event.type === 'attempt') expect(event.maxAttempts).toBe(4);
      if (event.type === 'retry') expect(event.error.kind).toBe('rate-limit');
    }
  });

  it('Retry-After: 2 → 照等约 2 秒（另加 0–250ms 抖动），retry 事件里的时长与实际等待一致', async () => {
    const harness = singleModelHarness([
      { error: new RateLimitError('slow down', { retryAfter: 2000 }) },
      { events: okStream() },
    ]);

    expect((await runStream(harness)).error).toBeUndefined();

    expect(harness.sleeps).toHaveLength(1);
    const waited = harness.sleeps[0];
    expect(waited).toBeGreaterThanOrEqual(2000);
    expect(waited).toBeLessThanOrEqual(2250);
    const retry = harness.observes.find(event => event.type === 'retry');
    expect(retry?.delayMs).toBe(waited);
  });

  it('Retry-After 超过 30s：不等、本模型不再尝试；链上没有下一个就直接抛出', async () => {
    const harness = singleModelHarness([
      { error: new RateLimitError('much later', { retryAfter: 60_000 }) },
      { events: okStream() },
    ]);

    const outcome = await runStream(harness);

    expect(isHarnessError(outcome.error) && outcome.error.kind).toBe('rate-limit');
    expect(harness.sleeps).toHaveLength(0);
    expect(sequenceOf(harness.observes)).toEqual(['attempt:a#1']);
  });

  it('Retry-After 超过 30s 且有回退：不等，直接换下一个模型', async () => {
    const harness = harnessOf({
      providers: {
        a: scriptedProvider('a', [
          { error: new RateLimitError('much later', { retryAfter: 60_000 }) },
        ]),
        b: scriptedProvider('b', [{ events: okStream() }]),
      },
    });

    const outcome = await runStream(harness);

    expect(outcome.error).toBeUndefined();
    expect(outcome.events).toEqual(okStream());
    expect(sequenceOf(harness.observes)).toEqual(['attempt:a#1', 'fallback:a->b', 'attempt:b#1']);
    expect(harness.sleeps).toHaveLength(0);
  });

  it('尝试次数用尽后换下一个模型，新模型的尝试序号从 1 开始', async () => {
    const harness = harnessOf({
      providers: {
        a: scriptedProvider('a', [
          { error: new OverloadedError('busy') },
          { error: new OverloadedError('busy') },
        ]),
        b: scriptedProvider('b', [{ events: okStream() }]),
      },
      timing: { maxRetries: 1 },
    });

    expect((await runStream(harness)).error).toBeUndefined();

    expect(sequenceOf(harness.observes)).toEqual([
      'attempt:a#1',
      'retry:a#1',
      'attempt:a#2',
      'fallback:a->b',
      'attempt:b#1',
    ]);
    const fallback = harness.observes.find(event => event.type === 'fallback');
    expect(fallback?.error.kind).toBe('overloaded');
  });

  it('链上全部失败 → 抛出最后一个错误', async () => {
    const lastError = new OverloadedError('b is also busy');
    const harness = harnessOf({
      providers: {
        a: scriptedProvider('a', [{ error: new OverloadedError('a is busy') }]),
        b: scriptedProvider('b', [{ error: lastError }]),
      },
      timing: { maxRetries: 0 },
    });

    const outcome = await runStream(harness);

    expect(outcome.error).toBe(lastError);
    expect(sequenceOf(harness.observes)).toEqual(['attempt:a#1', 'fallback:a->b', 'attempt:b#1']);
  });
});

describe('createGateway：不重试、不回退的失败', () => {
  it.each([
    ['500', new ProviderError('vendor bug'), 'provider'],
    ['401', new AuthError('bad key'), 'auth'],
  ] as const)('HTTP %s：直接抛出，只调用一次', async (_label, failure, kind) => {
    const harness = singleModelHarness([{ error: failure }, { events: okStream() }]);

    const outcome = await runStream(harness);

    expect(isHarnessError(outcome.error) && outcome.error.kind).toBe(kind);
    expect(sequenceOf(harness.observes)).toEqual(['attempt:a#1']);
    expect(harness.sleeps).toHaveLength(0);
  });

  it('provider 抛出配置错误 → 原样抛出，不重试不回退', async () => {
    const configError = new ConfigError([{ path: 'providers.a.apiKeyEnv', message: '没有 key' }]);
    const harness = singleModelHarness([{ error: configError }, { events: okStream() }]);

    const outcome = await runStream(harness);

    expect(outcome.error).toBe(configError);
    expect(sequenceOf(harness.observes)).toEqual(['attempt:a#1']);
  });

  it('已经有内容产出后断流 → 抛出，不重试（已经交给调用方的内容收不回来）', async () => {
    const harness = singleModelHarness([
      { events: [text('部分')], error: new NetworkError('connection reset') },
      { events: okStream() },
    ]);

    const outcome = await runStream(harness);

    expect(isHarnessError(outcome.error) && outcome.error.kind).toBe('network');
    expect(outcome.events).toEqual([text('部分')]);
    expect(sequenceOf(harness.observes)).toEqual(['attempt:a#1']);
  });

  it('provider 抛出普通 Error → 包成 ProviderError', async () => {
    const harness = singleModelHarness([{ error: new Error('something weird') }]);

    const outcome = await runStream(harness);

    expect(isHarnessError(outcome.error) && outcome.error.kind).toBe('provider');
    expect(outcome.error instanceof Error && outcome.error.message).toContain('something weird');
  });

  it('等待重试时调用方取消 → CancelledError，不再继续', async () => {
    const controller = new AbortController();
    const harness = harnessOf({
      providers: {
        a: scriptedProvider('a', [
          { error: new RateLimitError('slow down') },
          { events: okStream() },
        ]),
      },
      aliases: { main: { use: 'a/m' } },
      timing: { baseDelayMs: 60_000, jitterRatio: 0 },
      sleep: 'real',
    });
    const observes: GatewayEvent[] = [];
    const received: StreamEvent[] = [];

    const error: unknown = await (async (): Promise<unknown> => {
      try {
        // 取消发生在等待重试期间，流不会产出任何事件。
        for await (const event of harness.gateway.stream(textRequest('hi'), {
          task: 'loop',
          signal: controller.signal,
          observe: (event: GatewayEvent) => {
            observes.push(event);
            if (event.type === 'retry') controller.abort();
          },
        })) {
          received.push(event);
        }
        return undefined;
      } catch (caught) {
        return caught;
      }
    })();

    expect(isHarnessError(error) && error.kind).toBe('cancelled');
    expect(sequenceOf(observes)).toEqual(['attempt:a#1', 'retry:a#1']);
    expect(received).toEqual([]);
  });

  it('调用方的 signal 已触发后线路报错 → 归为取消', async () => {
    const controller = new AbortController();
    controller.abort();
    const harness = singleModelHarness([{ error: new NetworkError('aborted') }]);

    const outcome = await runStream(harness, { task: 'loop', signal: controller.signal });

    expect(isHarnessError(outcome.error) && outcome.error.kind).toBe('cancelled');
    expect(outcome.error).toBeInstanceOf(CancelledError);
  });
});

describe('createGateway：模态与回退链', () => {
  it('主模型不支持视频 → 请求发出前拒绝，点名模型与模态', async () => {
    const provider = scriptedProvider('a', [{ events: okStream() }]);
    const harness = harnessOf({
      providers: { a: provider, b: scriptedProvider('b', [{ events: okStream() }]) },
      profiles: { a: [profileOf({ supportsVideoInput: false })] },
    });

    const outcome = await runStream(harness, { task: 'loop' }, videoRequest);

    expect(outcome.error).toBeInstanceOf(InvalidRequestError);
    expect(outcome.error instanceof Error && outcome.error.message).toBe('m 不支持视频输入');
    expect(provider.calls()).toBe(0);
    expect(harness.observes).toHaveLength(0);
  });

  it('回退模型不支持视频 → 从链里剔除，不占回退位', async () => {
    const b = scriptedProvider('b', [{ events: okStream() }]);
    const harness = harnessOf({
      providers: {
        a: scriptedProvider('a', [{ error: new OverloadedError('busy') }]),
        b,
        c: scriptedProvider('c', [{ events: [...okStream(), text(' from c')] }]),
      },
      profiles: { b: [profileOf({ supportsVideoInput: false })] },
      aliases: { main: { use: 'a/m', fallbacks: ['b/m', 'c/m'] } },
      timing: { maxRetries: 0 },
    });

    const outcome = await runStream(harness, { task: 'loop' }, videoRequest);

    expect(outcome.error).toBeUndefined();
    expect(outcome.events.at(-1)).toEqual(text(' from c'));
    expect(b.calls()).toBe(0);
    expect(sequenceOf(harness.observes)).toEqual(['attempt:a#1', 'fallback:a->c', 'attempt:c#1']);
  });

  it('列在 skip 里的回退模型被剔除', async () => {
    const b = scriptedProvider('b', [{ events: okStream() }]);
    const harness = harnessOf({
      providers: { a: scriptedProvider('a', [{ error: new OverloadedError('busy') }]), b },
      timing: { maxRetries: 0 },
    });

    const outcome = await runStream(harness, {
      task: 'loop',
      skip: [{ provider: 'b', model: 'm' }],
    });

    expect(isHarnessError(outcome.error) && outcome.error.kind).toBe('overloaded');
    expect(b.calls()).toBe(0);
    expect(harness.observes.some(event => event.type === 'fallback')).toBe(false);
  });

  it('主模型列在 skip 里 → 配置错误，且没有发出请求', async () => {
    const provider = scriptedProvider('a', [{ events: okStream() }]);
    const harness = harnessOf({ providers: { a: provider, b: scriptedProvider('b', []) } });

    const outcome = await runStream(harness, {
      task: 'loop',
      skip: [{ provider: 'a', model: 'm' }],
    });

    expect(outcome.error).toBeInstanceOf(ConfigError);
    expect(outcome.error instanceof ConfigError ? outcome.error.issues[0]?.path : undefined).toBe(
      'main',
    );
    expect(provider.calls()).toBe(0);
  });

  it('tool 结果里嵌套的图片也算一种输入模态', async () => {
    const provider = scriptedProvider('a', [{ events: okStream() }]);
    const harness = harnessOf({
      providers: { a: provider, b: scriptedProvider('b', []) },
      profiles: { a: [profileOf({ supportsImageInput: false })] },
    });
    const request: ModelRequest = {
      messages: [
        {
          role: 'tool',
          parts: [
            {
              type: 'tool-result',
              toolCallId: 'call_1',
              name: 'screenshot',
              content: [
                { type: 'image', mime: 'image/png', source: { url: 'https://example.com/s.png' } },
              ],
            },
          ],
        },
      ],
    };

    const outcome = await runStream(harness, { task: 'loop' }, request);

    expect(outcome.error instanceof Error && outcome.error.message).toBe('m 不支持图片输入');
    expect(provider.calls()).toBe(0);
  });
});

describe('createGateway：解析', () => {
  it('--model 覆盖任务绑定', async () => {
    const a = scriptedProvider('a', [{ events: okStream() }]);
    const b = scriptedProvider('b', [{ events: okStream() }]);
    const harness = harnessOf({ providers: { a, b } });

    expect((await runStream(harness, { task: 'loop', model: 'b/m' })).error).toBeUndefined();

    expect(b.calls()).toBe(1);
    expect(a.calls()).toBe(0);
  });

  it('任务没有绑定模型 → 配置错误，路径指向该任务', async () => {
    const provider = scriptedProvider('a', [{ events: okStream() }]);
    const harness = harnessOf({ providers: { a: provider }, tasks: {} });

    const outcome = await runStream(harness);

    expect(outcome.error).toBeInstanceOf(ConfigError);
    expect(outcome.error instanceof ConfigError ? outcome.error.issues[0]?.path : undefined).toBe(
      'tasks.loop',
    );
    expect(provider.calls()).toBe(0);
  });

  it('resolve 返回主模型与回退链，不带 profile', () => {
    const harness = harnessOf({
      providers: { a: scriptedProvider('a', []), b: scriptedProvider('b', []) },
    });

    expect(harness.gateway.resolve('main')).toEqual({
      primary: { provider: 'a', model: 'm' },
      fallbacks: [{ provider: 'b', model: 'm' }],
    });
  });

  it('链上的厂商没有可用线路 → 配置错误', async () => {
    const harness = harnessOf({
      providers: { a: scriptedProvider('a', [{ events: okStream() }]) },
    });

    expect(() => harness.gateway.resolve('main')).toThrow(ConfigError);
    expect((await runStream(harness)).error).toBeInstanceOf(ConfigError);
  });

  it('裸写命中多家 → 配置错误并列出候选', () => {
    const harness = harnessOf({
      providers: { a: scriptedProvider('a', []), b: scriptedProvider('b', []) },
      aliases: { main: { use: 'm' } },
    });

    expect(() => harness.gateway.resolve('main')).toThrow(/a\/m[\s\S]*b\/m/);
  });
});
