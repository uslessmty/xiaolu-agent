import { describe, expect, it } from 'vitest';

import {
  bytesOf,
  CARRIAGE_RETURN_LINE_FEED,
  framesOf,
  LINE_FEED,
  streamOfByteSlices,
} from './support.js';

const LF = LINE_FEED;
const CRLF = CARRIAGE_RETURN_LINE_FEED;

/** 把若干行用指定的行尾拼起来；结尾再补一个空行，最后一帧才会以空行收尾。 */
function sseText(lines: readonly string[], lineBreak: string = LF): string {
  return [...lines, '', ''].join(lineBreak);
}

describe('parseSseStream', () => {
  it('帧边界与字节块边界无关：一帧被切成多块、多帧挤在一块都照常切出', async () => {
    const text = sseText(['data: {"a":1}', '', 'data: {"b":2}', '', 'data: [DONE]']);
    const bytes = bytesOf(text);

    const frames = await framesOf(
      streamOfByteSlices(bytes.slice(0, 3), bytes.slice(3, 5), bytes.slice(5, 9), bytes.slice(9)),
    );

    expect(frames).toEqual([{ data: '{"a":1}' }, { data: '{"b":2}' }, { data: '[DONE]' }]);
  });

  it('跨字节块的多字节字符不被切坏', async () => {
    const bytes = bytesOf(sseText(['data: 你好，世界']));
    // "你" 占第 6–8 字节（从 0 数起），刀切在它中间。
    const frames = await framesOf(streamOfByteSlices(bytes.slice(0, 7), bytes.slice(7)));

    expect(frames).toEqual([{ data: '你好，世界' }]);
  });

  it('帧边界本身被切在两个字节块之间也能识别', async () => {
    const head = bytesOf(['data: a', ''].join(LF));
    const tail = bytesOf(['', 'data: b', '', ''].join(LF));

    const frames = await framesOf(streamOfByteSlices(head, tail));

    expect(frames).toEqual([{ data: 'a' }, { data: 'b' }]);
  });

  it('CRLF 行尾：多行 data 以换行合并，CRLF 空行是帧边界', async () => {
    const text = sseText(['data: 第一行', 'data: 第二行', '', 'data: 第三行'], CRLF);

    const frames = await framesOf(streamOfByteSlices(bytesOf(text)));

    expect(frames).toEqual([{ data: ['第一行', '第二行'].join(LF) }, { data: '第三行' }]);
  });

  it('注释行（心跳）与没有 data 行的帧不产出；event 行保留', async () => {
    const text = sseText([': ping', '', ': ping', '', 'event: message', 'data: hello']);

    const frames = await framesOf(streamOfByteSlices(bytesOf(text)));

    expect(frames).toEqual([{ event: 'message', data: 'hello' }]);
  });

  it('data: 后只去掉一个空格；[DONE] 是普通 data；结尾没有空行的残余文本也算一帧', async () => {
    const text = ['data:   两个空格', 'data:[DONE]', '', 'data: tail'].join(LF);

    const frames = await framesOf(streamOfByteSlices(bytesOf(text)));

    expect(frames).toEqual([{ data: ['  两个空格', '[DONE]'].join(LF) }, { data: 'tail' }]);
  });

  it('没有 data 行的残余文本不产出帧', async () => {
    const frames = await framesOf(streamOfByteSlices(bytesOf(': only a heartbeat')));

    expect(frames).toEqual([]);
  });

  it('字节流出错时原样抛出', async () => {
    const failure = new Error('connection reset');
    const brokenBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(failure);
      },
    });

    await expect(framesOf(brokenBody)).rejects.toBe(failure);
  });
});
