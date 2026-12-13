import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { findProjectConfig, userConfigPath } from '../src/config/discover.js';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** 造一个临时目录树：home 是用户目录，home/work/project 是当前项目。 */
function makeSandbox(): {
  readonly home: string;
  readonly project: string;
  readonly elsewhere: string;
} {
  const root = mkdtempSync(join(tmpdir(), 'xiaolu-agent-config-'));
  temporaryDirectories.push(root);
  const home = join(root, 'home');
  const project = join(home, 'work', 'project');
  mkdirSync(project, { recursive: true });
  return { home, project, elsewhere: join(root, 'elsewhere') };
}

function writeConfig(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '{}');
}

describe('userConfigPath', () => {
  it('默认在 home 目录下的 .xiaolu-agent/config.json', () => {
    expect(userConfigPath({ env: {}, homeDir: '/users/me' })).toBe(
      join('/users/me', '.xiaolu-agent', 'config.json'),
    );
  });

  it('XIAOLU_AGENT_HOME 替代的是 home 目录；空字符串视为没有设置', () => {
    expect(userConfigPath({ env: { XIAOLU_AGENT_HOME: '/elsewhere' }, homeDir: '/users/me' })).toBe(
      join('/elsewhere', '.xiaolu-agent', 'config.json'),
    );
    expect(userConfigPath({ env: { XIAOLU_AGENT_HOME: '' }, homeDir: '/users/me' })).toBe(
      join('/users/me', '.xiaolu-agent', 'config.json'),
    );
  });
});

describe('findProjectConfig', () => {
  it('没有项目配置时返回 undefined', () => {
    const sandbox = makeSandbox();

    expect(findProjectConfig({ cwd: sandbox.project, homeDir: sandbox.home })).toBeUndefined();
  });

  it('向上查找，命中离 cwd 最近的一份', () => {
    const sandbox = makeSandbox();
    const outer = join(sandbox.home, 'work', '.xiaolu-agent', 'config.json');
    const inner = join(sandbox.home, 'work', 'project', '.xiaolu-agent', 'config.json');
    writeConfig(outer);
    writeConfig(inner);

    expect(
      findProjectConfig({ cwd: join(sandbox.project, 'packages', 'cli'), homeDir: sandbox.home }),
    ).toBe(inner);
  });

  it('不把 home 目录本身当成项目：用户级配置不会被当成项目级再读一遍', () => {
    const sandbox = makeSandbox();
    writeConfig(join(sandbox.home, '.xiaolu-agent', 'config.json'));

    expect(findProjectConfig({ cwd: sandbox.project, homeDir: sandbox.home })).toBeUndefined();
    expect(findProjectConfig({ cwd: sandbox.home, homeDir: sandbox.home })).toBeUndefined();
  });

  it('cwd 不在 home 之下时一路找到文件系统根为止', () => {
    const sandbox = makeSandbox();
    const ancestorConfig = join(sandbox.elsewhere, '.xiaolu-agent', 'config.json');
    writeConfig(ancestorConfig);
    const deep = join(sandbox.elsewhere, 'a', 'b');
    mkdirSync(deep, { recursive: true });

    expect(findProjectConfig({ cwd: deep, homeDir: sandbox.home })).toBe(ancestorConfig);
  });
});
