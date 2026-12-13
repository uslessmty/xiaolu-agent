import type { Stats } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';

import type { MediaSource } from '@xiaolu-agent/core';

/** 四种媒体用途；与消息部件的类型一一对应。 */
export type MediaKind = 'image' | 'video' | 'audio' | 'file';

export interface LoadedMedia {
  readonly kind: MediaKind;
  readonly mime: string;
  /** 本地文件是内联的 base64；http(s) 地址原样保留，由厂商自己去拉。 */
  readonly source: MediaSource;
  /** 只有 `file` 带：厂商的文件块要文件名。 */
  readonly name?: string;
}

/**
 * 读不进来：地址不合法、文件不存在、认不出类型、类型和用途对不上、文件太大或是空的。
 * `value` 是用户给的那个路径或地址，完整保留。
 */
export class MediaLoadError extends Error {
  readonly value: string;

  constructor(value: string, message: string) {
    super(message);
    this.value = value;
  }
}

/** 本地文件按原始字节计的读取上限。再大的文件厂商也收不了，读进来只会把内存撑爆。 */
export const MAX_LOCAL_MEDIA_BYTES = 100 * 1024 * 1024;

export interface LoadMediaOptions {
  /** 本地文件的大小上限，按原始字节计；缺省是 `MAX_LOCAL_MEDIA_BYTES`。 */
  readonly maxLocalBytes?: number;
}

const MIME_BY_EXTENSION: ReadonlyMap<string, string> = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
  ['gif', 'image/gif'],
  ['mp4', 'video/mp4'],
  ['webm', 'video/webm'],
  ['mov', 'video/quicktime'],
  ['wav', 'audio/wav'],
  ['mp3', 'audio/mpeg'],
  ['pdf', 'application/pdf'],
]);

/** 图片、视频、音频各自只收本类的 MIME；`file` 正相反，不收这三种。 */
const MEDIA_FAMILY_BY_KIND: ReadonlyMap<MediaKind, string> = new Map([
  ['image', 'image/'],
  ['video', 'video/'],
  ['audio', 'audio/'],
]);
const MEDIA_FAMILIES: readonly string[] = ['image/', 'video/', 'audio/'];
const LABEL_BY_FAMILY: ReadonlyMap<string, string> = new Map([
  ['image/', '图片'],
  ['video/', '视频'],
  ['audio/', '音频'],
]);
const LABEL_BY_KIND: ReadonlyMap<MediaKind, string> = new Map([
  ['image', '图片'],
  ['video', '视频'],
  ['audio', '音频'],
  ['file', '文件'],
]);
const SUPPORTED_TYPES =
  '图片 png / jpg / jpeg / webp / gif，视频 mp4 / webm / mov，音频 wav / mp3，文件 pdf';
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB'];
/** 报错里回显路径或地址的最大长度：data: 地址、带签名的地址可能有几千个字符。 */
const MAX_DISPLAY_LENGTH = 200;
/** 地址协议的形状：字母开头，后面是字母、数字、加号、点、短横线。 */
const URL_SCHEME_PATTERN = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/** 按扩展名推 MIME：本地路径看文件名，http(s) 地址只看路径部分（问号后面不算）。认不出返回 undefined。 */
export function inferMime(filenameOrUrl: string): string | undefined {
  const extension = extensionOf(filenameOrUrl);
  return extension === undefined ? undefined : MIME_BY_EXTENSION.get(extension);
}

/**
 * 把用户给的一个路径或地址读成媒体部件要的形状。
 * `http://` 或 `https://` 开头的不下载，地址原样交给厂商；其余当本地路径，读成 base64。
 * 读不进来时抛 `MediaLoadError`，说明里带原因，不会把请求发出去才失败。
 */
export async function loadMedia(
  value: string,
  kind: MediaKind,
  options: LoadMediaOptions = {},
): Promise<LoadedMedia> {
  const unsupportedScheme = unsupportedUrlSchemeOf(value);
  if (unsupportedScheme !== undefined) {
    throw new MediaLoadError(
      value,
      `只支持 http 和 https 地址，收到的是 ${unsupportedScheme}: ${forDisplay(value)}`,
    );
  }
  if (isHttpUrl(value)) return fromUrl(value, kind);
  return loadLocalFile(value, kind, options.maxLocalBytes ?? MAX_LOCAL_MEDIA_BYTES);
}

function fromUrl(url: string, kind: MediaKind): LoadedMedia {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    throw new MediaLoadError(url, `地址不合法：${forDisplay(url)}`);
  }

  const mime = requireMime(url, kind, pathname);
  const loaded: LoadedMedia = { kind, mime, source: { url } };
  return kind === 'file' ? { ...loaded, name: fileNameOf(pathname) } : loaded;
}

async function loadLocalFile(
  path: string,
  kind: MediaKind,
  maxLocalBytes: number,
): Promise<LoadedMedia> {
  let stats: Stats;
  try {
    stats = await stat(path);
  } catch (error) {
    throw new MediaLoadError(path, describeStatFailure(path, error));
  }
  if (!stats.isFile()) {
    throw new MediaLoadError(path, `不是文件（可能是目录）：${forDisplay(path)}`);
  }

  const mime = requireMime(path, kind, path);
  if (stats.size === 0) throw new MediaLoadError(path, `文件是空的：${forDisplay(path)}`);
  if (stats.size > maxLocalBytes) {
    throw new MediaLoadError(
      path,
      `文件太大：${forDisplay(path)} 有 ${describeBytes(stats.size)}，本地文件最多读 ${describeBytes(maxLocalBytes)}。换一个小一点的文件，或改用能公开访问的 http(s) 地址`,
    );
  }

  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    throw new MediaLoadError(path, `读不出来：${forDisplay(path)}${suffixOfErrorCode(error)}`);
  }

  const loaded: LoadedMedia = { kind, mime, source: { data: bytes.toString('base64') } };
  return kind === 'file' ? { ...loaded, name: basename(path) } : loaded;
}

/** 类型既要认得出，也要和用途对得上：拿一个 mp3 当图片，发出去必被拒，不如在这里就说清楚。 */
function requireMime(value: string, kind: MediaKind, lookupPath: string): string {
  const extension = extensionOfPath(lookupPath);
  const mime = extension === undefined ? undefined : MIME_BY_EXTENSION.get(extension);
  if (mime === undefined) {
    const detail = extension === undefined ? '没有扩展名' : `的扩展名 .${extension} 不在支持范围内`;
    throw new MediaLoadError(
      value,
      `认不出类型：${forDisplay(value)} ${detail}。支持的类型：${SUPPORTED_TYPES}`,
    );
  }

  const family = familyOf(mime);
  const expectedFamily = MEDIA_FAMILY_BY_KIND.get(kind);
  const mismatched =
    expectedFamily === undefined ? family !== undefined : family !== expectedFamily;
  if (mismatched) {
    const what =
      family === undefined ? `文件（${mime}）` : `${LABEL_BY_FAMILY.get(family) ?? ''}（${mime}）`;
    throw new MediaLoadError(
      value,
      `类型对不上：${forDisplay(value)} 是${what}，不能当${LABEL_BY_KIND.get(kind) ?? ''}读入`,
    );
  }
  return mime;
}

function extensionOf(value: string): string | undefined {
  let lookupPath = value;
  if (isHttpUrl(value)) {
    try {
      lookupPath = new URL(value).pathname;
    } catch {
      return undefined;
    }
  }
  return extensionOfPath(lookupPath);
}

/** 小写、不带点的扩展名；没有返回 undefined。 */
function extensionOfPath(lookupPath: string): string | undefined {
  const extension = extname(lookupPath);
  return extension.length > 1 ? extension.slice(1).toLowerCase() : undefined;
}

/** 地址路径的最后一段，解码后的；解码失败就用原样。 */
function fileNameOf(pathname: string): string {
  const lastSegment = pathname.slice(pathname.lastIndexOf('/') + 1);
  try {
    return decodeURIComponent(lastSegment);
  } catch {
    return lastSegment;
  }
}

function isHttpUrl(value: string): boolean {
  const lowerCased = value.toLowerCase();
  return lowerCased.startsWith('http://') || lowerCased.startsWith('https://');
}

/**
 * 用户给了"协议:"开头的地址，却不是 http 或 https（如 ftp:、file:、data:）。
 * 单个字母加冒号是 Windows 盘符（`C:\a.png`），不算。
 */
function unsupportedUrlSchemeOf(value: string): string | undefined {
  const match = URL_SCHEME_PATTERN.exec(value);
  if (match === null) return undefined;
  const scheme = match[0].slice(0, -1);
  const lowerCased = scheme.toLowerCase();
  if (lowerCased === 'http' || lowerCased === 'https') return undefined;
  if (scheme.length === 1) return undefined;
  return scheme;
}

function familyOf(mime: string): string | undefined {
  return MEDIA_FAMILIES.find(family => mime.startsWith(family));
}

function describeStatFailure(path: string, error: unknown): string {
  const code = errorCodeOf(error);
  if (code === 'ENOENT') return `找不到文件：${forDisplay(path)}`;
  if (code === 'EACCES' || code === 'EPERM') return `没有权限读取：${forDisplay(path)}`;
  if (code === 'EISDIR') return `不是文件（可能是目录）：${forDisplay(path)}`;
  return `读不出来：${forDisplay(path)}${suffixOfErrorCode(error)}`;
}

function forDisplay(value: string): string {
  return value.length > MAX_DISPLAY_LENGTH ? `${value.slice(0, MAX_DISPLAY_LENGTH)}…` : value;
}

function suffixOfErrorCode(error: unknown): string {
  const code = errorCodeOf(error);
  return code === undefined ? '' : `（${code}）`;
}

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  const { code } = error;
  return typeof code === 'string' ? code : undefined;
}

function describeBytes(bytes: number): string {
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const rounded = Math.round(value * 10) / 10;
  return `${String(rounded)} ${BYTE_UNITS[unitIndex] ?? 'B'}`;
}
