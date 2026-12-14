import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { DotenvRejectedError, parseDotenv } from '../src/auth/dotenv.js';
import type { Keychain } from '../src/auth/keychain.js';
import { createKeychain } from '../src/auth/keychain.js';
import type { CredentialStore } from '../src/auth/store.js';
import {
  createCredentialStore,
  createMemoryCredentialStore,
  InvalidSecretError,
} from '../src/auth/store.js';
import { DOTENV_PLATFORM } from './support/cli.js';

const LINE_FEED = String.fromCharCode(10);
const SINGLE_QUOTE = String.fromCharCode(39);
const BACKSLASH = String.fromCharCode(92);
const ON_POSIX = process.platform !== 'win32';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

interface FakeKeychain extends Keychain {
  /** 条目：账户名 → 值。 */
  readonly items: Map<string, string>;
  /** 设了它，对应的那一步下一次调用直接抛错。 */
  failNext: 'get' | 'set' | 'delete' | undefined;
}

function fakeKeychain(items: Readonly<Record<string, string>> = {}): FakeKeychain {
  const entries = new Map(Object.entries(items));
  const keychain: FakeKeychain = {
    items: entries,
    failNext: undefined,
    get(account) {
      if (keychain.failNext === 'get') {
        keychain.failNext = undefined;
        return Promise.reject(new Error('钥匙串锁着'));
      }
      return Promise.resolve(entries.get(account));
    },
    set(account, secret) {
      if (keychain.failNext === 'set') {
        keychain.failNext = undefined;
        return Promise.reject(new Error('写入被拒绝'));
      }
      entries.set(account, secret);
      return Promise.resolve();
    },
    delete(account) {
      if (keychain.failNext === 'delete') {
        keychain.failNext = undefined;
        return Promise.reject(new Error('删除被拒绝'));
      }
      entries.delete(account);
      return Promise.resolve();
    },
  };
  return keychain;
}

interface Sandbox {
  readonly home: string;
  readonly dotenvFile: string;
  readonly warnings: string[];
}

/** 临时 home 目录；`.env` 还没建。 */
function newSandbox(): Sandbox {
  const home = mkdtempSync(join(tmpdir(), 'xiaolu-agent-store-'));
  temporaryDirectories.push(home);
  return { home, dotenvFile: join(home, '.xiaolu-agent', '.env'), warnings: [] };
}

/** 挂了钥匙串的存储（macOS 上的形状）；`.env` 按所在平台的权限语义读写。 */
function storeWithKeychain(
  sandbox: Sandbox,
  keychain: Keychain,
  env: Record<string, string | undefined> = {},
): CredentialStore {
  return createCredentialStore({
    platform: DOTENV_PLATFORM,
    env,
    homeDir: sandbox.home,
    keychain,
    warn: message => sandbox.warnings.push(message),
  });
}

/** 没挂钥匙串的存储：只认 `.env`。 */
function storeWithoutKeychain(sandbox: Sandbox): CredentialStore {
  return createCredentialStore({
    platform: DOTENV_PLATFORM,
    env: {},
    homeDir: sandbox.home,
    warn: message => sandbox.warnings.push(message),
  });
}

/** 写一份 .env；POSIX 上顺便设权限（默认 600）。 */
function putDotenv(sandbox: Sandbox, content: string, mode: number = 0o600): void {
  mkdirSync(dirname(sandbox.dotenvFile), { recursive: true });
  writeFileSync(sandbox.dotenvFile, content);
  if (ON_POSIX) chmodSync(sandbox.dotenvFile, mode);
}

describe('createCredentialStore：有钥匙串时', () => {
  it('读：钥匙串里有就用钥匙串的，不看 .env', async () => {
    const sandbox = newSandbox();
    putDotenv(sandbox, 'ZHIPU_API_KEY=from-dotenv' + LINE_FEED);
    const store = storeWithKeychain(sandbox, fakeKeychain({ ZHIPU_API_KEY: 'from-keychain' }));

    expect(await store.get('ZHIPU_API_KEY')).toEqual({
      value: 'from-keychain',
      source: 'keychain',
    });
  });

  it('读：钥匙串里没有就查 .env', async () => {
    const sandbox = newSandbox();
    putDotenv(sandbox, 'ZHIPU_API_KEY=from-dotenv' + LINE_FEED);

    expect(await storeWithKeychain(sandbox, fakeKeychain()).get('ZHIPU_API_KEY')).toEqual({
      value: 'from-dotenv',
      source: 'dotenv',
    });
  });

  it('读：两处都没有返回 undefined；.env 里是空值也算没有', async () => {
    const sandbox = newSandbox();
    putDotenv(sandbox, 'EMPTY=' + LINE_FEED);

    const store = storeWithKeychain(sandbox, fakeKeychain());

    expect(await store.get('ZHIPU_API_KEY')).toBeUndefined();
    expect(await store.get('EMPTY')).toBeUndefined();
    expect(sandbox.warnings).toEqual([]);
  });

  it('读：钥匙串读不出来时当那里没有，接着查 .env；提醒只发一次', async () => {
    const sandbox = newSandbox();
    putDotenv(sandbox, 'A=from-dotenv' + LINE_FEED);
    const keychain = fakeKeychain({ A: 'locked-away' });
    keychain.failNext = 'get';
    const store = storeWithKeychain(sandbox, keychain);

    expect(await store.get('A')).toEqual({ value: 'from-dotenv', source: 'dotenv' });
    expect(await store.get('B')).toBeUndefined();

    expect(sandbox.warnings).toHaveLength(1);
    expect(sandbox.warnings[0]).toContain('钥匙串锁着。接着查 ');
    expect(sandbox.warnings[0]).toContain(sandbox.dotenvFile);
  });

  it('写：钥匙串写得进去就返回 keychain，不建 .env', async () => {
    const sandbox = newSandbox();
    const keychain = fakeKeychain();

    expect(await storeWithKeychain(sandbox, keychain).set('ZHIPU_API_KEY', 'abc123')).toBe(
      'keychain',
    );
    expect(keychain.items.get('ZHIPU_API_KEY')).toBe('abc123');
    expect(existsSync(sandbox.dotenvFile)).toBe(false);
    expect(sandbox.warnings).toEqual([]);
  });

  it('写：钥匙串写不了就存进 .env 并提醒（带原因与路径），返回 dotenv', async () => {
    const sandbox = newSandbox();
    const keychain = fakeKeychain();
    keychain.failNext = 'set';
    const store = storeWithKeychain(sandbox, keychain);

    expect(await store.set('ZHIPU_API_KEY', 'abc123')).toBe('dotenv');

    expect(readFileSync(sandbox.dotenvFile, 'utf8')).toBe('ZHIPU_API_KEY=abc123' + LINE_FEED);
    expect(await store.get('ZHIPU_API_KEY')).toEqual({ value: 'abc123', source: 'dotenv' });
    expect(sandbox.warnings).toEqual([`写入被拒绝。已改存到 ${sandbox.dotenvFile}（权限 600）`]);
  });

  it('写：值里两种引号都有，钥匙串命令行表达不了，落到 .env', async () => {
    const sandbox = newSandbox();
    // 真的 createKeychain 配一个永远成功的 security：这里考的是"值能不能表达"，不是 security 本身。
    const keychain = createKeychain(() => Promise.resolve({ exitCode: 0, stdout: '' }));
    const secret = `it's "quoted"`;

    expect(await storeWithKeychain(sandbox, keychain).set('X', secret)).toBe('dotenv');
    expect(readFileSync(sandbox.dotenvFile, 'utf8')).toBe(
      `X="it` + SINGLE_QUOTE + `s ` + BACKSLASH + `"quoted` + BACKSLASH + `""` + LINE_FEED,
    );
    expect(
      parseDotenv(readFileSync(sandbox.dotenvFile, 'utf8'), { path: sandbox.dotenvFile }).values,
    ).toEqual({ X: secret });
  });

  it('写：空值、首尾空白、含换行 → 报错，钥匙串和 .env 都没动', async () => {
    const sandbox = newSandbox();
    const keychain = fakeKeychain();
    const store = storeWithKeychain(sandbox, keychain);

    await expect(store.set('X', '')).rejects.toBeInstanceOf(InvalidSecretError);
    await expect(store.set('X', '   ')).rejects.toThrow('不能为空');
    await expect(store.set('X', 'abc ')).rejects.toThrow('首尾');
    await expect(store.set('X', 'a' + LINE_FEED + 'b')).rejects.toThrow('控制字符');

    expect(keychain.items.size).toBe(0);
    expect(existsSync(sandbox.dotenvFile)).toBe(false);
  });

  it('删：钥匙串与 .env 两处都删', async () => {
    const sandbox = newSandbox();
    putDotenv(sandbox, 'A=1' + LINE_FEED + 'B=2' + LINE_FEED);
    const keychain = fakeKeychain({ A: 'from-keychain' });
    const store = storeWithKeychain(sandbox, keychain);

    await store.delete('A');

    expect(keychain.items.has('A')).toBe(false);
    expect(readFileSync(sandbox.dotenvFile, 'utf8')).toBe('B=2' + LINE_FEED);
  });

  it('删：钥匙串那边失败时报错，但 .env 里的照删', async () => {
    const sandbox = newSandbox();
    putDotenv(sandbox, 'A=1' + LINE_FEED);
    const keychain = fakeKeychain({ A: 'from-keychain' });
    keychain.failNext = 'delete';
    const store = storeWithKeychain(sandbox, keychain);

    await expect(store.delete('A')).rejects.toThrow('删除凭证 A 没有删干净：删除被拒绝');
    expect(readFileSync(sandbox.dotenvFile, 'utf8')).toBe('');
  });

  it('删：两处本来就没有也算成功', async () => {
    const sandbox = newSandbox();

    await storeWithKeychain(sandbox, fakeKeychain()).delete('A');

    expect(existsSync(sandbox.dotenvFile)).toBe(false);
  });
});

describe('createCredentialStore：没有钥匙串时', () => {
  it('读只看 .env，读不到不提醒', async () => {
    const sandbox = newSandbox();
    putDotenv(sandbox, 'A=from-dotenv' + LINE_FEED);
    const store = storeWithoutKeychain(sandbox);

    expect(await store.get('A')).toEqual({ value: 'from-dotenv', source: 'dotenv' });
    expect(await store.get('B')).toBeUndefined();
    expect(sandbox.warnings).toEqual([]);
  });

  it('写直接进 .env，返回 dotenv，不提醒', async () => {
    const sandbox = newSandbox();

    expect(await storeWithoutKeychain(sandbox).set('A', 'abc')).toBe('dotenv');
    expect(readFileSync(sandbox.dotenvFile, 'utf8')).toBe('A=abc' + LINE_FEED);
    expect(sandbox.warnings).toEqual([]);
  });

  it('删只动 .env', async () => {
    const sandbox = newSandbox();
    putDotenv(sandbox, 'A=1' + LINE_FEED);

    await storeWithoutKeychain(sandbox).delete('A');

    expect(readFileSync(sandbox.dotenvFile, 'utf8')).toBe('');
  });
});

describe('.env 的位置', () => {
  it('默认在 home/.xiaolu-agent/.env', async () => {
    const sandbox = newSandbox();

    await storeWithoutKeychain(sandbox).set('A', 'abc');

    expect(sandbox.dotenvFile).toBe(join(sandbox.home, '.xiaolu-agent', '.env'));
  });

  it('XIAOLU_AGENT_HOME 替代 home 目录', async () => {
    const sandbox = newSandbox();
    const redirected = join(sandbox.home, 'elsewhere');
    const store = createCredentialStore({
      platform: DOTENV_PLATFORM,
      env: { XIAOLU_AGENT_HOME: redirected },
      homeDir: sandbox.home,
    });

    await store.set('A', 'abc');

    expect(readFileSync(join(redirected, '.xiaolu-agent', '.env'), 'utf8')).toBe(
      'A=abc' + LINE_FEED,
    );
    expect(existsSync(sandbox.dotenvFile)).toBe(false);
  });
});

describe.skipIf(!ON_POSIX)('.env 权限过宽', () => {
  it('钥匙串里没有时，读抛 DotenvRejectedError', async () => {
    const sandbox = newSandbox();
    putDotenv(sandbox, 'A=1' + LINE_FEED, 0o644);
    const store = storeWithKeychain(sandbox, fakeKeychain());

    const failure = await store.get('A').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DotenvRejectedError);
    expect((failure as DotenvRejectedError).reason).toBe('permissions');
  });

  it('钥匙串里有值时不受 .env 权限影响', async () => {
    const sandbox = newSandbox();
    putDotenv(sandbox, 'A=from-dotenv' + LINE_FEED, 0o644);
    const store = storeWithKeychain(sandbox, fakeKeychain({ A: 'from-keychain' }));

    expect(await store.get('A')).toEqual({ value: 'from-keychain', source: 'keychain' });
  });
});

describe('createMemoryCredentialStore', () => {
  it('预置的值按指定的来源读出；set 与 delete 直接改 entries', async () => {
    const store = createMemoryCredentialStore({ PRESET: 'a' }, 'dotenv');

    expect(await store.get('PRESET')).toEqual({ value: 'a', source: 'dotenv' });
    expect(await store.set('NEW', 'b')).toBe('dotenv');
    expect(store.entries.get('NEW')).toEqual({ value: 'b', source: 'dotenv' });
    await store.delete('NEW');
    expect(await store.get('NEW')).toBeUndefined();
  });
});
