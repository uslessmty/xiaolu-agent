import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platform } from 'node:process';

import { afterEach, describe, expect, it } from 'vitest';

import type {
  SecurityInvocation,
  SecurityRunner,
  SecurityRunResult,
} from '../src/auth/keychain.js';
import {
  createKeychain,
  KEYCHAIN_SERVICE_NAME,
  KeychainError,
  UnquotableSecretError,
} from '../src/auth/keychain.js';
import { createCredentialStore } from '../src/auth/store.js';

const LINE_FEED = String.fromCharCode(10);
const SINGLE_QUOTE = String.fromCharCode(39);
const DOUBLE_QUOTE = String.fromCharCode(34);
const BACKSLASH = String.fromCharCode(92);
const BACKTICK = String.fromCharCode(96);

/** 系统钥匙串测试专用的账户名前缀；只读写这类条目，不碰任何真实密钥。 */
const SPIKE_ACCOUNT_PREFIX = 'XIAOLU_SPIKE_';
const WRITE_PREFIX = `add-generic-password -s ${KEYCHAIN_SERVICE_NAME} -a `;
const WRITE_SUFFIX = ' -U -w ';

interface FakeSecurity {
  readonly calls: SecurityInvocation[];
  /** 钥匙串里的条目：账户名 → 值。 */
  readonly items: Map<string, string>;
  /** 设了它，下一次调用不办事、直接返回这个退出码。 */
  nextExitCode: number | undefined;
  /** 设了它，写入时存进去的值会被改掉，用来考验读回核对。 */
  corruptWrites: boolean;
  readonly run: SecurityRunner;
}

/** 假的 security：按真实的命令形状读写一个 Map。 */
function fakeSecurity(items: Readonly<Record<string, string>> = {}): FakeSecurity {
  const calls: SecurityInvocation[] = [];
  const entries = new Map(Object.entries(items));
  const fake: FakeSecurity = {
    calls,
    items: entries,
    nextExitCode: undefined,
    corruptWrites: false,
    run: invocation => {
      calls.push(invocation);
      return Promise.resolve(respond(invocation));
    },
  };
  return fake;

  function respond(invocation: SecurityInvocation): SecurityRunResult {
    if (fake.nextExitCode !== undefined) {
      const exitCode = fake.nextExitCode;
      fake.nextExitCode = undefined;
      return { exitCode, stdout: '' };
    }

    const [verb] = invocation.args;
    if (verb === '-i') {
      const command = invocation.stdin.trimEnd();
      const split = command.indexOf(WRITE_SUFFIX, WRITE_PREFIX.length);
      const account = command.slice(WRITE_PREFIX.length, split);
      const quoted = command.slice(split + WRITE_SUFFIX.length);
      entries.set(account, fake.corruptWrites ? 'corrupted' : quoted.slice(1, -1));
      return { exitCode: 0, stdout: '' };
    }

    // find 与 delete 的参数形状都是：<命令> -s <服务名> -a <账户名> …
    const account = invocation.args[4] ?? '';
    if (verb === 'delete-generic-password') {
      entries.delete(account);
      return { exitCode: 0, stdout: '' };
    }
    const value = entries.get(account);
    return value === undefined
      ? { exitCode: 44, stdout: '' }
      : { exitCode: 0, stdout: value + LINE_FEED };
  }
}

describe('createKeychain：命令拼装（用假的 security）', () => {
  it('读：按服务名与账户名查，值取标准输出并去掉尾部换行', async () => {
    const security = fakeSecurity({ ZHIPU_API_KEY: 'secret-value' });

    expect(await createKeychain(security.run).get('ZHIPU_API_KEY')).toBe('secret-value');
    expect(security.calls).toEqual([
      {
        args: ['find-generic-password', '-s', KEYCHAIN_SERVICE_NAME, '-a', 'ZHIPU_API_KEY', '-w'],
        stdin: '',
      },
    ]);
  });

  it('读：退出码 44 表示不存在，返回 undefined', async () => {
    expect(await createKeychain(fakeSecurity().run).get('MISSING')).toBeUndefined();
  });

  it('读：其他退出码是失败，报错只带退出码', async () => {
    const security = fakeSecurity();
    security.nextExitCode = 36;

    const failure = await createKeychain(security.run)
      .get('X')
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(KeychainError);
    expect(failure).toMatchObject({ operation: 'read', exitCode: 36 });
    expect((failure as Error).message).toBe('读取钥匙串失败（security 退出码 36）');
  });

  it('写：命令从标准输入喂，参数里只有 -i，写完读回核对', async () => {
    const security = fakeSecurity();

    await createKeychain(security.run).set('ZHIPU_API_KEY', 'abc123');

    expect(security.calls.map(call => call.args)).toEqual([
      ['-i'],
      ['find-generic-password', '-s', KEYCHAIN_SERVICE_NAME, '-a', 'ZHIPU_API_KEY', '-w'],
    ]);
    expect(security.calls[0]?.stdin).toBe(
      WRITE_PREFIX +
        'ZHIPU_API_KEY' +
        WRITE_SUFFIX +
        SINGLE_QUOTE +
        'abc123' +
        SINGLE_QUOTE +
        LINE_FEED,
    );
    expect(security.calls.some(call => call.args.includes('abc123'))).toBe(false);
  });

  it('写：值里有单引号时用双引号包住', async () => {
    const security = fakeSecurity();

    await createKeychain(security.run).set('X', "it's");

    expect(security.calls[0]?.stdin).toBe(
      WRITE_PREFIX + 'X' + WRITE_SUFFIX + DOUBLE_QUOTE + "it's" + DOUBLE_QUOTE + LINE_FEED,
    );
  });

  it('写：两种引号都有、含反斜杠、换行或非 ASCII 字符的值存不进钥匙串，也不调用 security', async () => {
    const security = fakeSecurity();
    const keychain = createKeychain(security.run);

    // 最后一个是系统钥匙串上的实测：中文写进去后读回来就不是原来的值，所以干脆不发。
    const unstorable = [
      `it's "quoted"`,
      'a' + BACKSLASH + 'b',
      'a' + LINE_FEED + 'b',
      'a' + String.fromCharCode(0x7f) + 'b',
      '密钥-测试-值',
    ];
    for (const secret of unstorable) {
      const failure = await keychain.set('X', secret).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(UnquotableSecretError);
    }
    expect(security.calls).toEqual([]);
  });

  it('写：security 报错时抛错，报错信息里没有密钥', async () => {
    const security = fakeSecurity();
    security.nextExitCode = 2;

    const failure = await createKeychain(security.run)
      .set('ZHIPU_API_KEY', 'top-secret-value')
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(KeychainError);
    expect((failure as Error).message).not.toContain('top-secret-value');
  });

  it('写：读回来对不上时删掉条目并报错', async () => {
    const security = fakeSecurity();
    security.corruptWrites = true;

    const failure = await createKeychain(security.run)
      .set('X', 'expected')
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({ operation: 'verify' });
    expect(security.items.has('X')).toBe(false);
    expect(security.calls.map(call => call.args[0])).toEqual([
      '-i',
      'find-generic-password',
      'delete-generic-password',
    ]);
  });

  it('账户名不是合法的环境变量名时不调用 security', async () => {
    const security = fakeSecurity();
    const keychain = createKeychain(security.run);

    await expect(keychain.set('my-key', 'x')).rejects.toThrow('账户名');
    await expect(keychain.get('1ABC')).rejects.toThrow('账户名');
    expect(security.calls).toEqual([]);
  });

  it('删：退出码 0 与 44 都算成功，其他是失败', async () => {
    const security = fakeSecurity({ X: '1' });
    const keychain = createKeychain(security.run);

    await keychain.delete('X');
    await keychain.delete('X');
    security.nextExitCode = 36;
    await expect(keychain.delete('X')).rejects.toMatchObject({ operation: 'delete' });
  });
});

describe.skipIf(process.env['XIAOLU_AGENT_TEST_KEYCHAIN'] !== '1' || platform !== 'darwin')(
  '系统钥匙串（只在 macOS 上、显式设置 XIAOLU_AGENT_TEST_KEYCHAIN=1 时跑）',
  () => {
    const keychain = createKeychain();
    const createdAccounts: string[] = [];
    const temporaryDirectories: string[] = [];

    afterEach(async () => {
      for (const account of createdAccounts.splice(0)) {
        await keychain.delete(account).catch(() => undefined);
      }
      for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
      }
    });

    function spikeAccount(): string {
      const account = SPIKE_ACCOUNT_PREFIX + randomBytes(6).toString('hex');
      createdAccounts.push(account);
      return account;
    }

    it('写入、更新、读回、删除一轮', async () => {
      const account = spikeAccount();

      await keychain.set(account, 'spike-value');
      expect(await keychain.get(account)).toBe('spike-value');

      await keychain.set(account, 'spike-value-2');
      expect(await keychain.get(account)).toBe('spike-value-2');

      await keychain.delete(account);
      expect(await keychain.get(account)).toBeUndefined();
      await keychain.delete(account);
    });

    // 这里只放可打印 ASCII 的值：其余字符在命令拼装那组里已经断言"存不进钥匙串"。
    it.each([
      'spike "quoted" value',
      "it's",
      '-leading-dash',
      "it's $HOME and " + BACKTICK + 'tick' + BACKTICK,
      'x'.repeat(300),
    ])('值 %j 能原样写进去再读回来', async value => {
      const account = spikeAccount();

      await keychain.set(account, value);

      expect(await keychain.get(account)).toBe(value);
    });

    it('经凭证存储写入后落在钥匙串，不会另建 .env', async () => {
      const home = mkdtempSync(join(tmpdir(), 'xiaolu-agent-keychain-'));
      temporaryDirectories.push(home);
      const account = spikeAccount();
      const store = createCredentialStore({ platform, env: {}, homeDir: home, keychain });

      expect(await store.set(account, 'spike-value')).toBe('keychain');
      expect(await store.get(account)).toEqual({ value: 'spike-value', source: 'keychain' });
      expect(existsSync(join(home, '.xiaolu-agent', '.env'))).toBe(false);

      await store.delete(account);
      expect(await store.get(account)).toBeUndefined();
    });
  },
);
