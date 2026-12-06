export interface SseFrame {
  readonly event?: string;
  readonly data: string;
}

export function formatSseFrame(frame: SseFrame): string {
  const eventLine = frame.event === undefined ? '' : `event: ${frame.event}\n`;
  return `${eventLine}data: ${frame.data}\n\n`;
}

/** 把字节流切成 SSE 帧；空行是帧边界，一个帧内可有多行 data。 */
export async function* parseSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const textDecoder = new TextDecoder();
  let pendingText = '';
  for await (const bytes of body) {
    pendingText += textDecoder.decode(bytes, { stream: true }).replace(/\r\n/g, '\n');
    let frameBoundary = pendingText.indexOf('\n\n');
    while (frameBoundary !== -1) {
      yield parseSseBlock(pendingText.slice(0, frameBoundary));
      pendingText = pendingText.slice(frameBoundary + 2);
      frameBoundary = pendingText.indexOf('\n\n');
    }
  }
  pendingText += textDecoder.decode();
  if (pendingText.trim().length > 0) yield parseSseBlock(pendingText);
}

function parseSseBlock(block: string): SseFrame {
  let event: string | undefined;
  const dataLines: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice('event:'.length).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice('data:'.length).trimStart());
  }
  return { ...(event === undefined ? {} : { event }), data: dataLines.join('\n') };
}
