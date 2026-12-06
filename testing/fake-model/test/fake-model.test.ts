import { afterEach, describe, expect, it } from 'vitest';

import type { FakeModelServer, FakeScript } from '../src/index.js';
import { parseSseStream, startFakeModel } from '../src/index.js';

const chatCompletionRequest = {
  model: 'fake-model-x',
  stream: true,
  messages: [{ role: 'user', content: '你好' }],
};

const greetingScript: FakeScript = [
  {
    kind: 'stream',
    chunks: [
      { delta: { role: 'assistant', content: '' } },
      { delta: { content: '你好' } },
      { delta: { content: '，世界' } },
      { finish: 'stop' },
      { usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } },
      'done',
    ],
  },
];

const openServers: FakeModelServer[] = [];

afterEach(async () => {
  await Promise.all(openServers.splice(0).map(server => server.close()));
});

describe('startFakeModel', () => {
  it('流式脚本按 OpenAI chat.completions 格式逐帧返回，以 [DONE] 结束，并回显请求里的 model', async () => {
    const server = await startTrackedServer(greetingScript);

    const response = await postChatCompletion(server);
    const frames = await readAllFrames(response);
    const chunks = frames.slice(0, -1).map(frame => parseJson(frame.data));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(frames.at(-1)?.data).toBe('[DONE]');
    expect(
      chunks
        .map(deltaContentOf)
        .filter((content): content is string => typeof content === 'string')
        .join(''),
    ).toBe('你好，世界');
    expect(chunks.find(chunk => typeof finishReasonOf(chunk) === 'string')).toMatchObject({
      choices: [{ finish_reason: 'stop' }],
    });
    expect(chunks.every(chunk => isRecord(chunk) && chunk.object === 'chat.completion.chunk')).toBe(
      true,
    );
    expect(chunks.at(-1)).toMatchObject({
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
    });
    expect(chunks[0]).toMatchObject({ model: 'fake-model-x' });
  });

  it('记录收到的请求：方法、路径、请求头与解析后的请求体', async () => {
    const server = await startTrackedServer(greetingScript);

    await postChatCompletion(server);

    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]).toMatchObject({
      method: 'POST',
      path: '/v1/chat/completions',
      headers: { 'content-type': 'application/json' },
      body: chatCompletionRequest,
    });
  });

  it('按脚本原样返回带状态码与响应头的 JSON 响应', async () => {
    const rateLimitBody = { error: { message: 'slow down', type: 'rate_limit_error' } };
    const server = await startTrackedServer([
      { kind: 'json', status: 429, headers: { 'retry-after': '1' }, body: rateLimitBody },
    ]);

    const response = await postChatCompletion(server);
    const responseBody: unknown = await response.json();

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('1');
    expect(responseBody).toEqual(rateLimitBody);
  });

  it('带 delayMs 的 chunk 会推迟后续帧的到达', async () => {
    const server = await startTrackedServer([
      {
        kind: 'stream',
        chunks: [{ delta: { content: 'a' } }, { delta: { content: 'b' }, delayMs: 80 }, 'done'],
      },
    ]);

    const response = await postChatCompletion(server);
    const arrivals: { readonly frameData: string; readonly at: number }[] = [];
    for await (const frame of parseSseStream(response.body ?? emptyStream())) {
      arrivals.push({ frameData: frame.data, at: Date.now() });
    }

    const arrivalTimes = arrivals.map(arrival => arrival.at);

    const gapsBetweenFrames = arrivalTimes
      .slice(1)
      .map((arrival, index) => arrival - (arrivalTimes[index] ?? arrival));
    expect(arrivalTimes).toHaveLength(3);
    expect(gapsBetweenFrames[0]).toBeGreaterThanOrEqual(60);
  });

  it('脚本用尽后再来的请求得到 500', async () => {
    const server = await startTrackedServer(greetingScript);
    await postChatCompletion(server);

    const response = await postChatCompletion(server);
    const responseBody: unknown = await response.json();

    expect(response.status).toBe(500);
    expect(responseBody).toMatchObject({ error: { message: 'fake script exhausted' } });
  });

  it('不支持的路径得到 404，且不计入请求记录', async () => {
    const server = await startTrackedServer([]);

    const response = await fetch(`${server.url}/models`);

    expect(response.status).toBe(404);
    expect(server.requests).toHaveLength(0);
  });

  it('close 之后连接被拒绝', async () => {
    const server = await startFakeModel(greetingScript);
    await server.close();

    await expect(postChatCompletion(server)).rejects.toThrow();
  });
});

describe('parseSseStream', () => {
  it('按空行切帧；帧边界与字节块边界无关，被切开的多字节字符也能正确解码', async () => {
    const fullText = 'data: {"content":"你好"}\n\nevent: message\ndata: 第一行\ndata: 第二行\n\n';
    const allBytes = [...new TextEncoder().encode(fullText)];
    // "你" 占第 20–22 字节（从 0 数起），第一刀切在它中间，第二刀切在第一帧的空行前面。
    const stream = streamOfByteSlices(
      allBytes.slice(0, 21),
      allBytes.slice(21, 30),
      allBytes.slice(30),
    );

    const frames = [];
    for await (const frame of parseSseStream(stream)) frames.push(frame);

    expect(frames).toEqual([
      { data: '{"content":"你好"}' },
      { event: 'message', data: '第一行\n第二行' },
    ]);
  });

  it('结尾没有空行的残余文本也会成为一帧', async () => {
    const stream = streamOfByteSlices([...new TextEncoder().encode('data: tail')]);
    const frames = [];
    for await (const frame of parseSseStream(stream)) frames.push(frame);

    expect(frames).toEqual([{ data: 'tail' }]);
  });
});

async function startTrackedServer(script: FakeScript): Promise<FakeModelServer> {
  const server = await startFakeModel(script);
  openServers.push(server);
  return server;
}

function postChatCompletion(server: FakeModelServer): Promise<Response> {
  return fetch(`${server.url}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(chatCompletionRequest),
  });
}

async function readAllFrames(response: Response) {
  const frames = [];
  for await (const frame of parseSseStream(response.body ?? emptyStream())) frames.push(frame);
  return frames;
}

function emptyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.close();
    },
  });
}

function streamOfByteSlices(...slices: readonly number[][]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const slice of slices) controller.enqueue(new Uint8Array(slice));
      controller.close();
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

function firstChoiceOf(chunk: unknown): Record<string, unknown> | undefined {
  if (!isRecord(chunk) || !Array.isArray(chunk.choices)) return undefined;
  const firstChoice: unknown = chunk.choices[0];
  return isRecord(firstChoice) ? firstChoice : undefined;
}

function deltaContentOf(chunk: unknown): unknown {
  const firstChoice = firstChoiceOf(chunk);
  if (firstChoice === undefined || !isRecord(firstChoice.delta)) return undefined;
  return firstChoice.delta.content;
}

function finishReasonOf(chunk: unknown): unknown {
  return firstChoiceOf(chunk)?.finish_reason;
}
