import type { ChildProcess } from 'node:child_process';
import { spawn } from 'node:child_process';

import type { HarnessError, HarnessErrorOptions } from '@xiaolu-agent/core';
import {
  AuthError,
  ContextOverflowError,
  InvalidRequestError,
  NetworkError,
  OverloadedError,
  ProviderError,
  RateLimitError,
  TimeoutError,
} from '@xiaolu-agent/core';
import type { FakeModelServer, FakeScript } from '@xiaolu-agent/fake-model';
import { startFakeModel } from '@xiaolu-agent/fake-model';
import { afterEach, describe, expect, it } from 'vitest';

import {
  mapHttpError,
  mapStreamError,
  MAX_ERROR_BODY_LENGTH,
  retryAfterMs,
} from '../src/internal/errors.js';
import { postStream } from '../src/internal/http.js';
import type { SseFrame } from '../src/internal/sse.js';
import type { HttpStub } from './support.js';
import { bodyOf, collectFrames, LINE_FEED, startHttpStub } from './support.js';

type HarnessErrorClass = new (message: string, options?: HarnessErrorOptions) => HarnessError;

const httpStatusTable: readonly (readonly [number, HarnessErrorClass])[] = [
  [401, AuthError],
  [403, AuthError],
  [408, TimeoutError],
  [504, TimeoutError],
  [502, OverloadedError],
  [503, OverloadedError],
  [529, OverloadedError],
  [404, InvalidRequestError],
  [422, InvalidRequestError],
  [500, ProviderError],
  [501, ProviderError],
  [413, ContextOverflowError],
];

const streamErrorTable: readonly (readonly [unknown, HarnessErrorClass])[] = [
  [{ error: { type: 'tokens', code: 'rate_limit_exceeded' } }, RateLimitError],
  [{ error: { code: 'insufficient_quota' } }, AuthError],
  [{ error: { type: 'overloaded_error' } }, OverloadedError],
  [{ error: { code: 'context_length_exceeded' } }, ContextOverflowError],
  [{ error: { type: 'invalid_request_error' } }, InvalidRequestError],
  [{ error: { code: 'server_error' } }, ProviderError],
  [{ error: { message: 'something odd' } }, ProviderError],
  ['not even an object', ProviderError],
];

/** 智谱对超长输入的实测报文：错误码 1261，说明是英文。 */
const zhipuTooLongBody = JSON.stringify({
  error: { code: '1261', message: 'Prompt exceeds max length' },
});

const openServers: FakeModelServer[] = [];
const openStubs: HttpStub[] = [];

afterEach(async () => {
  await Promise.all(openServers.splice(0).map(server => server.close()));
  await Promise.all(openStubs.splice(0).map(stub => stub.close()));
});

describe('mapHttpError', () => {
  it.each(httpStatusTable)('HTTP %i 按状态映射，状态码原样带走', (status, HarnessErrorClass) => {
    const error = mapHttpError(status, '');

    expect(error).toBeInstanceOf(HarnessErrorClass);
    expect(error.status).toBe(status);
  });

  it('429：retry-after 是整数秒就换算成毫秒；头缺失或看不懂就不带 retryAfter', () => {
    const withSeconds = mapHttpError(429, '', new Headers({ 'retry-after': '1' }));
    const withoutHeader = mapHttpError(429, '');
    const unreadable = mapHttpError(429, '', new Headers({ 'retry-after': 'soon' }));

    expect(withSeconds).toBeInstanceOf(RateLimitError);
    expect(withSeconds).toHaveProperty('retryAfter', 1000);
    expect(withoutHeader).toBeInstanceOf(RateLimitError);
    expect(withoutHeader).not.toHaveProperty('retryAfter');
    expect(unreadable).not.toHaveProperty('retryAfter');
  });

  it('retry-after 是 HTTP 日期时按距 now 的差值算，已过去的算 0', () => {
    const now = Date.UTC(2026, 11, 12, 12, 0, 0);
    const threeSecondsLater = new Date(now + 3_000).toUTCString();
    const aMinuteAgo = new Date(now - 60_000).toUTCString();

    expect(retryAfterMs(new Headers({ 'retry-after': threeSecondsLater }), now)).toBe(3000);
    expect(retryAfterMs(new Headers({ 'retry-after': aMinuteAgo }), now)).toBe(0);
    expect(retryAfterMs(new Headers(), now)).toBeUndefined();
  });

  it('400：报文提到上下文超限、或错误码是 1261 → 上下文超限；其他 → 无效请求', () => {
    const withCode = JSON.stringify({
      error: { code: 'context_length_exceeded', message: 'too long' },
    });

    expect(mapHttpError(400, zhipuTooLongBody)).toBeInstanceOf(ContextOverflowError);
    expect(mapHttpError(400, withCode)).toBeInstanceOf(ContextOverflowError);
    expect(mapHttpError(400, 'your request exceeds the maximum context window')).toBeInstanceOf(
      ContextOverflowError,
    );
    expect(mapHttpError(400, '输入超过上下文长度')).toBeInstanceOf(ContextOverflowError);
    expect(
      mapHttpError(400, JSON.stringify({ error: { message: 'bad tool schema' } })),
    ).toBeInstanceOf(InvalidRequestError);
  });

  it('错误体是 JSON 就把对象留在 raw 里；不是 JSON（HTML 页）就截断后留字符串，状态照常映射', () => {
    const htmlBody = `<html>${'x'.repeat(MAX_ERROR_BODY_LENGTH)}</html>`;

    const fromJson = mapHttpError(401, JSON.stringify({ error: { message: 'bad key' } }));
    const fromHtml = mapHttpError(500, htmlBody);

    expect(fromJson.raw).toEqual({ error: { message: 'bad key' } });
    expect(fromHtml).toBeInstanceOf(ProviderError);
    expect(fromHtml.raw).toBe(htmlBody.slice(0, MAX_ERROR_BODY_LENGTH));
    expect(mapHttpError(502, htmlBody)).toBeInstanceOf(OverloadedError);
  });

  it('message 用厂商给的说明，没有就按状态码兜底', () => {
    const fromJson = mapHttpError(401, JSON.stringify({ error: { message: 'bad key' } }));

    expect(fromJson.message).toBe('bad key');
    expect(mapHttpError(503, '<html>busy</html>').message).toBe('厂商返回 HTTP 503');
  });
});

describe('mapStreamError', () => {
  it.each(streamErrorTable)('%j 归到对应的规范化错误', (payload, HarnessErrorClass) => {
    expect(mapStreamError(payload)).toBeInstanceOf(HarnessErrorClass);
  });

  it('名称对不上时按 error.status 走 HTTP 表；名称不区分大小写', () => {
    expect(mapStreamError({ error: { status: 401, message: 'nope' } })).toBeInstanceOf(AuthError);
    expect(mapStreamError({ error: { status: 429, message: 'slow down' } })).toBeInstanceOf(
      RateLimitError,
    );
    expect(mapStreamError({ error: { type: 'RATE_LIMIT_EXCEEDED' } })).toBeInstanceOf(
      RateLimitError,
    );
  });
});

describe('postStream', () => {
  it('非 2xx：读错误体并抛对应的规范化错误', async () => {
    const server = await startScriptedServer([
      { kind: 'json', status: 401, body: { error: { message: 'bad key' } } },
      {
        kind: 'json',
        status: 429,
        headers: { 'retry-after': '1' },
        body: { error: { message: 'slow down' } },
      },
    ]);

    await expect(postStream(chatCompletionUrl(server), chatCompletionInit())).rejects.toMatchObject(
      {
        kind: 'auth',
        status: 401,
        raw: { error: { message: 'bad key' } },
      },
    );
    await expect(postStream(chatCompletionUrl(server), chatCompletionInit())).rejects.toMatchObject(
      {
        kind: 'rate-limit',
        retryAfter: 1000,
      },
    );
  });

  it('错误体没有 content-type 也照常按 JSON 解析（智谱超长输入的实测形状）', async () => {
    const stub = await startTrackedStub({
      '/too-long': response => {
        response.writeHead(400);
        response.end(zhipuTooLongBody);
      },
    });

    await expect(postStream(`${stub.url}/too-long`, {})).rejects.toBeInstanceOf(
      ContextOverflowError,
    );
  });

  it('超过上限的错误体只读前一段', async () => {
    const stub = await startTrackedStub({
      '/big-html': response => {
        response.writeHead(500, { 'content-type': 'text/html' });
        response.end(`<html>${'x'.repeat(MAX_ERROR_BODY_LENGTH + 500)}</html>`);
      },
    });

    const caught: unknown = await postStream(`${stub.url}/big-html`, {}).then(
      () => undefined,
      (error: unknown) => error,
    );

    if (!(caught instanceof ProviderError))
      throw new Error(`预期 ProviderError，实际 ${String(caught)}`);
    expect(caught.raw).toHaveLength(MAX_ERROR_BODY_LENGTH);
  });

  it('流中途断开 → 网络错误；断开前收到的帧可读', async () => {
    const firstFrame = ['data: ' + JSON.stringify({ content: 'a' }), '', ''].join(LINE_FEED);
    const stub = await startTrackedStub({
      '/cut': response => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.flushHeaders();
        response.write(firstFrame);
        setTimeout(() => response.destroy(), 50);
      },
    });
    const received: SseFrame[] = [];

    const response = await postStream(`${stub.url}/cut`, {});

    await expect(collectFrames(bodyOf(response), received)).rejects.toBeInstanceOf(NetworkError);
    expect(received).toEqual([{ data: JSON.stringify({ content: 'a' }) }]);
  });
});

/** 一个不通的代理地址：本机 9 号端口没有人监听。 */
const deadProxy = 'http://127.0.0.1:9';
/** 会让 Node 走代理的环境变量名，大小写都算。 */
const proxySettingName = /^(http_proxy|https_proxy|all_proxy|no_proxy|node_use_env_proxy)$/i;

describe('Node 的代理开关（复现用例）', () => {
  it('设了 HTTP_PROXY 且开关打开：请求被送进代理，代理不通就失败', async () => {
    const server = await startScriptedServer([{ kind: 'json', status: 200, body: { ok: true } }]);

    const reachedServer = await fetchInChildProcess(chatCompletionUrl(server), {
      HTTP_PROXY: deadProxy,
      NODE_USE_ENV_PROXY: '1',
    });

    expect(reachedServer).toBe(false);
    expect(server.requests).toHaveLength(0);
  }, 15_000);

  it('设了 HTTP_PROXY 但开关没开：不经过代理，照常连上', async () => {
    const server = await startScriptedServer([{ kind: 'json', status: 200, body: { ok: true } }]);

    expect(await fetchInChildProcess(chatCompletionUrl(server), { HTTP_PROXY: deadProxy })).toBe(
      true,
    );
    expect(server.requests).toHaveLength(1);
  }, 15_000);

  it('开关只在进程启动时读取：进程内再设无效', async () => {
    const server = await startScriptedServer([{ kind: 'json', status: 200, body: { ok: true } }]);

    expect(
      await fetchInChildProcess(
        chatCompletionUrl(server),
        { HTTP_PROXY: deadProxy },
        'set-in-process',
      ),
    ).toBe(true);
  }, 15_000);

  it('NO_PROXY 里的地址不走代理', async () => {
    const server = await startScriptedServer([{ kind: 'json', status: 200, body: { ok: true } }]);

    expect(
      await fetchInChildProcess(chatCompletionUrl(server), {
        HTTP_PROXY: deadProxy,
        NODE_USE_ENV_PROXY: '1',
        NO_PROXY: '127.0.0.1',
      }),
    ).toBe(true);
  }, 15_000);
});

/** 子进程里跑的探测脚本：打印一行 JSON 说明请求成功与否。开关只在启动时读，所以必须另起进程。 */
const childProbeScript = `
if (process.argv[2] === 'set-in-process') process.env.NODE_USE_ENV_PROXY = '1';
try {
  const response = await fetch(process.argv[1], {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(8000),
  });
  await response.text();
  console.log(JSON.stringify({ ok: response.ok }));
} catch {
  console.log(JSON.stringify({ ok: false }));
}
`;

async function fetchInChildProcess(
  url: string,
  proxySettings: Readonly<Record<string, string>>,
  mode = 'read-at-startup',
): Promise<boolean> {
  const child: ChildProcess = spawn(
    process.execPath,
    ['--input-type=module', '-e', childProbeScript, url, mode],
    { env: { ...environmentWithoutProxySettings(), ...proxySettings } },
  );
  if (child.stdout === null) throw new Error('子进程没有 stdout 管道');
  const outputChunks: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => {
    outputChunks.push(chunk);
  });
  const exitCode = await new Promise<number | null>(resolve => child.on('close', resolve));
  if (exitCode !== 0) throw new Error(`子进程以 ${String(exitCode)} 退出`);
  const output: unknown = JSON.parse(Buffer.concat(outputChunks).toString('utf8'));
  if (typeof output !== 'object' || output === null || !('ok' in output)) {
    throw new Error('子进程没有打印预期的结果');
  }
  return output.ok === true;
}

function environmentWithoutProxySettings(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !proxySettingName.test(name)) environment[name] = value;
  }
  return environment;
}

async function startScriptedServer(script: FakeScript): Promise<FakeModelServer> {
  const server = await startFakeModel(script);
  openServers.push(server);
  return server;
}

async function startTrackedStub(routes: Parameters<typeof startHttpStub>[0]): Promise<HttpStub> {
  const stub = await startHttpStub(routes);
  openStubs.push(stub);
  return stub;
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
