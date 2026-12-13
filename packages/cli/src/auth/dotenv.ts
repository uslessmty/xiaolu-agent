import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import type { ConfigIssue } from '@xiaolu-agent/core';

import type { UserDirectoryOptions } from '../config/discover.js';
import { userDirectory } from '../config/discover.js';

const DOTENV_FILE_NAME = '.env';
/** `.env` 只许文件主人读写。 */
const OWNER_ONLY_MODE = 0o600;
/** `.xiaolu-agent` 目录不存在时按这个权限创建：只有主人能进来。 */
const OWNER_ONLY_DIRECTORY_MODE = 0o700;
/** group 与 other 的任何一位权限被打开，都算权限过宽。 */
const GROUP_OR_OTHER_MASK = 0o077;
const ALL_PERMISSION_BITS = 0o777;
/** 没有 POSIX 权限位的平台：不检查，也不收紧。 */
const PLATFORM_WITHOUT_POSIX_PERMISSIONS = 'win32';

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);
const TAB = String.fromCharCode(9);
const LINE_FEED = String.fromCharCode(10);
const CARRIAGE_RETURN = String.fromCharCode(13);
const CARRIAGE_RETURN_LINE_FEED = CARRIAGE_RETURN + LINE_FEED;
const SPACE = ' ';
const HASH = '#';
const EQUALS_SIGN = '=';
const SINGLE_QUOTE = String.fromCharCode(39);
const DOUBLE_QUOTE = String.fromCharCode(34);
const BACKSLASH = String.fromCharCode(92);
const EXPORT_KEYWORD = 'export';
/** 不加引号也安全的值：常见的 API key、token、base64 串都落在这个范围里。 */
const PLAIN_VALUE_PATTERN = /^[A-Za-z0-9_.:@/+=~-]+$/;

export type DotenvRejectionReason = 'permissions' | 'syntax';

/** `.env` 文件在，但不能加载：权限过宽，或者有读不懂的行。这时文件里的值一个都不取。 */
export class DotenvRejectedError extends Error {
  readonly reason: DotenvRejectionReason;
  readonly issues: readonly ConfigIssue[];

  constructor(reason: DotenvRejectionReason, issues: readonly ConfigIssue[]) {
    super(issues.map(issue => issue.message).join('；'));
    this.reason = reason;
    this.issues = issues;
  }
}

export interface DotenvFileOptions {
  /** 文件所在进程的平台；`win32` 不看也不改权限位。 */
  readonly platform: NodeJS.Platform;
}

export interface DotenvContext {
  /** 文件路径，出现在问题说明里。 */
  readonly path: string;
}

export interface DotenvParseResult {
  /** 解析出的键值。只要有一行有问题就是空对象：读不懂的文件不取值。 */
  readonly values: Readonly<Record<string, string>>;
  readonly issues: readonly ConfigIssue[];
}

/** `.env` 的路径：`${XIAOLU_AGENT_HOME ?? homeDir}/.xiaolu-agent/.env`。 */
export function dotenvPath(options: UserDirectoryOptions): string {
  return join(userDirectory(options), DOTENV_FILE_NAME);
}

/**
 * 解析 `.env` 文本。每行是 `KEY=VALUE`，可以带 `export ` 前缀；值可以不加引号，也可以用单引号或双引号包起来。
 * 单引号里的内容原样保留；双引号里只认两种转义（反斜杠加双引号是双引号，两个反斜杠是一个反斜杠），其余反斜杠也算字面内容；
 * 不加引号的值在"空白加 #"处截断，后面算注释。不做变量展开。`#` 开头的行与空行跳过。
 * 有读不懂的行时报出行号，并且不返回任何值。
 */
export function parseDotenv(text: string, context: DotenvContext): DotenvParseResult {
  const issues: ConfigIssue[] = [];
  const values: Record<string, string> = {};
  const declarationLineOf = new Map<string, number>();
  const lines = withoutByteOrderMark(text).split(LINE_FEED);

  for (const [index, rawLine] of lines.entries()) {
    const lineNumber = index + 1;
    const line = stripFinalCarriageReturn(rawLine).trim();
    if (line.length === 0 || line.startsWith(HASH)) continue;

    const statement = stripExportPrefix(line);
    const equalsIndex = statement.indexOf(EQUALS_SIGN);

    if (equalsIndex === -1) {
      // 这一行没有等号，分不清哪段是键、哪段是值，所以不回显内容，只报行号。
      issues.push(lineIssue(context.path, lineNumber, '', '缺少等号，不是 KEY=VALUE 的形式'));
      continue;
    }
    const key = statement.slice(0, equalsIndex).trim();
    if (key.length === 0 || firstWhitespaceIndex(key) !== -1) {
      issues.push(lineIssue(context.path, lineNumber, '', '不是 KEY=VALUE 的形式'));
      continue;
    }

    const value = parseValue(statement.slice(equalsIndex + 1), message => {
      issues.push(lineIssue(context.path, lineNumber, key, message));
    });
    if (value === undefined) continue;

    const firstLine = declarationLineOf.get(key);
    if (firstLine !== undefined) {
      issues.push(
        lineIssue(context.path, lineNumber, key, `与第 ${String(firstLine)} 行是同一个键`),
      );
      continue;
    }
    declarationLineOf.set(key, lineNumber);
    values[key] = value;
  }

  return issues.length === 0 ? { values, issues } : { values: {}, issues };
}

/**
 * 读 `.env` 里的全部键值。文件不存在时返回空对象。
 * 权限过宽或有读不懂的行时抛 `DotenvRejectedError`，一个值都不给。
 */
export function readDotenv(
  path: string,
  options: DotenvFileOptions,
): Readonly<Record<string, string>> {
  if (!existsSync(path)) return {};

  const mode = statSync(path).mode;
  if (
    options.platform !== PLATFORM_WITHOUT_POSIX_PERMISSIONS &&
    (mode & GROUP_OR_OTHER_MASK) !== 0
  ) {
    throw new DotenvRejectedError('permissions', [
      {
        path,
        message: `权限是 ${describeMode(mode)}，同机的其他用户也能读到，出于安全没有加载。修复：chmod 600 ${path}`,
      },
    ]);
  }

  const parsed = parseDotenv(readFileSync(path, 'utf8'), { path });
  if (parsed.issues.length > 0) throw new DotenvRejectedError('syntax', parsed.issues);
  return parsed.values;
}

/**
 * 按键增改 `.env`。`entries` 里值为 undefined 的键删掉，其余的写入：文件里已有的那一行原地改，没有的追加在末尾。
 * 其他行（注释、空行、别的键）与顺序原样保留；写完文件以换行结尾、权限是 600。
 * 先写同目录下的临时文件再改名，中途出错不会留下半截文件。
 */
export function writeDotenv(
  path: string,
  entries: Readonly<Record<string, string | undefined>>,
  options: DotenvFileOptions,
): void {
  const planned = new Map<string, string | undefined>(Object.entries(entries));
  for (const key of planned.keys()) assertKeyName(key);

  const exists = existsSync(path);
  const original = exists ? readFileSync(path, 'utf8') : '';
  const lineBreak = original.includes(CARRIAGE_RETURN_LINE_FEED)
    ? CARRIAGE_RETURN_LINE_FEED
    : LINE_FEED;
  const kept: string[] = [];
  const written = new Set<string>();

  for (const line of originalLinesOf(original)) {
    const key = keyOfLine(line);
    if (key === undefined || !planned.has(key)) {
      kept.push(line);
      continue;
    }
    const value = planned.get(key);
    // 值为 undefined 是删除；文件里同一个键出现多次时，第一次已经改写，后面几次都删掉。
    if (value === undefined || written.has(key)) continue;
    written.add(key);
    kept.push(dotenvLine(key, value));
  }
  for (const [key, value] of planned) {
    if (value !== undefined && !written.has(key)) kept.push(dotenvLine(key, value));
  }

  if (!exists && kept.length === 0) return;
  writeOwnerOnlyFile(path, kept.length === 0 ? '' : kept.join(lineBreak) + lineBreak, options);
}

/** 等号后面的值；有问题时经 `complain` 报出来并返回 undefined。 */
function parseValue(rest: string, complain: (message: string) => void): string | undefined {
  const text = rest.trimStart();

  if (text.startsWith(SINGLE_QUOTE)) {
    const closingIndex = text.indexOf(SINGLE_QUOTE, 1);
    if (closingIndex === -1) {
      complain('单引号没有闭合');
      return undefined;
    }
    if (!isCommentOrNothing(text.slice(closingIndex + 1))) {
      complain('引号后面还有别的内容');
      return undefined;
    }
    return text.slice(1, closingIndex);
  }

  if (text.startsWith(DOUBLE_QUOTE)) {
    let value = '';
    for (let index = 1; index < text.length; index += 1) {
      const character = text.charAt(index);
      const next = text.charAt(index + 1);
      if (character === BACKSLASH && (next === DOUBLE_QUOTE || next === BACKSLASH)) {
        value += next;
        index += 1;
      } else if (character === DOUBLE_QUOTE) {
        if (!isCommentOrNothing(text.slice(index + 1))) {
          complain('引号后面还有别的内容');
          return undefined;
        }
        return value;
      } else {
        value += character;
      }
    }
    complain('双引号没有闭合');
    return undefined;
  }

  const value = rest.trim();
  if (value.startsWith(HASH)) return '';
  const commentStart = inlineCommentStart(value);
  return commentStart === -1 ? value : value.slice(0, commentStart).trimEnd();
}

/** 不加引号的值里行内注释从哪开始：第一个前面是空格或制表符的 `#`。没有就返回 -1。 */
function inlineCommentStart(value: string): number {
  for (let index = 1; index < value.length; index += 1) {
    if (value.charAt(index) === HASH && isSpaceOrTab(value.charAt(index - 1))) return index;
  }
  return -1;
}

/** 写进 `.env` 的一行；值能用原样就原样，否则加引号，三种形态都能被 `parseDotenv` 原样读回。 */
function dotenvLine(key: string, value: string): string {
  if (hasControlCharacters(value)) {
    throw new Error(`键 ${key} 的值含有换行或控制字符，写不进 ${DOTENV_FILE_NAME}`);
  }
  let written: string;
  if (PLAIN_VALUE_PATTERN.test(value)) {
    written = value;
  } else if (!value.includes(SINGLE_QUOTE)) {
    written = SINGLE_QUOTE + value + SINGLE_QUOTE;
  } else {
    written = DOUBLE_QUOTE + escapeForDoubleQuotes(value) + DOUBLE_QUOTE;
  }
  return key + EQUALS_SIGN + written;
}

function escapeForDoubleQuotes(value: string): string {
  let escaped = '';
  for (const character of value) {
    if (character === DOUBLE_QUOTE || character === BACKSLASH) escaped += BACKSLASH;
    escaped += character;
  }
  return escaped;
}

/** 一行里声明的键；注释、空行、认不出键的行返回 undefined。键取到等号或第一处空白为止。 */
function keyOfLine(line: string): string | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.startsWith(HASH)) return undefined;

  const statement = stripExportPrefix(trimmed);
  const equalsIndex = statement.indexOf(EQUALS_SIGN);
  const firstSpace = firstWhitespaceIndex(statement);
  let end = equalsIndex;
  if (firstSpace !== -1 && (end === -1 || firstSpace < end)) end = firstSpace;

  const key = statement.slice(0, end === -1 ? statement.length : end).trim();
  return key.length === 0 ? undefined : key;
}

function assertKeyName(key: string): void {
  const isPlain =
    key.length > 0 &&
    !key.startsWith(HASH) &&
    !key.includes(EQUALS_SIGN) &&
    firstWhitespaceIndex(key) === -1 &&
    !hasControlCharacters(key);
  if (!isPlain)
    throw new Error(
      `键名 ${key} 不能写进 ${DOTENV_FILE_NAME}：不能为空，也不能有空白、等号或控制字符`,
    );
}

function writeOwnerOnlyFile(path: string, content: string, options: DotenvFileOptions): void {
  mkdirSync(dirname(path), { recursive: true, mode: OWNER_ONLY_DIRECTORY_MODE });
  // 临时文件一创建就是 600，内容落盘的任何时刻都不会比这更宽。
  const temporaryPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temporaryPath, content, { mode: OWNER_ONLY_MODE });
    renameSync(temporaryPath, path);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
  if (options.platform !== PLATFORM_WITHOUT_POSIX_PERMISSIONS) chmodSync(path, OWNER_ONLY_MODE);
}

/** 按行拆开，去掉每行结尾的回车；以换行结尾的文本拆出来末尾会多一个空串，它不算一行。 */
function originalLinesOf(text: string): string[] {
  const lines = text.split(LINE_FEED).map(stripFinalCarriageReturn);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

function stripExportPrefix(line: string): string {
  const afterKeyword = line.slice(EXPORT_KEYWORD.length);
  const isPrefixed = line.startsWith(EXPORT_KEYWORD) && isSpaceOrTab(afterKeyword.charAt(0));
  return isPrefixed ? afterKeyword.trimStart() : line;
}

function lineIssue(path: string, lineNumber: number, key: string, message: string): ConfigIssue {
  const subject = key.length === 0 ? '' : `（${key}）`;
  return { path, message: `第 ${String(lineNumber)} 行${subject}：${message}` };
}

function describeMode(mode: number): string {
  return (mode & ALL_PERMISSION_BITS).toString(8).padStart(3, '0');
}

function isCommentOrNothing(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length === 0 || trimmed.startsWith(HASH);
}

function firstWhitespaceIndex(text: string): number {
  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (isWhitespace(character)) return index;
  }
  return -1;
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isSpaceOrTab(character: string): boolean {
  return character === SPACE || character === TAB;
}

function isWhitespace(character: string): boolean {
  return character.length > 0 && character.trim().length === 0;
}

function withoutByteOrderMark(text: string): string {
  return text.startsWith(BYTE_ORDER_MARK) ? text.slice(BYTE_ORDER_MARK.length) : text;
}

function stripFinalCarriageReturn(line: string): string {
  return line.endsWith(CARRIAGE_RETURN) ? line.slice(0, -1) : line;
}
