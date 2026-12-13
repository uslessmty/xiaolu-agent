#!/usr/bin/env node
import { createRequire } from 'node:module';
import { homedir } from 'node:os';

import { createCredentialStore, createKeychain, run } from './index.js';
import { createClackPrompt } from './prompt.js';

const LINE_FEED = String.fromCharCode(10);
const EXIT_INTERNAL_ERROR = 3;

/** 进程边界：只在这里碰 process，把外界包成依赖交给 `run`。 */
async function main(): Promise<void> {
  const platform = process.platform;
  const homeDir = homedir();
  process.exitCode = await run(process.argv.slice(2), {
    version: readOwnVersion(),
    output: {
      writeStdout: text => process.stdout.write(text),
      writeStderr: text => process.stderr.write(text),
    },
    env: process.env,
    homeDir,
    cwd: process.cwd(),
    platform,
    isTTY: process.stdout.isTTY,
    fetch: globalThis.fetch,
    prompt: createClackPrompt(),
    credentialStore: createCredentialStore({
      platform,
      env: process.env,
      homeDir,
      keychain: platform === 'darwin' ? createKeychain() : undefined,
      warn: message => process.stderr.write(`${message}${LINE_FEED}`),
    }),
    now: () => Date.now(),
    onInterrupt: handler => {
      process.once('SIGINT', handler);
    },
    readStdin: readAllStdin,
  });
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`内部错误：${message}${LINE_FEED}`);
  process.exitCode = EXIT_INTERNAL_ERROR;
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

async function readAllStdin(): Promise<string> {
  process.stdin.setEncoding('utf8');
  const stdin: AsyncIterable<unknown> = process.stdin;
  let text = '';
  for await (const chunk of stdin) {
    text += typeof chunk === 'string' ? chunk : String(chunk);
  }
  return text;
}
