import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { inferMime, loadMedia, MAX_LOCAL_MEDIA_BYTES, MediaLoadError } from '../src/index.js';

const PNG_MAGIC_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const SAMPLE_BYTES = Buffer.from([1, 2, 3, 4, 5]);

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** 造一个临时目录，按需往里写几个样例文件。 */
function newDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'xiaolu-agent-media-'));
  temporaryDirectories.push(directory);
  return directory;
}

function putFile(directory: string, name: string, bytes: Buffer = SAMPLE_BYTES): string {
  const path = join(directory, name);
  writeFileSync(path, bytes);
  return path;
}

/** 跑 loadMedia 并接住它抛的错；没抛就让测试失败。 */
async function failureOf(
  value: string,
  kind: Parameters<typeof loadMedia>[1],
  maxLocalBytes?: number,
): Promise<MediaLoadError> {
  try {
    await loadMedia(value, kind, maxLocalBytes === undefined ? {} : { maxLocalBytes });
  } catch (error) {
    if (error instanceof MediaLoadError) return error;
    throw error;
  }
  throw new Error(`Expected loadMedia(${value}) to fail`);
}

describe('inferMime', () => {
  it.each([
    ['photo.png', 'image/png'],
    ['PHOTO.JPG', 'image/jpeg'],
    ['a.jpeg', 'image/jpeg'],
    ['a.webp', 'image/webp'],
    ['a.gif', 'image/gif'],
    ['a.mp4', 'video/mp4'],
    ['a.webm', 'video/webm'],
    ['a.mov', 'video/quicktime'],
    ['a.wav', 'audio/wav'],
    ['a.mp3', 'audio/mpeg'],
    ['a.pdf', 'application/pdf'],
    ['/Users/me/dir.with.dots/photo.png', 'image/png'],
  ])('%s → %s', (value, mime) => {
    expect(inferMime(value)).toBe(mime);
  });

  it('http(s) 地址只看路径部分：问号后面的查询串与锚点不算', () => {
    expect(inferMime('https://example.com/a/b.png?sig=abc.mp3#frag')).toBe('image/png');
    expect(inferMime('HTTPS://EXAMPLE.COM/A.JPG')).toBe('image/jpeg');
    expect(inferMime('https://example.com/photo?name=a.png')).toBeUndefined();
  });

  it.each([
    ['photo'],
    ['photo.'],
    ['photo.xyz'],
    ['photo.tar.gz'],
    ['.bashrc'],
    ['http://[bad/x.png'],
  ])('%s 认不出', value => {
    expect(inferMime(value)).toBeUndefined();
  });
});

describe('loadMedia：本地文件', () => {
  it('读成 base64；类型按扩展名推，kind 原样带回', async () => {
    const directory = newDirectory();

    expect(await loadMedia(putFile(directory, 'photo.png', PNG_MAGIC_BYTES), 'image')).toEqual({
      kind: 'image',
      mime: 'image/png',
      source: { data: 'iVBORw==' },
    });
    expect(await loadMedia(putFile(directory, 'clip.mov'), 'video')).toEqual({
      kind: 'video',
      mime: 'video/quicktime',
      source: { data: SAMPLE_BYTES.toString('base64') },
    });
    expect(await loadMedia(putFile(directory, 'sound.MP3'), 'audio')).toEqual({
      kind: 'audio',
      mime: 'audio/mpeg',
      source: { data: SAMPLE_BYTES.toString('base64') },
    });
  });

  it('file 带文件名（取路径最后一段）', async () => {
    const directory = newDirectory();
    const path = putFile(directory, '报告 v2.pdf');

    const loaded = await loadMedia(path, 'file');

    expect(loaded).toEqual({
      kind: 'file',
      mime: 'application/pdf',
      source: { data: SAMPLE_BYTES.toString('base64') },
      name: '报告 v2.pdf',
    });
  });

  it('相对路径按当前工作目录解析', async () => {
    const directory = newDirectory();
    const path = putFile(directory, 'photo.png', PNG_MAGIC_BYTES);

    const loaded = await loadMedia(relative(process.cwd(), path), 'image');

    expect(loaded.source).toEqual({ data: 'iVBORw==' });
    expect(basename(path)).toBe('photo.png');
  });

  it('找不到文件', async () => {
    const failure = await failureOf(join(newDirectory(), 'missing.png'), 'image');

    expect(failure.value).toContain('missing.png');
    expect(failure.message).toMatch(/^找不到文件：.*missing\.png$/);
  });

  it('目录不是文件', async () => {
    const directory = newDirectory();
    mkdirSync(join(directory, 'folder.png'));

    const failure = await failureOf(join(directory, 'folder.png'), 'image');

    expect(failure.message).toContain('不是文件');
  });

  it('空文件', async () => {
    const failure = await failureOf(putFile(newDirectory(), 'empty.png', Buffer.alloc(0)), 'image');

    expect(failure.message).toMatch(/^文件是空的：/);
  });

  it('没有扩展名、扩展名不认识', async () => {
    const directory = newDirectory();

    const withoutExtension = await failureOf(putFile(directory, 'photo'), 'image');
    expect(withoutExtension.message).toContain('没有扩展名');
    expect(withoutExtension.message).toContain('支持的类型');

    const unknownExtension = await failureOf(putFile(directory, 'photo.xyz'), 'image');
    expect(unknownExtension.message).toContain('扩展名 .xyz 不在支持范围内');
  });

  it('类型和用途对不上：拿 mp3 当图片、拿 png 当文件、拿 mp4 当音频', async () => {
    const directory = newDirectory();

    const audioAsImage = await failureOf(putFile(directory, 'sound.mp3'), 'image');
    expect(audioAsImage.message).toBe(
      '类型对不上：' + audioAsImage.value + ' 是音频（audio/mpeg），不能当图片读入',
    );

    const imageAsFile = await failureOf(putFile(directory, 'photo.png'), 'file');
    expect(imageAsFile.message).toContain('是图片（image/png），不能当文件读入');

    const videoAsAudio = await failureOf(putFile(directory, 'clip.mp4'), 'audio');
    expect(videoAsAudio.message).toContain('是视频（video/mp4），不能当音频读入');
  });

  it('超过大小上限就不读；上限可以调小', async () => {
    const path = putFile(newDirectory(), 'photo.png');

    const failure = await failureOf(path, 'image', 4);

    expect(failure.message).toMatch(/^文件太大：.* 有 5 B，本地文件最多读 4 B。/);
    expect(await loadMedia(path, 'image', { maxLocalBytes: 5 })).toBeDefined();
    expect(MAX_LOCAL_MEDIA_BYTES).toBe(100 * 1024 * 1024);
  });
});

describe('loadMedia：http(s) 地址', () => {
  it('不下载，地址原样带回，类型按路径推', async () => {
    const url = 'https://example.com/a/b.png?sig=abc%20def#frag';

    expect(await loadMedia(url, 'image')).toEqual({
      kind: 'image',
      mime: 'image/png',
      source: { url },
    });
    expect(await loadMedia('http://example.com/clip.mov', 'video')).toEqual({
      kind: 'video',
      mime: 'video/quicktime',
      source: { url: 'http://example.com/clip.mov' },
    });
  });

  it('file 的文件名取地址路径的最后一段并解码', async () => {
    const loaded = await loadMedia('https://example.com/docs/%E6%8A%A5%E5%91%8A.pdf?x=1', 'file');

    expect(loaded).toEqual({
      kind: 'file',
      mime: 'application/pdf',
      source: { url: 'https://example.com/docs/%E6%8A%A5%E5%91%8A.pdf?x=1' },
      name: '报告.pdf',
    });
  });

  it('地址里的文件名解码不了时用原样', async () => {
    // %E6%8A 是一个被截断的 UTF-8 序列，解不出来。
    const loaded = await loadMedia('https://example.com/docs/%E6%8A.pdf', 'file');

    expect(loaded.name).toBe('%E6%8A.pdf');
  });

  it('地址不合法', async () => {
    const failure = await failureOf('http://[bad/x.png', 'image');

    expect(failure.message).toMatch(/^地址不合法：/);
  });

  it('路径里没有扩展名、扩展名不认识', async () => {
    const withoutExtension = await failureOf('https://example.com/photo?id=1', 'image');
    expect(withoutExtension.message).toContain('没有扩展名');

    const unknownExtension = await failureOf('https://example.com/photo.tiff', 'image');
    expect(unknownExtension.message).toContain('扩展名 .tiff 不在支持范围内');
  });

  it.each([
    ['ftp://example.com/a.png', 'ftp'],
    ['file:///tmp/a.png', 'file'],
    ['data:image/png;base64,AAAA', 'data'],
    ['s3://bucket/a.png', 's3'],
  ])('%s 不是 http(s) 地址，也不当本地路径', async (value, scheme) => {
    const failure = await failureOf(value, 'image');

    expect(failure.value).toBe(value);
    expect(failure.message).toBe(`只支持 http 和 https 地址，收到的是 ${scheme}: ${value}`);
  });

  it('单个字母加冒号是 Windows 盘符，不算地址协议', async () => {
    const failure = await failureOf('C:/definitely-missing/a.png', 'image');

    expect(failure.message).toMatch(/^找不到文件：/);
  });

  it('报错里回显的地址过长时截断，但 value 字段保留完整的', async () => {
    const value = 'https://example.com/' + 'x'.repeat(300) + '.tiff';

    const failure = await failureOf(value, 'image');

    expect(failure.value).toBe(value);
    expect(failure.message).toContain('…');
    expect(failure.message).not.toContain('x'.repeat(201));
    expect(failure.message.length).toBeLessThan(320);
  });
});
