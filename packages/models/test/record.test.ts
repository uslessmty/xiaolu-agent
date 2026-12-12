import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

import type {
  ModelProfile,
  ModelRequest,
  Part,
  ProviderConfig,
  StreamEvent,
} from '@xiaolu-agent/core';
import { assembleMessage } from '@xiaolu-agent/core';
import { describe, expect, it } from 'vitest';

import {
  buildChatCompletionsRequest,
  createOpenAiCompatibleProvider,
} from '../src/openai-compatible/index.js';
import { builtinConfig } from '../src/registry/data.js';

/**
 * 向真实厂商发请求，把响应原文录成 fixture。平时与 CI 都不跑，只有显式设置 XIAOLU_AGENT_RECORD=1 才运行；
 * key 只从环境变量读，不进请求体、不进任何落盘文件、不打印。
 * 录出来的 expected.json 带 reviewed: false，要人工对照原始流确认后才能改成 true。
 */

const RECORD_SWITCH_ENV = 'XIAOLU_AGENT_RECORD';
const PROVIDER = 'zhipuai-coding-plan';
const MODEL = 'glm-5.4';
/** 回放时的占位凭证：回放不联网，只是适配器发请求前要求有 key。 */
const REPLAY_KEY_ENV = 'XIAOLU_AGENT_REPLAY_KEY';
const FIXTURES_DIR = fileURLToPath(new URL('./fixtures/', import.meta.url));
const REQUEST_TIMEOUT_MS = 150_000;

interface RecordingTarget {
  readonly directory: string;
  /** 录制时才构造输入：样本图片与 PDF 的构建依赖本文件后面声明的函数与常量。 */
  readonly buildInput: () => ModelRequest;
}

const INTRODUCE_PROMPT = '用一句话介绍你自己';

const targets: readonly RecordingTarget[] = [
  {
    directory: `${PROVIDER}--${MODEL}--effort-low`,
    buildInput: () => textRequest(INTRODUCE_PROMPT, 'low'),
  },
  {
    directory: `${PROVIDER}--${MODEL}--effort-high`,
    buildInput: () => textRequest(INTRODUCE_PROMPT, 'high'),
  },
  { directory: `${PROVIDER}--${MODEL}--image`, buildInput: imageRequest },
  { directory: `${PROVIDER}--${MODEL}--file`, buildInput: fileRequest },
];

describe.skipIf(process.env[RECORD_SWITCH_ENV] !== '1')('录制真实厂商响应', () => {
  it.each(targets)('$directory', async target => record(target), REQUEST_TIMEOUT_MS * 2);
});

async function record(target: RecordingTarget): Promise<void> {
  const providerConfig = builtinConfig.config.providers?.[PROVIDER];
  const profile = providerConfig?.models?.find(model => model.id === MODEL);
  const compat = providerConfig?.compat;
  const apiKey = process.env[providerConfig?.apiKeyEnv ?? ''];
  if (providerConfig === undefined || profile === undefined || compat === undefined) {
    throw new Error(`内置注册表里没有 ${PROVIDER} / ${MODEL} 的完整配置`);
  }
  if (providerConfig.apiKeyEnv === undefined || apiKey === undefined || apiKey.length === 0) {
    throw new Error(`环境变量 ${providerConfig.apiKeyEnv ?? '<apiKeyEnv>'} 没有设置`);
  }

  // 1. 用适配器的请求映射生成请求体，录下来的 request.json 与回放时的映射结果才可比。
  const input = target.buildInput();
  const requestBody = await buildChatCompletionsRequest(input, { profile, compat });

  // 2. 用裸 fetch 发请求：录制不经适配器，适配器的 bug 才不会被固化成标准答案。
  const response = await fetch(`${providerConfig.baseUrl ?? ''}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const responseBytes = new Uint8Array(await response.arrayBuffer());
  const responseText = new TextDecoder().decode(responseBytes);
  expect(
    response.status,
    `厂商返回 HTTP ${String(response.status)}：${responseText.slice(0, 500)}`,
  ).toBe(200);

  // 3. 用适配器回放录下来的原始字节，得到事件序列与组装结果。
  const events = await replay(responseBytes, input, profile, compat);
  const assembled = assembleMessage(events);

  const directory = join(FIXTURES_DIR, target.directory);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'request.json'), `${JSON.stringify(requestBody, null, 2)}\n`);
  writeFileSync(join(directory, 'stream.sse'), Buffer.from(responseBytes));
  writeFileSync(
    join(directory, 'expected.json'),
    `${JSON.stringify(
      {
        recorded: {
          provider: PROVIDER,
          model: MODEL,
          at: new Date().toISOString().slice(0, 10),
          source: 'recorded',
          reviewed: false,
        },
        profile,
        compat,
        input,
        events,
        assembled,
      },
      null,
      2,
    )}\n`,
  );

  // 4. 打印摘要供人工审：这里只有模型输出与用量，不含凭证。
  const reasoning = events
    .filter(
      (event): event is Extract<StreamEvent, { type: 'reasoning-delta' }> =>
        event.type === 'reasoning-delta',
    )
    .map(event => event.text)
    .join('');
  console.log(
    [
      '',
      `==== ${target.directory} ====`,
      `HTTP ${String(response.status)}，${String(responseBytes.length)} 字节，${String(frameCountOf(responseText))} 帧`,
      `文本（${String(assembled.message.parts.filter(part => part.type === 'text').length)} 个部件）：${textOf(assembled.message.parts)}`,
      `思考：${String(reasoning.length)} 字；开头「${reasoning.slice(0, 80)}」`,
      `工具调用：${String(assembled.message.parts.filter(part => part.type === 'tool-call').length)} 个`,
      `usage：${JSON.stringify(assembled.usage)}；finish：${String(assembled.finish)}`,
    ].join('\n'),
  );
}

/** 把录下来的原始字节当成响应体，走一遍适配器。 */
async function replay(
  responseBytes: Uint8Array,
  input: ModelRequest,
  profile: ModelProfile,
  compat: ProviderConfig['compat'],
): Promise<StreamEvent[]> {
  process.env[REPLAY_KEY_ENV] = 'replay-placeholder';
  try {
    const provider = createOpenAiCompatibleProvider({
      id: PROVIDER,
      baseUrl: 'http://replay.invalid/v1',
      apiKeyEnv: REPLAY_KEY_ENV,
      ...(compat === undefined ? {} : { compat }),
      profiles: new Map([[MODEL, profile]]),
      fetch: () =>
        Promise.resolve(
          new Response(responseBytes, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          }),
        ),
    });
    const events: StreamEvent[] = [];
    for await (const event of provider.stream(input, { model: MODEL })) events.push(event);
    return events;
  } finally {
    Reflect.deleteProperty(process.env, REPLAY_KEY_ENV);
  }
}

function frameCountOf(responseText: string): number {
  return responseText.split('data:').length - 1;
}

function textOf(parts: readonly Part[]): string {
  return parts
    .filter((part): part is Extract<Part, { type: 'text' }> => part.type === 'text')
    .map(part => part.text)
    .join('');
}

function textRequest(text: string, effort: 'low' | 'high'): ModelRequest {
  return {
    messages: [{ role: 'user', parts: [{ type: 'text', text }] }],
    params: { reasoning: { effort } },
  };
}

function imageRequest(): ModelRequest {
  return {
    messages: [
      {
        role: 'user',
        parts: [
          { type: 'image', mime: 'image/png', source: { data: redCirclePng().toString('base64') } },
          { type: 'text', text: '这张图片里有什么？请用一句话回答，并说出它的颜色。' },
        ],
      },
    ],
  };
}

function fileRequest(): ModelRequest {
  return {
    messages: [
      {
        role: 'user',
        parts: [
          {
            type: 'file',
            mime: 'application/pdf',
            source: { data: twoPagePdf().toString('base64') },
            name: 'two-pages.pdf',
          },
          { type: 'text', text: '这份 PDF 的两页各写了一句话，请分别原样说出。' },
        ],
      },
    ],
  };
}

const IMAGE_SIZE = 64;
const CIRCLE_RADIUS = 20;
const CIRCLE_CENTER = IMAGE_SIZE / 2;

/** 白底、正中一个红色实心圆的 PNG：答案应当提到圆与红色，便于人工核对模型是否真的看到了图。 */
function redCirclePng(): Buffer {
  const raw = Buffer.alloc((IMAGE_SIZE * 3 + 1) * IMAGE_SIZE);
  for (let y = 0; y < IMAGE_SIZE; y += 1) {
    const rowStart = y * (IMAGE_SIZE * 3 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < IMAGE_SIZE; x += 1) {
      const offsetX = x - CIRCLE_CENTER;
      const offsetY = y - CIRCLE_CENTER;
      const insideCircle = offsetX * offsetX + offsetY * offsetY <= CIRCLE_RADIUS * CIRCLE_RADIUS;
      const pixelStart = rowStart + 1 + x * 3;
      raw[pixelStart] = insideCircle ? 220 : 255;
      raw[pixelStart + 1] = insideCircle ? 30 : 255;
      raw[pixelStart + 2] = insideCircle ? 30 : 255;
    }
  }
  const imageHeader = Buffer.alloc(13);
  imageHeader.writeUInt32BE(IMAGE_SIZE, 0);
  imageHeader.writeUInt32BE(IMAGE_SIZE, 4);
  imageHeader[8] = 8;
  imageHeader[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', imageHeader),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, checksum]);
}

function crc32(bytes: Uint8Array): number {
  const table = buildCrcTable();
  let crc = -1;
  for (const byte of bytes) crc = (table[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function buildCrcTable(): Int32Array {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value;
  }
  return table;
}

const PDF_PAGE_ONE = 'BT /F1 20 Tf 30 100 Td (Page one says: xiaolu agent recording.) Tj ET';
const PDF_PAGE_TWO = 'BT /F1 20 Tf 30 100 Td (Page two says: PDF file input works.) Tj ET';

/** 两页、各写一句话、带正确 xref 表的最小 PDF。 */
function twoPagePdf(): Buffer {
  const pageTemplate =
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents {} /Resources << /Font << /F1 7 0 R >> >> >>';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    pageTemplate.replace('{}', '5 0 R'),
    pageTemplate.replace('{}', '6 0 R'),
    `<< /Length ${String(PDF_PAGE_ONE.length)} >>\nstream\n${PDF_PAGE_ONE}\nendstream`,
    `<< /Length ${String(PDF_PAGE_TWO.length)} >>\nstream\n${PDF_PAGE_TWO}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let output = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets[index] = Buffer.byteLength(output);
    output += `${String(index + 1)} 0 obj\n${object}\nendobj\n`;
  });
  const crossReferencePosition = Buffer.byteLength(output);
  output += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  for (const offset of offsets) output += `${String(offset).padStart(10, '0')} 00000 n \n`;
  output += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(crossReferencePosition)}\n%%EOF\n`;
  return Buffer.from(output, 'latin1');
}
