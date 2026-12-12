import type { Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';

import type { SseFrame } from '../src/internal/sse.js';
import { parseSseStream } from '../src/internal/sse.js';

export const LINE_FEED = String.fromCharCode(10);
export const CARRIAGE_RETURN_LINE_FEED = String.fromCharCode(13, 10);

/** 把文本编码成字节数组，方便按任意位置切开。 */
export function bytesOf(text: string): number[] {
  return [...new TextEncoder().encode(text)];
}

/** 一个依次吐出若干字节块的流，模拟网络上分块到达的字节。 */
export function streamOfByteSlices(
  ...slices: readonly (readonly number[])[]
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const slice of slices) controller.enqueue(new Uint8Array(slice));
      controller.close();
    },
  });
}

/** 响应正文；没有正文的响应直接算测试写错了。 */
export function bodyOf(response: Response): ReadableStream<Uint8Array> {
  if (response.body === null) throw new Error('响应没有正文');
  return response.body;
}

/** 把 SSE 字节流里的帧全部收集成数组。 */
export async function framesOf(body: ReadableStream<Uint8Array>): Promise<SseFrame[]> {
  const frames: SseFrame[] = [];
  await collectFrames(body, frames);
  return frames;
}

/** 一边读一边把已收到的帧记进 received；中途出错就原样抛出，已收到的帧留在数组里。 */
export async function collectFrames(
  body: ReadableStream<Uint8Array>,
  received: SseFrame[],
): Promise<void> {
  for await (const frame of parseSseStream(body)) received.push(frame);
}

export interface HttpStub {
  readonly url: string;
  close(): Promise<void>;
}

type RouteHandler = (response: ServerResponse) => void;

/** 起一个按路径分发的一次性 http 服务器，用来造假模型造不出来的边界响应。 */
export async function startHttpStub(
  routes: Readonly<Record<string, RouteHandler>>,
): Promise<HttpStub> {
  const server: Server = createServer((request, response) => {
    const route = routes[request.url ?? '/'] ?? respondNotFound;
    route(response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('测试用的 http 服务器没有拿到监听地址');
  }
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    close: () => closeServer(server),
  };
}

function respondNotFound(response: ServerResponse): void {
  response.writeHead(404);
  response.end();
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise<void>(resolve =>
    server.close(() => {
      resolve();
    }),
  );
}
