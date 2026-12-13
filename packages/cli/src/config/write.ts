import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';

import { ConfigError } from '@xiaolu-agent/core';
import { applyEdits, modify } from 'jsonc-parser';

import { parseJsonc } from './jsonc.js';

/** 一次结构化修改能做的两个动作；路径是 JSON 路径，如 `['providers', 'my-relay']`。 */
export interface ConfigEditor {
  set(path: readonly (string | number)[], value: unknown): void;
  remove(path: readonly (string | number)[]): void;
}

const LINE_FEED = String.fromCharCode(10);
const CARRIAGE_RETURN_LINE_FEED = String.fromCharCode(13, 10);
/** 文件还不存在时先写这份骨架：两行注释加一个空的厂商表。 */
const SKELETON = [
  '// xiaolu-agent 的用户级配置（JSONC：可以写注释、留尾逗号）。',
  '// 密钥不要写在这里：用 `xiaolu-agent auth login` 存进钥匙串或 .env。',
  '{',
  '  "providers": {}',
  '}',
  '',
].join(LINE_FEED);

/**
 * 改用户级配置：按路径增改或删除，注释、空白与其他字段的顺序都原样保留。
 * 文件不存在就按骨架新建；有语法错误或顶层不是对象时抛 `ConfigError`，不做任何改动。
 * 写入先落同目录的临时文件再改名，中途出错不会留下半截文件。
 */
export function updateUserConfig(path: string, mutate: (edit: ConfigEditor) => void): void {
  const exists = existsSync(path);
  let text = exists ? readExistingText(path) : SKELETON;
  const lineBreak = text.includes(CARRIAGE_RETURN_LINE_FEED)
    ? CARRIAGE_RETURN_LINE_FEED
    : LINE_FEED;
  const formattingOptions = { insertSpaces: true, tabSize: 2, eol: lineBreak };

  const edit: ConfigEditor = {
    set(jsonPath, value) {
      text = applyEdits(text, modify(text, [...jsonPath], value, { formattingOptions }));
    },
    remove(jsonPath) {
      text = applyEdits(text, modify(text, [...jsonPath], undefined, { formattingOptions }));
    },
  };
  mutate(edit);

  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // 已有的文件沿用它原来的权限；新文件用系统默认值。
  const temporaryPath = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temporaryPath, text, exists ? { mode: statSync(path).mode & 0o777 } : {});
    renameSync(temporaryPath, path);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
}

/** 读现有的文件并确认它改得动：语法没问题、顶层是对象。只有注释的文件按空文件处理。 */
function readExistingText(path: string): string {
  const text = readFileSync(path, 'utf8');
  const parsed = parseJsonc(text, { path });
  if (parsed.issues.length > 0) throw new ConfigError(parsed.issues);

  const root: unknown = parsed.value;
  const isObject = typeof root === 'object' && root !== null && !Array.isArray(root);
  if (!isObject) {
    throw new ConfigError([{ path, message: '配置文件的顶层必须是一个对象（用花括号包起来）' }]);
  }
  const isEmptyObject = Object.keys(root).length === 0;
  return isEmptyObject && !text.includes('{') ? SKELETON : text;
}
