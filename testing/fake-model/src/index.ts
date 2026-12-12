import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { FakeChunk, FakeModelServer, FakeScript, RecordedRequest } from './script.js';
import { formatSseFrame } from './sse.js';

const CHAT_COMPLETIONS_PATH = '/v1/chat/completions';
const DEFAULT_MODEL_NAME = 'fake-model';
const SCRIPT_EXHAUSTED_MESSAGE = 'fake script exhausted';

export type {
  FakeChunk,
  FakeModelServer,
  FakeResponse,
  FakeScript,
  RecordedRequest,
} from './script.js';
export type { SseFrame } from './sse.js';
export { formatSseFrame, parseSseStream } from './sse.js';

/**
 * 在 127.0.0.1 的随机端口上启动一个讲 OpenAI chat.completions 格式的假模型服务器。
 * 只接受 `POST /v1/chat/completions`；响应按脚本顺序出队；收到的请求原样记录供断言。
 */
export async function startFakeModel(script: FakeScript): Promise<FakeModelServer> {
  const pendingResponses: FakeScript[number][] = [...script];
  const requests: RecordedRequest[] = [];
  const server: Server = createServer((request, response) => {
    void handleRequest(request, response, pendingResponses, requests).catch(() =>
      response.destroy(),
    );
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (!isAddressInfo(address)) throw new Error('假模型服务器启动后没有拿到监听地址');

  return {
    url: `http://127.0.0.1:${String(address.port)}/v1`,
    requests,
    close: () => closeServer(server),
  };
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pendingResponses: FakeScript[number][],
  requests: RecordedRequest[],
): Promise<void> {
  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (request.method !== 'POST' || requestUrl.pathname !== CHAT_COMPLETIONS_PATH) {
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify({ error: { message: `unsupported route: ${requestUrl.pathname}` } }),
    );
    return;
  }

  const rawBody = await readRequestBody(request);
  requests.push({
    method: request.method ?? '',
    path: requestUrl.pathname,
    headers: flattenHeaders(request),
    body: parseJsonOrKeepText(rawBody),
    receivedAt: Date.now(),
  });

  const nextResponse = pendingResponses.shift();
  if (nextResponse === undefined) {
    writeJson(response, 500, {
      error: { message: SCRIPT_EXHAUSTED_MESSAGE, type: 'server_error' },
    });
    return;
  }
  if (nextResponse.delayMs !== undefined) await sleep(nextResponse.delayMs);
  if (nextResponse.kind === 'json') {
    writeJson(response, nextResponse.status, nextResponse.body, nextResponse.headers);
    return;
  }
  await writeEventStream(response, nextResponse.chunks, modelNameOf(requests.at(-1)?.body));
}

async function writeEventStream(
  response: ServerResponse,
  chunks: readonly FakeChunk[],
  modelName: string,
): Promise<void> {
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  });
  // 先把响应头发出去：Node 默认把响应头压到第一块正文才发，那样"头已到、首块不来"的脚本就模拟不出来。
  response.flushHeaders();
  const completionId = `chatcmpl-${Date.now().toString(36)}`;
  const createdAt = Math.floor(Date.now() / 1000);
  for (const chunk of chunks) {
    if (response.destroyed) return;
    if (chunk !== 'done' && 'delta' in chunk && chunk.delayMs !== undefined) {
      await sleep(chunk.delayMs);
    }
    const frame =
      chunk === 'done'
        ? { data: '[DONE]' }
        : 'raw' in chunk
          ? { data: JSON.stringify(chunk.raw) }
          : { data: JSON.stringify(completionChunk(chunk, completionId, createdAt, modelName)) };
    response.write(formatSseFrame(frame));
  }
  response.end();
}

function completionChunk(
  chunk: Exclude<FakeChunk, 'done' | { readonly raw: object }>,
  completionId: string,
  createdAt: number,
  modelName: string,
): object {
  const base = {
    id: completionId,
    object: 'chat.completion.chunk',
    created: createdAt,
    model: modelName,
  };
  if ('delta' in chunk) {
    return { ...base, choices: [{ index: 0, delta: chunk.delta, finish_reason: null }] };
  }
  if ('finish' in chunk) {
    return { ...base, choices: [{ index: 0, delta: {}, finish_reason: chunk.finish }] };
  }
  return { ...base, choices: [], usage: chunk.usage };
}

function writeJson(
  response: ServerResponse,
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
}

function readRequestBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const bodyChunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => bodyChunks.push(chunk));
    request.on('end', () => {
      resolve(Buffer.concat(bodyChunks).toString('utf8'));
    });
    request.on('error', reject);
  });
}

function parseJsonOrKeepText(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return text;
  }
}

function flattenHeaders(request: IncomingMessage): Record<string, string> {
  const flattened: Record<string, string> = {};
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    flattened[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return flattened;
}

function modelNameOf(requestBody: unknown): string {
  if (typeof requestBody !== 'object' || requestBody === null || !('model' in requestBody)) {
    return DEFAULT_MODEL_NAME;
  }
  return typeof requestBody.model === 'string' ? requestBody.model : DEFAULT_MODEL_NAME;
}

function isAddressInfo(address: string | null | AddressInfo): address is AddressInfo {
  return typeof address === 'object' && address !== null;
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise(resolve =>
    server.close(() => {
      resolve();
    }),
  );
}
