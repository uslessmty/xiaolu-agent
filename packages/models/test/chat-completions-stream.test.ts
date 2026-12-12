import type { StreamEvent } from '@xiaolu-agent/core';
import { AuthError, mergeCompat, ProviderError, RateLimitError } from '@xiaolu-agent/core';
import { describe, expect, it } from 'vitest';

import { parseChatCompletionsStream } from '../src/chat-completions/stream.js';
import { OPENAI_LIKE_COMPAT, profileOf, THINKING_TYPE_COMPAT } from './profiles.js';
import { bytesOf, LINE_FEED, streamOfByteSlices } from './support.js';

function sseText(...frames: readonly string[]): string {
  return frames.map(data => `data: ${data}${LINE_FEED}${LINE_FEED}`).join('');
}

function chunk(delta: object, finish: string | null = null): string {
  return JSON.stringify({
    id: 'chatcmpl-x',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
}

function usageChunk(usage: object, choices: readonly unknown[] = []): string {
  return JSON.stringify({
    id: 'chatcmpl-x',
    object: 'chat.completion.chunk',
    created: 1700000000,
    model: 'test-model',
    choices,
    usage,
  });
}

async function eventsOf(text: string, compat = THINKING_TYPE_COMPAT): Promise<StreamEvent[]> {
  const merged = mergeCompat(profileOf(), { kind: 'openai-compatible', compat });
  const events: StreamEvent[] = [];
  for await (const event of parseChatCompletionsStream(streamOfByteSlices(bytesOf(text)), merged)) {
    events.push(event);
  }
  return events;
}

describe('parseChatCompletionsStream', () => {
  it('文本、思考、finish、usage 各归各位；只有 role 的空帧不产出', async () => {
    const events = await eventsOf(
      sseText(
        chunk({ role: 'assistant', content: '' }),
        chunk({ reasoning_content: '先想' }),
        chunk({ content: '你好' }),
        chunk({ content: '！' }),
        chunk({}, 'stop'),
        usageChunk(
          {
            prompt_tokens: 12,
            completion_tokens: 340,
            prompt_tokens_details: { cached_tokens: 4 },
            completion_tokens_details: { reasoning_tokens: 210 },
          },
          [],
        ),
        '[DONE]',
      ),
    );

    expect(events).toEqual([
      { type: 'reasoning-delta', id: 'reasoning', text: '先想' },
      { type: 'text-delta', id: 'text', text: '你好' },
      { type: 'text-delta', id: 'text', text: '！' },
      { type: 'finish', reason: 'stop' },
      {
        type: 'usage',
        usage: { inputTokens: 12, outputTokens: 340, cacheReadTokens: 4, reasoningTokens: 210 },
      },
    ]);
  });

  it('reasoningField 缺省：忽略任何思考字段', async () => {
    const events = await eventsOf(
      sseText(chunk({ reasoning_content: '想' }), chunk({ content: '答' })),
      {},
    );

    expect(events).toEqual([
      { type: 'text-delta', id: 'text', text: '答' },
      { type: 'finish', reason: 'unknown' },
    ]);
  });

  it('usage 与 finish 挤在同一帧（智谱实测）：两者各出一个事件，厂商没给明细时省略对应字段', async () => {
    const events = await eventsOf(
      sseText(
        usageChunk({ prompt_tokens: 3, completion_tokens: 5 }, [
          { index: 0, delta: {}, finish_reason: 'length' },
        ]),
      ),
    );

    expect(events).toEqual([
      { type: 'usage', usage: { inputTokens: 3, outputTokens: 5 } },
      { type: 'finish', reason: 'length' },
    ]);
  });

  it('tool_call：按 index 分组，首次出现发 start，arguments 片段依次透传', async () => {
    const events = await eventsOf(
      sseText(
        chunk({
          tool_calls: [
            { index: 0, id: 'call_a', type: 'function', function: { name: 'f', arguments: '' } },
          ],
        }),
        chunk({
          tool_calls: [
            { index: 1, id: 'call_b', type: 'function', function: { name: 'g', arguments: '' } },
          ],
        }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: '{"x":' } }] }),
        chunk({ tool_calls: [{ index: 1, function: { arguments: '[]' } }] }),
        chunk({ tool_calls: [{ index: 0, function: { arguments: '1}' } }] }),
        chunk({}, 'tool_calls'),
        '[DONE]',
      ),
    );

    expect(events).toEqual([
      { type: 'tool-call-start', id: 'tc:0', toolCallId: 'call_a', name: 'f' },
      { type: 'tool-call-start', id: 'tc:1', toolCallId: 'call_b', name: 'g' },
      { type: 'tool-call-delta', id: 'tc:0', inputDelta: '{"x":' },
      { type: 'tool-call-delta', id: 'tc:1', inputDelta: '[]' },
      { type: 'tool-call-delta', id: 'tc:0', inputDelta: '1}' },
      { type: 'finish', reason: 'tool-calls' },
    ]);
  });

  it('缺 index 的 tool_call 按 id 分组；index 与 id 都没有按 0', async () => {
    const events = await eventsOf(
      sseText(
        chunk({
          tool_calls: [{ id: 'call_x', type: 'function', function: { name: 'f', arguments: '' } }],
        }),
        chunk({ tool_calls: [{ id: 'call_x', function: { arguments: '{}' } }] }),
        chunk({ tool_calls: [{ function: { name: 'g', arguments: '[]' } }] }),
        '[DONE]',
      ),
    );

    expect(events).toEqual([
      { type: 'tool-call-start', id: 'tc:call_x', toolCallId: 'call_x', name: 'f' },
      { type: 'tool-call-delta', id: 'tc:call_x', inputDelta: '{}' },
      { type: 'tool-call-start', id: 'tc:0', toolCallId: '', name: 'g' },
      { type: 'tool-call-delta', id: 'tc:0', inputDelta: '[]' },
    ]);
  });

  it('finish_reason 的五种映射与兜底', async () => {
    const reasons = ['stop', 'tool_calls', 'function_call', 'length', 'content_filter', 'weird'];
    for (const [index, reason] of reasons.entries()) {
      const events = await eventsOf(sseText(chunk({}, reason), '[DONE]'));
      expect(events, reason).toEqual([
        {
          type: 'finish',
          reason: ['stop', 'tool-calls', 'tool-calls', 'length', 'content-filter', 'unknown'][
            index
          ],
        },
      ]);
    }
  });

  it('流结束但没有 [DONE] 也没有 finish → 补发 finish(unknown)；见过其一就不补', async () => {
    await expect(eventsOf(sseText(chunk({ content: 'a' })))).resolves.toEqual([
      { type: 'text-delta', id: 'text', text: 'a' },
      { type: 'finish', reason: 'unknown' },
    ]);
    await expect(eventsOf(sseText(chunk({ content: 'a' }), '[DONE]'))).resolves.toEqual([
      { type: 'text-delta', id: 'text', text: 'a' },
    ]);
    await expect(eventsOf(sseText(chunk({}, 'stop')))).resolves.toEqual([
      { type: 'finish', reason: 'stop' },
    ]);
  });

  it('解析不了的帧（心跳文本）跳过并继续', async () => {
    const events = await eventsOf(
      [sseText('ping'), sseText(chunk({ content: 'ok' })), sseText('[DONE]')].join(''),
    );

    expect(events).toEqual([{ type: 'text-delta', id: 'text', text: 'ok' }]);
  });

  it('流中 error 帧 → 抛对应的规范化错误，之前的事件已产出', async () => {
    const merged = mergeCompat(profileOf(), {
      kind: 'openai-compatible',
      compat: OPENAI_LIKE_COMPAT,
    });
    const text = sseText(
      chunk({ content: '部分' }),
      JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'slow' } }),
    );
    const received: StreamEvent[] = [];

    const iterator = parseChatCompletionsStream(streamOfByteSlices(bytesOf(text)), merged);
    await expect(
      (async () => {
        for await (const event of iterator) received.push(event);
      })(),
    ).rejects.toBeInstanceOf(RateLimitError);
    expect(received).toEqual([{ type: 'text-delta', id: 'text', text: '部分' }]);

    await expect(
      eventsOf(sseText(JSON.stringify({ error: { type: 'invalid_api_key' } }))),
    ).rejects.toBeInstanceOf(AuthError);
    await expect(
      eventsOf(sseText(JSON.stringify({ error: { message: 'odd' } }))),
    ).rejects.toBeInstanceOf(ProviderError);
  });
});
