import { describe, expect, it } from 'vitest';

import type { StreamEvent } from '../src/index.js';
import { assembleMessage } from '../src/index.js';

const text = (text: string): StreamEvent => ({ type: 'text-delta', id: 'text', text });
const reasoning = (text: string): StreamEvent => ({
  type: 'reasoning-delta',
  id: 'reasoning',
  text,
});
const toolStart = (index: number, toolCallId: string, name: string): StreamEvent => ({
  type: 'tool-call-start',
  id: `tc:${String(index)}`,
  toolCallId,
  name,
});
const toolDelta = (index: number, inputDelta: string): StreamEvent => ({
  type: 'tool-call-delta',
  id: `tc:${String(index)}`,
  inputDelta,
});
const partEnd = (id: string, extra: Record<string, unknown> = {}): StreamEvent => ({
  type: 'part-end',
  id,
  ...extra,
});
const usage = (outputTokens: number): StreamEvent => ({
  type: 'usage',
  usage: { inputTokens: 12, outputTokens },
});

describe('assembleMessage', () => {
  it('文本、思考与两路 tool call 交错分片：部件按 id 首次出现的顺序排列，参数拼接后解析', () => {
    const assembled = assembleMessage([
      reasoning('先想'),
      text('先查'),
      toolStart(0, 'call_weather', 'get_weather'),
      toolStart(1, 'call_time', 'get_time'),
      toolDelta(1, '{"city":"Tokyo"}'),
      reasoning('，再想'),
      toolDelta(0, '{"city":'),
      text('天气'),
      toolDelta(0, '"Paris"}'),
      partEnd('reasoning', { signature: 'sig-1', providerMeta: { vendor: 'x' } }),
      partEnd('tc:0', { providerMeta: { finish: 'stop' } }),
      usage(340),
      { type: 'finish', reason: 'tool-calls', providerMeta: { stop: 'tool_use' } },
    ]);

    expect(assembled).toEqual({
      message: {
        role: 'assistant',
        providerMeta: { stop: 'tool_use' },
        parts: [
          {
            type: 'reasoning',
            text: '先想，再想',
            signature: 'sig-1',
            providerMeta: { vendor: 'x' },
          },
          { type: 'text', text: '先查天气' },
          {
            type: 'tool-call',
            id: 'call_weather',
            name: 'get_weather',
            input: { city: 'Paris' },
            providerMeta: { finish: 'stop' },
          },
          { type: 'tool-call', id: 'call_time', name: 'get_time', input: { city: 'Tokyo' } },
        ],
      },
      usage: { inputTokens: 12, outputTokens: 340 },
      finish: 'tool-calls',
    });
  });

  it('参数只到了半截：不抛，input 为空对象并带 parseError 与原文', () => {
    const assembled = assembleMessage([
      toolStart(0, 'call_a', 'lookup'),
      toolDelta(0, '{"key":"a"'),
      partEnd('tc:0'),
    ]);

    expect(assembled.message.parts).toEqual([
      {
        type: 'tool-call',
        id: 'call_a',
        name: 'lookup',
        input: {},
        providerMeta: { parseError: true, raw: '{"key":"a"' },
      },
    ]);
  });

  it('只有 tool-call-start、没有参数片段：同样按半截处理', () => {
    const assembled = assembleMessage([toolStart(0, 'call_a', 'lookup')]);

    expect(assembled.message.parts).toEqual([
      {
        type: 'tool-call',
        id: 'call_a',
        name: 'lookup',
        input: {},
        providerMeta: { parseError: true, raw: '' },
      },
    ]);
  });

  it('没有 tool-call-start 的参数片段、没有对应部件的 part-end、重复的 tool-call-start 都被忽略', () => {
    const assembled = assembleMessage([
      toolDelta(7, '{"orphan":true}'),
      partEnd('tc:7'),
      partEnd('text', { providerMeta: { stray: true } }),
      text('你好'),
      toolStart(0, 'call_a', 'lookup'),
      toolStart(0, 'call_a', 'lookup_again'),
      toolDelta(0, '{}'),
    ]);

    expect(assembled.message.parts).toEqual([
      { type: 'text', text: '你好', providerMeta: { stray: true } },
      { type: 'tool-call', id: 'call_a', name: 'lookup', input: {} },
    ]);
  });

  it('缺 finish 与 usage：对应字段为 undefined，消息只剩 role 与部件', () => {
    expect(assembleMessage([text('ok')])).toEqual({
      message: { role: 'assistant', parts: [{ type: 'text', text: 'ok' }] },
      usage: undefined,
      finish: undefined,
    });
  });

  it('重复的 usage 与 finish 取最后一个；空事件流得到一条没有部件的 assistant 消息', () => {
    expect(
      assembleMessage([
        usage(1),
        { type: 'finish', reason: 'length' },
        usage(2),
        { type: 'finish', reason: 'stop' },
      ]),
    ).toMatchObject({ usage: { outputTokens: 2 }, finish: 'stop' });
    expect(assembleMessage([])).toEqual({
      message: { role: 'assistant', parts: [] },
      usage: undefined,
      finish: undefined,
    });
  });

  it('同一个 id 的多个 part-end：签名取后者，providerMeta 逐次合并', () => {
    const assembled = assembleMessage([
      reasoning('想'),
      partEnd('reasoning', { signature: 'old', providerMeta: { a: 1 } }),
      partEnd('reasoning', { providerMeta: { b: 2 } }),
    ]);

    expect(assembled.message.parts).toEqual([
      { type: 'reasoning', text: '想', signature: 'old', providerMeta: { a: 1, b: 2 } },
    ]);
  });
});
