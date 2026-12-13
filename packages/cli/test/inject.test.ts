import { describe, expect, it } from 'vitest';

import { DotenvRejectedError } from '../src/auth/dotenv.js';
import { ensureCredentials } from '../src/auth/inject.js';
import type { CredentialStore } from '../src/auth/store.js';
import { createMemoryCredentialStore } from '../src/auth/store.js';

interface FakeStore extends CredentialStore {
  /** 被问过的环境变量名，按先后顺序。 */
  readonly asked: string[];
}

/**
 * 钥匙串里放着 `keychain` 里的名字，.env 里放着 `dotenv` 里的名字；
 * 给了 `rejection` 时，查 .env 这一步就抛它。
 */
function fakeStore(
  keychain: Readonly<Record<string, string>> = {},
  dotenv: Readonly<Record<string, string>> = {},
  rejection?: Error,
): FakeStore {
  const asked: string[] = [];
  return {
    asked,
    get(envName) {
      asked.push(envName);
      const fromKeychain = keychain[envName];
      if (fromKeychain !== undefined) {
        return Promise.resolve({ value: fromKeychain, source: 'keychain' });
      }
      if (rejection !== undefined) return Promise.reject(rejection);
      const fromDotenv = dotenv[envName];
      return Promise.resolve(
        fromDotenv === undefined ? undefined : { value: fromDotenv, source: 'dotenv' },
      );
    },
    set: () => Promise.reject(new Error('ensureCredentials 不该存凭证')),
    delete: () => Promise.reject(new Error('ensureCredentials 不该删凭证')),
  };
}

const REJECTED_DOTENV = new DotenvRejectedError('permissions', [
  {
    path: '/users/me/.xiaolu-agent/.env',
    message: '权限是 644，出于安全没有加载。修复：chmod 600 …',
  },
]);

describe('ensureCredentials', () => {
  it('进程里已有的环境变量原样保留，不问存储，来源记为 env', async () => {
    const env: Record<string, string | undefined> = { ZHIPU_API_KEY: 'from-env' };
    const store = fakeStore({ ZHIPU_API_KEY: 'from-keychain' });

    const resolution = await ensureCredentials(['ZHIPU_API_KEY'], { env, store });

    expect(resolution).toEqual({
      sources: { ZHIPU_API_KEY: 'env' },
      missing: [],
      issues: [],
    });
    expect(env['ZHIPU_API_KEY']).toBe('from-env');
    expect(store.asked).toEqual([]);
  });

  it('空白的环境变量视同没有（与适配器的判断一致），接着查存储', async () => {
    const env: Record<string, string | undefined> = { ZHIPU_API_KEY: '   ' };

    const resolution = await ensureCredentials(['ZHIPU_API_KEY'], {
      env,
      store: fakeStore({ ZHIPU_API_KEY: 'from-keychain' }),
    });

    expect(resolution.sources).toEqual({ ZHIPU_API_KEY: 'keychain' });
    expect(env['ZHIPU_API_KEY']).toBe('from-keychain');
  });

  it('存储里有的写回 env：钥匙串在前，.env 在后', async () => {
    const env: Record<string, string | undefined> = {};
    const store = fakeStore(
      { FROM_KEYCHAIN: 'a', BOTH: 'keychain-wins' },
      { FROM_DOTENV: 'b', BOTH: 'dotenv-loses' },
    );

    const resolution = await ensureCredentials(['FROM_KEYCHAIN', 'FROM_DOTENV', 'BOTH'], {
      env,
      store,
    });

    expect(resolution).toEqual({
      sources: { FROM_KEYCHAIN: 'keychain', FROM_DOTENV: 'dotenv', BOTH: 'keychain' },
      missing: [],
      issues: [],
    });
    expect(env).toEqual({ FROM_KEYCHAIN: 'a', FROM_DOTENV: 'b', BOTH: 'keychain-wins' });
  });

  it('哪里都没有的进 missing，env 里不会多出这个键', async () => {
    const env: Record<string, string | undefined> = {};

    const resolution = await ensureCredentials(['MISSING'], { env, store: fakeStore() });

    expect(resolution).toEqual({ sources: {}, missing: ['MISSING'], issues: [] });
    expect(env).toEqual({});
  });

  it('只查传入的名字；重复的名字只查一次', async () => {
    const store = fakeStore();

    const resolution = await ensureCredentials(['A', 'B', 'A'], { env: {}, store });

    expect(store.asked).toEqual(['A', 'B']);
    expect(resolution.missing).toEqual(['A', 'B']);
  });

  it('没有名字时结果是空的', async () => {
    expect(await ensureCredentials([], { env: {}, store: fakeStore() })).toEqual({
      sources: {},
      missing: [],
      issues: [],
    });
  });

  it('配内存存储：预置的值被写回 env', async () => {
    const env: Record<string, string | undefined> = {};

    const resolution = await ensureCredentials(['ZHIPU_API_KEY'], {
      env,
      store: createMemoryCredentialStore({ ZHIPU_API_KEY: 'from-store' }),
    });

    expect(resolution.sources).toEqual({ ZHIPU_API_KEY: 'keychain' });
    expect(env['ZHIPU_API_KEY']).toBe('from-store');
  });
});

describe('ensureCredentials：.env 被拒绝加载', () => {
  it('问题进 issues；同一次调用里同一个文件只报一次，相关名字进 missing', async () => {
    const env: Record<string, string | undefined> = {};

    const resolution = await ensureCredentials(['A', 'B'], {
      env,
      store: fakeStore({}, {}, REJECTED_DOTENV),
    });

    expect(resolution).toEqual({
      sources: {},
      missing: ['A', 'B'],
      issues: REJECTED_DOTENV.issues,
    });
    expect(env).toEqual({});
  });

  it('钥匙串里有的名字不受影响', async () => {
    const env: Record<string, string | undefined> = {};

    const resolution = await ensureCredentials(['FROM_KEYCHAIN', 'FROM_DOTENV'], {
      env,
      store: fakeStore({ FROM_KEYCHAIN: 'a' }, {}, REJECTED_DOTENV),
    });

    expect(resolution.sources).toEqual({ FROM_KEYCHAIN: 'keychain' });
    expect(resolution.missing).toEqual(['FROM_DOTENV']);
    expect(resolution.issues).toHaveLength(1);
    expect(env).toEqual({ FROM_KEYCHAIN: 'a' });
  });

  it('存储抛出的其他错误原样上抛', async () => {
    const unexpected = new Error('磁盘坏了');

    await expect(
      ensureCredentials(['A'], { env: {}, store: fakeStore({}, {}, unexpected) }),
    ).rejects.toBe(unexpected);
  });
});
