import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { USAGE } from '../src/index.js';
import { createCliHarness, removeTemporaryDirectories } from './support/cli.js';

afterEach(removeTemporaryDirectories);

describe('run：全局', () => {
  it('--version 与 -v 把版本号写到 stdout 并返回 0', async () => {
    const harness = createCliHarness();

    expect(await harness.run(['--version'])).toBe(0);
    expect(await harness.run(['-v'])).toBe(0);

    expect(harness.stdout).toEqual(['0.0.0-test\n', '0.0.0-test\n']);
    expect(harness.stderr).toEqual([]);
  });

  it('--help 把中文帮助写到 stdout 并返回 0', async () => {
    const harness = createCliHarness();

    expect(await harness.run(['--help'])).toBe(0);

    const help = harness.outputText();
    expect(help).toContain('用法： xiaolu-agent <命令> [选项]');
    expect(help).toContain('命令：');
    expect(help).toContain('auth');
    expect(help).toContain('provider');
    expect(help).toContain('models');
    expect(help).toContain('config');
    expect(help).not.toContain('Usage:');
  });

  it('子命令的 --help 也返回 0', async () => {
    const harness = createCliHarness();

    expect(await harness.run(['auth', 'login', '--help'])).toBe(0);

    expect(harness.outputText()).toContain('用法： xiaolu-agent auth login [选项] [厂商id]');
    expect(harness.outputText()).toContain('--api-key-stdin');
  });

  it('没有参数时把帮助写到 stderr 并返回 1', async () => {
    const harness = createCliHarness();

    expect(await harness.run([])).toBe(1);

    expect(harness.stderr.join('')).toContain('xiaolu-agent <命令> [选项]');
    expect(harness.stdout).toEqual([]);
  });

  it('命令组单独出现时把该组的帮助写到 stderr 并返回 1', async () => {
    const harness = createCliHarness();

    expect(await harness.run(['auth'])).toBe(1);

    expect(harness.stderr.join('')).toContain('login');
  });

  it('不认识的命令、不认识的选项：stderr 一行中文说明加用法提示，返回 1', async () => {
    const unknownCommand = createCliHarness();

    expect(await unknownCommand.run(['frobnicate'])).toBe(1);

    expect(unknownCommand.errorText()).toContain("不认识的命令（unknown command 'frobnicate'）");
    expect(unknownCommand.errorText()).toContain(USAGE);

    const unknownOption = createCliHarness();

    expect(await unknownOption.run(['models', 'list', '--nonsense'])).toBe(1);

    expect(unknownOption.errorText()).toContain("不认识的选项（unknown option '--nonsense'）");
  });

  it('缺少必填参数或必填选项时返回 1', async () => {
    const missingArgument = createCliHarness();

    expect(await missingArgument.run(['provider', 'add'])).toBe(1);

    expect(missingArgument.errorText()).toContain('用法错误：');

    const missingOption = createCliHarness();

    expect(await missingOption.run(['provider', 'add', 'my-relay'])).toBe(1);

    expect(missingOption.errorText()).toContain('缺少必填选项');
  });

  it('选项的值不在可选范围里时返回 1', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run([
      'provider',
      'add',
      'my-relay',
      '--base-url',
      'https://relay.example.com/v1',
      '--auth',
      'none',
      '--kind',
      'anthropic',
    ]);

    expect(exitCode).toBe(1);
    expect(harness.errorText()).toContain('选项的值不合法');
  });
});

describe('dist/cli.js', () => {
  const cliPath = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

  function isolatedEnv(home: string): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { XIAOLU_AGENT_HOME: home };
    const systemRoot = process.env['SystemRoot'];
    if (systemRoot !== undefined) env['SystemRoot'] = systemRoot;
    return env;
  }

  it('--version 打印 package.json 里的版本号并以 0 退出', () => {
    const result = spawnSync(process.execPath, [cliPath, '--version'], { encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${readOwnPackageVersion()}\n`);
  });

  it('没有参数时把帮助写到 stderr 并以 1 退出', () => {
    const result = spawnSync(process.execPath, [cliPath], { encoding: 'utf8' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('xiaolu-agent <命令>');
  });

  it('--help 把帮助写到 stdout 并以 0 退出', () => {
    const result = spawnSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain('auth');
    expect(result.stdout).toContain('provider');
    expect(result.stdout).toContain('config');
  });

  it('models list --json：用空的临时 home，输出可解析的 JSON，不读开发机的配置', () => {
    const harness = createCliHarness();

    const result = spawnSync(process.execPath, [cliPath, 'models', 'list', '--json'], {
      encoding: 'utf8',
      cwd: harness.sandbox.cwd,
      env: isolatedEnv(harness.sandbox.home),
    });

    expect(result.status).toBe(0);
    const rows: unknown = JSON.parse(result.stdout);
    if (!Array.isArray(rows)) throw new Error('models list --json 的输出不是数组');
    expect(rows.length).toBeGreaterThan(0);
    expect(existsSync(harness.sandbox.userConfig)).toBe(false);
    for (const row of rows) {
      expect(row).toMatchObject({ source: 'builtin' });
      expect(row).toHaveProperty('provider');
      expect(row).toHaveProperty('model');
    }
  });
});

function readOwnPackageVersion(): string {
  const packageInfo: unknown = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  );
  if (typeof packageInfo !== 'object' || packageInfo === null || !('version' in packageInfo)) {
    throw new Error('cli 的 package.json 缺少 version 字段');
  }
  if (typeof packageInfo.version !== 'string') {
    throw new Error('cli 的 package.json 的 version 不是字符串');
  }
  return packageInfo.version;
}
