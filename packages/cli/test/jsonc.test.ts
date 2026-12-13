import { describe, expect, it } from 'vitest';

import { parseJsonc } from '../src/config/jsonc.js';
import {
  jsoncCommentsTrailingCommaAndUrl,
  jsoncMissingComma,
  jsoncOnlyComments,
  jsoncUnterminatedString,
} from './samples/invalid.js';

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);
const LINE_FEED = String.fromCharCode(10);
const CARRIAGE_RETURN_LINE_FEED = String.fromCharCode(13, 10);

describe('parseJsonc', () => {
  it('允许注释与尾逗号；字符串里长得像注释的 URL 原样保留', () => {
    const result = parseJsonc(jsoncCommentsTrailingCommaAndUrl, { path: 'config.json' });

    expect(result.issues).toEqual([]);
    expect(result.value).toEqual({
      providers: { x: { kind: 'openai-compatible', baseUrl: 'https://example.com//v1' } },
    });
  });

  it('带 BOM 的文件与 CRLF 行尾都能解析', () => {
    const crlfText = ['{', '  "tasks": { "loop": "main" },', '}', ''].join(
      CARRIAGE_RETURN_LINE_FEED,
    );

    const result = parseJsonc(`${BYTE_ORDER_MARK}${crlfText}`, { path: 'config.json' });

    expect(result.issues).toEqual([]);
    expect(result.value).toEqual({ tasks: { loop: 'main' } });
  });

  it('空文件或只有注释的文件视为没有配置（空对象），不算错误', () => {
    const empty = { value: {}, issues: [] };

    expect(parseJsonc('', { path: 'config.json' })).toEqual(empty);
    expect(parseJsonc(jsoncOnlyComments, { path: 'config.json' })).toEqual(empty);
  });

  it('语法错误：带上文件路径与出错的行列，值不再可用', () => {
    const result = parseJsonc(jsoncMissingComma, { path: '/home/me/.xiaolu-agent/config.json' });

    expect(result.value).toBeUndefined();
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.path).toBe('/home/me/.xiaolu-agent/config.json（第 4 行，第 5 列）');
    expect(result.issues[0]?.message).toContain('缺少逗号');
  });

  it('没有闭合的字符串也能指出行列', () => {
    const result = parseJsonc(jsoncUnterminatedString, { path: 'config.json' });

    expect(result.issues[0]?.message).toContain('字符串没有闭合');
    expect(result.issues[0]?.path).toContain('第 3 行');
  });

  it('语法错误连成一串时只列前 5 处，其余合并成一句提醒', () => {
    const result = parseJsonc('{ tasks: { loop: main }, models: { a: { use: x } } }', {
      path: 'config.json',
    });

    expect(result.value).toBeUndefined();
    expect(result.issues).toHaveLength(6);
    expect(result.issues[4]?.message).toMatch(/^不是合法的 JSONC/);
    expect(result.issues[5]?.message).toMatch(/^还有 \d+ 处语法错误没有逐条列出/);
  });

  it('不是对象的 JSON（数组）照样解析，交给 schema 去拒', () => {
    const result = parseJsonc(`[1, 2, ${LINE_FEED}3]`, { path: 'config.json' });

    expect(result.issues).toEqual([]);
    expect(result.value).toEqual([1, 2, 3]);
  });
});
