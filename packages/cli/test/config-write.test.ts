import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { ConfigError } from '@xiaolu-agent/core';
import { afterEach, describe, expect, it } from 'vitest';

import { parseJsonc } from '../src/index.js';
import { updateUserConfig } from '../src/index.js';

const LINE_FEED = String.fromCharCode(10);
const CARRIAGE_RETURN_LINE_FEED = String.fromCharCode(13, 10);

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function newConfigPath(): string {
  const root = mkdtempSync(join(tmpdir(), 'xiaolu-agent-config-write-'));
  temporaryDirectories.push(root);
  return join(root, '.xiaolu-agent', 'config.json');
}

function putConfig(text: string): string {
  const path = newConfigPath();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function parsedOf(path: string): Record<string, unknown> {
  const parsed = parseJsonc(readFileSync(path, 'utf8'), { path });
  expect(parsed.issues).toEqual([]);
  const value: unknown = parsed.value;
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

describe('updateUserConfig', () => {
  it('文件不存在时按骨架新建，目录一并建好', () => {
    const path = newConfigPath();

    updateUserConfig(path, edit => {
      edit.set(['providers', 'my-relay'], { kind: 'openai-compatible' });
    });

    const text = readFileSync(path, 'utf8');
    expect(text).toContain('// xiaolu-agent 的用户级配置');
    expect(parsedOf(path)).toEqual({
      providers: { 'my-relay': { kind: 'openai-compatible' } },
    });
  });

  it('按路径增改删：注释、其他字段与顺序原样保留，连续两次修改都生效', () => {
    const path = putConfig(
      [
        '// 顶部注释',
        '{',
        '  "tasks": { "loop": "main" }, // 行尾注释',
        '  "models": { "main": { "use": "a/b" } },',
        '  "providers": { "old": { "kind": "openai" } }',
        '}',
        '',
      ].join(LINE_FEED),
    );

    updateUserConfig(path, edit => {
      edit.set(['models', 'main'], { use: 'c/d' });
      edit.set(['providers', 'new'], { kind: 'openai-compatible' });
      edit.remove(['providers', 'old']);
    });

    const text = readFileSync(path, 'utf8');
    expect(text.startsWith('// 顶部注释')).toBe(true);
    expect(text).toContain('// 行尾注释');
    expect(text).toContain('"tasks"');
    expect(parsedOf(path)).toEqual({
      tasks: { loop: 'main' },
      models: { main: { use: 'c/d' } },
      providers: { new: { kind: 'openai-compatible' } },
    });
    expect(existsSync(`${path}.tmp`)).toBe(false);
  });

  it('CRLF 文件写回去还是 CRLF', () => {
    const path = putConfig(['{', '  "tasks": {}', '}', ''].join(CARRIAGE_RETURN_LINE_FEED));

    updateUserConfig(path, edit => {
      edit.set(['tasks', 'loop'], 'main');
    });

    const text = readFileSync(path, 'utf8');
    expect(text).toContain(`"loop": "main"${CARRIAGE_RETURN_LINE_FEED}`);
    // 换行符全是 CRLF：去掉回车之后不该再剩下单独的换行。
    expect(text.replaceAll(CARRIAGE_RETURN_LINE_FEED, '').includes(LINE_FEED)).toBe(false);
  });

  it('有语法错误时抛 ConfigError，文件一个字都不动', () => {
    const original = '{ "tasks": { "loop": "main" }'; // 少了最外层的右花括号
    const path = putConfig(original);

    expect(() => {
      updateUserConfig(path, edit => {
        edit.set(['tasks', 'loop'], 'other');
      });
    }).toThrow(ConfigError);

    expect(readFileSync(path, 'utf8')).toBe(original);
  });

  it('顶层不是对象时抛 ConfigError', () => {
    const path = putConfig('[1, 2, 3]');

    expect(() => {
      updateUserConfig(path, () => undefined);
    }).toThrow('顶层必须是一个对象');
  });

  it('只有注释的文件：换成骨架再写，注释内容换成长期有效的那两行', () => {
    const path = putConfig('// 只有注释');

    updateUserConfig(path, edit => {
      edit.set(['tasks', 'loop'], 'main');
    });

    const text = readFileSync(path, 'utf8');
    expect(text).toContain('// xiaolu-agent 的用户级配置');
    expect(parsedOf(path)).toEqual({ tasks: { loop: 'main' }, providers: {} });
  });

  it('沿用原文件的权限', () => {
    const path = putConfig('{}');
    if (process.platform === 'win32') return;
    chmodSync(path, 0o600);

    updateUserConfig(path, edit => {
      edit.set(['tasks', 'loop'], 'main');
    });

    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});
