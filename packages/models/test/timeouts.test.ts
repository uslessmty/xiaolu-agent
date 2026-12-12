import { CancelledError, TimeoutError } from '@xiaolu-agent/core';
import type { FakeModelServer, FakeScript } from '@xiaolu-agent/fake-model';
import { startFakeModel } from '@xiaolu-agent/fake-model';
import { afterEach, describe, expect, it } from 'vitest';

import type { StreamTimeouts } from '../src/internal/http.js';
import { DEFAULT_STREAM_TIMEOUTS, postStream } from '../src/internal/http.js';
import type { SseFrame } from '../src/internal/sse.js';
import { parseSseStream } from '../src/internal/sse.js';
import { bodyOf, collectFrames, framesOf } from './support.js';

/** 足够宽松、正常流永远碰不到的超时。 */
const relaxedTimeouts: StreamTimeouts = { firstByteMs: 5_000, idleMs: 5_000 };

const openServers: FakeModelServer[] = [];

afterEach(async () => {
  await Promise.all(openServers.splice(0).map(server => server.close()));
});

describe('postStream 的两段超时', () => {
  it('默认值：首块正文之前 90 秒，之后块间空闲 60 秒', () => {
    expect(DEFAULT_STREAM_TIMEOUTS).toEqual({ firstByteMs: 90_000, idleMs: 60_000 });
  });

  it('首块正文之前超时：连响应头都没来', async () => {
    const server = await startScriptedServer([
      { kind: 'json', status: 500, body: { error: { message: 'later' } }, delayMs: 300 },
    ]);

    await expect(
      postStream(chatCompletionUrl(server), chatCompletionInit(), {
        timeouts: { firstByteMs: 100 },
      }),
    ).rejects.toBeInstanceOf(TimeoutError);
  });

  it('首块正文之前超时：响应头已到、首块迟迟不来', async () => {
    const server = await startScriptedServer([
      { kind: 'stream', chunks: [{ delta: { content: 'a' }, delayMs: 300 }, 'done'] },
    ]);

    const response = await postStream(chatCompletionUrl(server), chatCompletionInit(), {
      timeouts: { firstByteMs: 100 },
    });

    await expect(framesOf(bodyOf(response))).rejects.toBeInstanceOf(TimeoutError);
  });

  it('首块之后的空闲超时', async () => {
    const server = await startScriptedServer([
      {
        kind: 'stream',
        chunks: [{ delta: { content: 'a' } }, { delta: { content: 'b' }, delayMs: 300 }, 'done'],
      },
    ]);
    const received: SseFrame[] = [];

    const response = await postStream(chatCompletionUrl(server), chatCompletionInit(), {
      timeouts: { idleMs: 100 },
    });

    await expect(collectFrames(bodyOf(response), received)).rejects.toBeInstanceOf(TimeoutError);
    expect(received).toHaveLength(1);
  });

  it('调用方取消：抛 CancelledError，取消前收到的帧可读', async () => {
    const server = await startScriptedServer([
      {
        kind: 'stream',
        chunks: [{ delta: { content: 'a' } }, { delta: { content: 'b' }, delayMs: 300 }, 'done'],
      },
    ]);
    const caller = new AbortController();
    const received: SseFrame[] = [];

    const response = await postStream(
      chatCompletionUrl(server),
      { ...chatCompletionInit(), signal: caller.signal },
      { timeouts: relaxedTimeouts },
    );

    await expect(
      (async () => {
        for await (const frame of parseSseStream(bodyOf(response))) {
          received.push(frame);
          if (received.length === 1) caller.abort();
        }
      })(),
    ).rejects.toBeInstanceOf(CancelledError);
    expect(received).toHaveLength(1);
  });

  it('正常流不受计时器影响：状态码、响应头与正文都原样可用', async () => {
    const server = await startScriptedServer([
      {
        kind: 'stream',
        chunks: [{ delta: { content: 'a' } }, { delta: { content: 'b' } }, 'done'],
      },
    ]);

    const response = await postStream(chatCompletionUrl(server), chatCompletionInit(), {
      timeouts: relaxedTimeouts,
    });
    const frames = await framesOf(bodyOf(response));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(frames).toHaveLength(3);
    expect(frames.at(-1)?.data).toBe('[DONE]');
  });
});

async function startScriptedServer(script: FakeScript): Promise<FakeModelServer> {
  const server = await startFakeModel(script);
  openServers.push(server);
  return server;
}

function chatCompletionUrl(server: FakeModelServer): string {
  return `${server.url}/chat/completions`;
}

function chatCompletionInit(): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  };
}
