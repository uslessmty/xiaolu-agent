import type { Message, StreamEvent } from '@xiaolu-agent/core';
import {
  AuthError,
  CancelledError,
  ConfigError,
  InvalidRequestError,
  OPENAI_COMPAT,
  RateLimitError,
} from '@xiaolu-agent/core';
import type { FakeModelServer, FakeScript } from '@xiaolu-agent/fake-model';
import { startFakeModel } from '@xiaolu-agent/fake-model';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createProviders } from '../src/index.js';
import { createOpenAiProvider } from '../src/openai/index.js';
import type { ChatCompletionsOptions } from '../src/openai-compatible/index.js';
import { createOpenAiCompatibleProvider } from '../src/openai-compatible/index.js';
import { memoryMediaStore, profileOf } from './profiles.js';

const KEY_ENV = 'XIAOLU_MODELS_TEST_KEY';
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
const PLAIN_STREAM: FakeScript = [
  { kind: 'stream', chunks: [{ delta: { content: '你好' } }, { finish: 'stop' }, 'done'] },
];

const openServers: FakeModelServer[] = [];

beforeEach(() => {
  process.env[KEY_ENV] = 'test-key';
});

afterEach(async () => {
  Reflect.deleteProperty(process.env, KEY_ENV);
  await Promise.all(openServers.splice(0).map(server => server.close()));
});

function text(text: string) {
  return { type: 'text' as const, text };
}

function userMessage(...parts: Message['parts']): Message {
  return { role: 'user', parts };
}

const HI: readonly Message[] = [userMessage(text('hi'))];

function optionsOf(
  server: FakeModelServer,
  overrides: Partial<ChatCompletionsOptions> = {},
): ChatCompletionsOptions {
  return {
    id: 'relay',
    baseUrl: server.url,
    apiKeyEnv: KEY_ENV,
    profiles: new Map([['test-model', profileOf()]]),
    ...overrides,
  };
}

/** 把一条流消费到底，收集全部事件；流中途抛错就原样抛出。 */
async function eventsOf(
  provider: {
    stream: (
      request: { messages: readonly Message[] },
      options: { model: string; signal?: AbortSignal },
    ) => AsyncIterable<StreamEvent>;
  },
  messages: readonly Message[] = HI,
  signal?: AbortSignal,
  params?: { reasoning?: { effort: 'high' }; maxTokens?: number; temperature?: number },
): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of provider.stream(
    { messages, ...(params === undefined ? {} : { params }) },
    { model: 'test-model', ...(signal === undefined ? {} : { signal }) },
  )) {
    events.push(event);
  }
  return events;
}

function firstContentOf(server: FakeModelServer): unknown {
  const body: unknown = server.requests[0]?.body;
  if (
    typeof body !== 'object' ||
    body === null ||
    !('messages' in body) ||
    !Array.isArray(body.messages)
  ) {
    return undefined;
  }
  const first: unknown = body.messages[0];
  if (typeof first !== 'object' || first === null || !('content' in first)) return undefined;
  return first.content;
}

describe('createChatCompletionsProvider：发请求', () => {
  it('URL、固定头、Bearer 鉴权与请求体；事件序列解析正确', async () => {
    const server = await startTrackedServer(PLAIN_STREAM);

    const events = await eventsOf(createOpenAiCompatibleProvider(optionsOf(server)));

    expect(server.requests).toHaveLength(1);
    const request = server.requests[0];
    expect(request?.path).toBe('/v1/chat/completions');
    expect(request?.method).toBe('POST');
    expect(request?.headers['content-type']).toBe('application/json');
    expect(request?.headers.accept).toBe('text/event-stream');
    expect(request?.headers.authorization).toBe('Bearer test-key');
    expect(request?.body).toMatchObject({
      model: 'test-model',
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(events).toEqual([
      { type: 'text-delta', id: 'text', text: '你好' },
      { type: 'finish', reason: 'stop' },
    ]);
  });

  it('baseUrl 末尾带斜杠也能拼出正确的路径', async () => {
    const server = await startTrackedServer(PLAIN_STREAM);

    await eventsOf(
      createOpenAiCompatibleProvider(optionsOf(server, { baseUrl: `${server.url}/` })),
    );

    expect(server.requests[0]?.path).toBe('/v1/chat/completions');
  });

  it.each([
    ['x-api-key', 'x-api-key'],
    ['api-key', 'api-key'],
  ] as const)('鉴权方式 %s：key 放进同名请求头', async (auth, headerName) => {
    const server = await startTrackedServer(PLAIN_STREAM);

    await eventsOf(createOpenAiCompatibleProvider(optionsOf(server, { compat: { auth } })));

    expect(server.requests[0]?.headers[headerName]).toBe('test-key');
    expect(server.requests[0]?.headers.authorization).toBeUndefined();
  });

  it('鉴权方式 none：不带任何 key，也不需要 apiKeyEnv', async () => {
    const server = await startTrackedServer(PLAIN_STREAM);
    Reflect.deleteProperty(process.env, KEY_ENV);

    await eventsOf(createOpenAiCompatibleProvider(optionsOf(server, { compat: { auth: 'none' } })));

    expect(server.requests[0]?.headers.authorization).toBeUndefined();
  });

  it('缺 key：没配 apiKeyEnv 或环境变量为空 → ConfigError，且请求没有发出', async () => {
    const server = await startTrackedServer(PLAIN_STREAM);
    const base = optionsOf(server);
    const withoutEnvName = createOpenAiCompatibleProvider({
      id: base.id,
      baseUrl: base.baseUrl,
      profiles: base.profiles,
    });

    const caught: unknown = await eventsOf(withoutEnvName).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(ConfigError);
    expect(caught).toMatchObject({ issues: [{ path: 'providers.relay.apiKeyEnv' }] });

    process.env[KEY_ENV] = '   ';
    await expect(
      eventsOf(createOpenAiCompatibleProvider(optionsOf(server))),
    ).rejects.toBeInstanceOf(ConfigError);
    expect(server.requests).toHaveLength(0);
  });

  it('非 2xx：按状态抛规范化错误（401 → AuthError）', async () => {
    const server = await startTrackedServer([
      { kind: 'json', status: 401, body: { error: { message: 'bad key' } } },
    ]);

    await expect(
      eventsOf(createOpenAiCompatibleProvider(optionsOf(server))),
    ).rejects.toBeInstanceOf(AuthError);
  });

  it('流中 error 帧在首个 token 之后 → 抛出，之前的事件已产出', async () => {
    const server = await startTrackedServer([
      {
        kind: 'stream',
        chunks: [
          { delta: { content: '部分' } },
          { raw: { error: { code: 'rate_limit_exceeded' } } },
        ],
      },
    ]);
    const received: StreamEvent[] = [];

    await expect(
      (async () => {
        for await (const event of createOpenAiCompatibleProvider(optionsOf(server)).stream(
          { messages: HI },
          { model: 'test-model' },
        )) {
          received.push(event);
        }
      })(),
    ).rejects.toBeInstanceOf(RateLimitError);
    expect(received).toEqual([{ type: 'text-delta', id: 'text', text: '部分' }]);
  });

  it('调用方 abort → CancelledError', async () => {
    const server = await startTrackedServer([
      {
        kind: 'stream',
        chunks: [{ delta: { content: 'a' } }, { delta: { content: 'b' }, delayMs: 300 }, 'done'],
      },
    ]);
    const caller = new AbortController();
    const received: StreamEvent[] = [];

    await expect(
      (async () => {
        for await (const event of createOpenAiCompatibleProvider(optionsOf(server)).stream(
          { messages: HI },
          { model: 'test-model', signal: caller.signal },
        )) {
          received.push(event);
          caller.abort();
        }
      })(),
    ).rejects.toBeInstanceOf(CancelledError);
    expect(received).toHaveLength(1);
  });

  it('模型表外的 id：请求照发，model 用调用方给的名字', async () => {
    const server = await startTrackedServer(PLAIN_STREAM);
    const provider = createOpenAiCompatibleProvider(optionsOf(server, { profiles: new Map() }));

    const events = [];
    for await (const event of provider.stream({ messages: HI }, { model: 'anything' }))
      events.push(event);

    expect(server.requests[0]?.body).toMatchObject({ model: 'anything' });
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'stop' });
  });
});

describe('createChatCompletionsProvider：媒体与拒绝', () => {
  const mediaMessage = userMessage(
    { type: 'image', mime: 'image/png', source: { data: PNG_BASE64 } },
    { type: 'video', mime: 'video/mp4', source: { data: 'AAAA' } },
    { type: 'audio', mime: 'audio/wav', source: { data: 'BBBB' } },
    { type: 'file', mime: 'application/pdf', source: { data: 'CCCC' }, name: 'doc.pdf' },
    text('看看'),
  );

  it('四种媒体块进请求体', async () => {
    const server = await startTrackedServer(PLAIN_STREAM);

    await eventsOf(createOpenAiCompatibleProvider(optionsOf(server)), [mediaMessage]);

    expect(firstContentOf(server)).toEqual([
      { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_BASE64}` } },
      { type: 'video_url', video_url: { url: 'data:video/mp4;base64,AAAA' } },
      { type: 'input_audio', input_audio: { data: 'BBBB', format: 'wav' } },
      {
        type: 'file',
        file: { filename: 'doc.pdf', file_data: 'data:application/pdf;base64,CCCC' },
      },
      { type: 'text', text: '看看' },
    ]);
  });

  it('ref + 媒体库 → 取字节拼成 data URL', async () => {
    const server = await startTrackedServer(PLAIN_STREAM);
    const store = memoryMediaStore({ 'sha-1': 'raw' });

    await eventsOf(createOpenAiCompatibleProvider(optionsOf(server, { mediaStore: store })), [
      userMessage({ type: 'image', mime: 'image/png', source: { ref: 'sha-1' } }, text('看图')),
    ]);

    expect(firstContentOf(server)).toEqual([
      { type: 'image_url', image_url: { url: `data:image/png;base64,${btoa('raw')}` } },
      { type: 'text', text: '看图' },
    ]);
  });

  it.each([
    [
      'field 方式的 system 提示',
      { systemPrompt: 'field' as const },
      [{ role: 'system' as const, parts: [text('x')] }],
    ],
    [
      '音频的 url 来源',
      {},
      [userMessage({ type: 'audio', mime: 'audio/wav', source: { url: 'https://e.com/a.wav' } })],
    ],
    [
      '文件的 url 来源',
      {},
      [
        userMessage({
          type: 'file',
          mime: 'application/pdf',
          source: { url: 'https://e.com/a.pdf' },
          name: 'a.pdf',
        }),
      ],
    ],
    [
      'ref 来源而没有媒体库',
      {},
      [userMessage({ type: 'image', mime: 'image/png', source: { ref: 'sha' } })],
    ],
    [
      '视频超过内联上限',
      { videoInputLimits: { maxInlineBytes: 2 } },
      [userMessage({ type: 'video', mime: 'video/mp4', source: { data: 'AAAA' } })],
    ],
  ] as const)(
    '%s → InvalidRequestError，且假模型没有收到请求',
    async (_name, overrides, messages) => {
      const server = await startTrackedServer(PLAIN_STREAM);
      const profiles = new Map([['test-model', profileOf(overrides)]]);

      await expect(
        eventsOf(createOpenAiCompatibleProvider(optionsOf(server, { profiles })), messages),
      ).rejects.toBeInstanceOf(InvalidRequestError);
      expect(server.requests).toHaveLength(0);
    },
  );
});

describe('openai 线路与 createProviders', () => {
  it('openai 线路固定 OPENAI_COMPAT：模型级的 compat 不生效', async () => {
    const server = await startTrackedServer(PLAIN_STREAM);
    const profile = profileOf({
      reasoning: 'effort',
      compat: { reasoningRequest: 'none', auth: 'api-key' },
    });

    await eventsOf(
      createOpenAiProvider({
        id: 'openai',
        baseUrl: server.url,
        apiKeyEnv: KEY_ENV,
        profiles: new Map([['test-model', profile]]),
      }),
      HI,
      undefined,
      { reasoning: { effort: 'high' }, maxTokens: 10, temperature: 0.5 },
    );

    expect(OPENAI_COMPAT.reasoningRequest).toBe('openai-effort');
    expect(server.requests[0]?.body).toMatchObject({
      reasoning_effort: 'high',
      max_completion_tokens: 10,
    });
    expect(server.requests[0]?.body).not.toHaveProperty('temperature');
    expect(server.requests[0]?.headers.authorization).toBe('Bearer test-key');
  });

  it('每条 openai / openai-compatible 厂商各一个 provider；anthropic / gemini 不产出', () => {
    const providers = createProviders({
      providers: {
        relay: { kind: 'openai-compatible', baseUrl: 'http://127.0.0.1:9/v1', apiKeyEnv: KEY_ENV },
        official: { kind: 'openai', apiKeyEnv: KEY_ENV },
        claude: { kind: 'anthropic' },
        gemini: { kind: 'gemini' },
      },
    });

    expect([...providers.keys()].sort()).toEqual(['official', 'relay']);
    expect(providers.get('relay')?.id).toBe('relay');
  });

  it('注入 env 时 key 只认注入的那份，不读进程环境；两条线路都一样', async () => {
    const server = await startTrackedServer([...PLAIN_STREAM, ...PLAIN_STREAM]);
    // 进程环境里留着 beforeEach 设的值：注入的表会把它完全盖掉。
    const providers = createProviders(
      {
        providers: {
          relay: { kind: 'openai-compatible', baseUrl: server.url, apiKeyEnv: KEY_ENV },
          official: { kind: 'openai', baseUrl: server.url, apiKeyEnv: KEY_ENV },
        },
      },
      { env: { [KEY_ENV]: 'from-injected-env' } },
    );

    for (const id of ['relay', 'official']) {
      const provider = providers.get(id);
      if (provider === undefined) throw new Error(`缺少线路 ${id}`);
      await eventsOf(provider);
    }

    expect(server.requests.map(request => request.headers.authorization)).toEqual([
      'Bearer from-injected-env',
      'Bearer from-injected-env',
    ]);
  });

  it('openai-compatible 厂商缺 baseUrl → ConfigError 带路径', () => {
    expect(() => createProviders({ providers: { relay: { kind: 'openai-compatible' } } })).toThrow(
      ConfigError,
    );
    try {
      createProviders({ providers: { relay: { kind: 'openai-compatible' } } });
    } catch (error) {
      expect(error).toMatchObject({ issues: [{ path: 'providers.relay.baseUrl' }] });
    }
  });
});

async function startTrackedServer(script: FakeScript): Promise<FakeModelServer> {
  const server = await startFakeModel(script);
  openServers.push(server);
  return server;
}
