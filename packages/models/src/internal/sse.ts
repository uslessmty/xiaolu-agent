/** SSE 流里的一帧：data 必有，event 行可有。 */
export interface SseFrame {
  readonly event?: string;
  readonly data: string;
}

interface FrameBoundary {
  /** 帧文本的结束位置（不含）。 */
  readonly frameEnd: number;
  /** 下一帧的起始位置。 */
  readonly nextStart: number;
}

const CARRIAGE_RETURN = String.fromCharCode(13);
const LINE_FEED = String.fromCharCode(10);
const DATA_PREFIX = 'data:';
const EVENT_PREFIX = 'event:';

/** 空行是帧边界，三种写法：CRLF CRLF、LF LF、LF CRLF。 */
const FRAME_BOUNDARY_PATTERN = new RegExp(
  [
    CARRIAGE_RETURN + LINE_FEED + CARRIAGE_RETURN + LINE_FEED,
    LINE_FEED + LINE_FEED,
    LINE_FEED + CARRIAGE_RETURN + LINE_FEED,
  ].join('|'),
);
/** 一个边界最多 4 个字符：新字节块到了之后至少往前这么多再找，才不会漏掉跨块的边界。 */
const LONGEST_BOUNDARY_LENGTH = 4;
/** 行尾的三种写法：CRLF、CR、LF。 */
const LINE_BREAK_PATTERN = new RegExp(
  [CARRIAGE_RETURN + LINE_FEED, CARRIAGE_RETURN, LINE_FEED].join('|'),
);

/**
 * 把字节流切成 SSE 帧。只认 data: 与 event: 开头的行：多行 data 以换行合并，
 * 冒号开头的注释行（心跳）被忽略，没有 data 行的帧不产出。用流式解码，跨字节块的多字节字符不会被切坏。
 */
export async function* parseSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const decoder = new TextDecoder();
  let pending = '';
  let searchFrom = 0;
  for await (const bytes of body) {
    pending += decoder.decode(bytes, { stream: true });
    for (
      let boundary = findBoundary(pending, searchFrom);
      boundary !== undefined;
      boundary = findBoundary(pending, searchFrom)
    ) {
      const frame = parseBlock(pending.slice(0, boundary.frameEnd));
      pending = pending.slice(boundary.nextStart);
      searchFrom = 0;
      if (frame !== undefined) yield frame;
    }
    searchFrom = Math.max(0, pending.length - LONGEST_BOUNDARY_LENGTH);
  }
  const lastFrame = parseBlock(pending + decoder.decode());
  if (lastFrame !== undefined) yield lastFrame;
}

function findBoundary(text: string, searchFrom: number): FrameBoundary | undefined {
  const match = FRAME_BOUNDARY_PATTERN.exec(text.slice(searchFrom));
  if (match === null) return undefined;
  const frameEnd = searchFrom + match.index;
  return { frameEnd, nextStart: frameEnd + match[0].length };
}

function parseBlock(block: string): SseFrame | undefined {
  let event: string | undefined;
  const dataLines: string[] = [];
  for (const line of block.split(LINE_BREAK_PATTERN)) {
    if (line.startsWith(DATA_PREFIX)) {
      dataLines.push(stripOneLeadingSpace(line.slice(DATA_PREFIX.length)));
    } else if (line.startsWith(EVENT_PREFIX)) {
      event = stripOneLeadingSpace(line.slice(EVENT_PREFIX.length));
    }
  }
  if (dataLines.length === 0) return undefined;
  const data = dataLines.join(LINE_FEED);
  return event === undefined ? { data } : { event, data };
}

function stripOneLeadingSpace(text: string): string {
  return text.startsWith(' ') ? text.slice(1) : text;
}
