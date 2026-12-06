import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { CliOutput } from '../src/index.js';
import { run, USAGE } from '../src/index.js';

function createCapturedOutput(): { output: CliOutput; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    output: {
      writeStdout: text => stdout.push(text),
      writeStderr: text => stderr.push(text),
    },
  };
}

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

describe('run', () => {
  it('--version 把版本号写到 stdout 并返回 0', () => {
    const captured = createCapturedOutput();

    const exitCode = run(['--version'], { version: '1.2.3', output: captured.output });

    expect(exitCode).toBe(0);
    expect(captured.stdout).toEqual(['1.2.3\n']);
    expect(captured.stderr).toEqual([]);
  });

  it('-v 是 --version 的短形式', () => {
    const captured = createCapturedOutput();

    const exitCode = run(['-v'], { version: '1.2.3', output: captured.output });

    expect(exitCode).toBe(0);
    expect(captured.stdout).toEqual(['1.2.3\n']);
  });

  it('没有参数或出现未知选项时，把用法写到 stderr 并返回 1', () => {
    const withoutArguments = createCapturedOutput();
    const withUnknownOption = createCapturedOutput();

    expect(run([], { version: '1.2.3', output: withoutArguments.output })).toBe(1);
    expect(run(['--nonsense'], { version: '1.2.3', output: withUnknownOption.output })).toBe(1);
    expect(withoutArguments.stderr).toEqual([USAGE]);
    expect(withUnknownOption.stderr).toEqual([USAGE]);
    expect(withoutArguments.stdout).toEqual([]);
    expect(withUnknownOption.stdout).toEqual([]);
  });
});

describe('dist/cli.js', () => {
  const cliPath = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

  it('--version 打印 package.json 里的版本号并以 0 退出', () => {
    const result = spawnSync(process.execPath, [cliPath, '--version'], { encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${readOwnPackageVersion()}\n`);
  });

  it('没有参数时把用法写到 stderr 并以 1 退出', () => {
    const result = spawnSync(process.execPath, [cliPath], { encoding: 'utf8' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('xiaolu-agent <command>');
  });
});
