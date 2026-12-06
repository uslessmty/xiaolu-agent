#!/usr/bin/env node
import { createRequire } from 'node:module';

import type { CliOutput } from './index.js';
import { run } from './index.js';

const processOutput: CliOutput = {
  writeStdout: text => process.stdout.write(text),
  writeStderr: text => process.stderr.write(text),
};

process.exitCode = run(process.argv.slice(2), {
  version: readOwnVersion(),
  output: processOutput,
});

function readOwnVersion(): string {
  const requireFromHere = createRequire(import.meta.url);
  const packageInfo: unknown = requireFromHere('../package.json');
  if (typeof packageInfo !== 'object' || packageInfo === null || !('version' in packageInfo)) {
    throw new Error('cli 的 package.json 缺少 version 字段');
  }
  if (typeof packageInfo.version !== 'string') {
    throw new Error('cli 的 package.json 的 version 不是字符串');
  }
  return packageInfo.version;
}
