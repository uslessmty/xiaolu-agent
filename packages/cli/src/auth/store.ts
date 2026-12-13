import type { UserDirectoryOptions } from '../config/discover.js';
import type { DotenvFileOptions } from './dotenv.js';
import { dotenvPath, readDotenv, writeDotenv } from './dotenv.js';
import type { Keychain } from './keychain.js';

/** 凭证存放的两处位置。 */
export type CredentialSource = 'keychain' | 'dotenv';

export interface StoredCredential {
  readonly value: string;
  readonly source: CredentialSource;
}

/**
 * 凭证的存取。调用方只认环境变量名，不用管值在钥匙串还是 `.env`。
 */
export interface CredentialStore {
  /** 找一条；哪里都没有返回 undefined。`.env` 被拒绝加载时抛 `DotenvRejectedError`。 */
  get(envName: string): Promise<StoredCredential | undefined>;
  /** 存一条，返回实际存放的位置。 */
  set(envName: string, value: string): Promise<CredentialSource>;
  /** 删一条，钥匙串与 `.env` 两处都删；本来就没有也算成功。 */
  delete(envName: string): Promise<void>;
}

export interface CredentialStoreOptions extends UserDirectoryOptions {
  readonly platform: NodeJS.Platform;
  /**
   * 钥匙串后端，不传就只认 `.env`。macOS 上传 `createKeychain()`；
   * 它是真的系统钥匙串，所以不由平台自动决定，免得测试误写。
   */
  readonly keychain?: Keychain | undefined;
  /** 钥匙串用不了、退到 `.env` 时经它提醒用户；不传就不提醒。 */
  readonly warn?: ((message: string) => void) | undefined;
}

/** 密钥本身不合规：为空、首尾带空白，或含换行与控制字符。多出来的空白多半是粘贴时带上的。 */
export class InvalidSecretError extends Error {}

/** 查找顺序：钥匙串在前，`.env` 在后。写入先试钥匙串，不行再写 `.env`。 */
export function createCredentialStore(options: CredentialStoreOptions): CredentialStore {
  const dotenvFile = dotenvPath({ env: options.env, homeDir: options.homeDir });
  const fileOptions: DotenvFileOptions = { platform: options.platform };
  const keychain = options.keychain;
  let warnedAboutKeychainRead = false;

  return {
    async get(envName) {
      if (keychain !== undefined) {
        try {
          const value = await keychain.get(envName);
          if (value !== undefined && value.length > 0) return { value, source: 'keychain' };
        } catch (error) {
          // 钥匙串读不出来（锁着、系统弹窗被拒等）就当那里没有，接着找 `.env`；同一个进程只提醒一次。
          if (!warnedAboutKeychainRead) {
            warnedAboutKeychainRead = true;
            options.warn?.(`${messageOf(error)}。接着查 ${dotenvFile}`);
          }
        }
      }
      const value = readDotenv(dotenvFile, fileOptions)[envName];
      if (value === undefined || value.length === 0) return undefined;
      return { value, source: 'dotenv' };
    },

    async set(envName, value) {
      assertStorableSecret(value);

      let keychainFailure: string | undefined;
      if (keychain !== undefined) {
        try {
          await keychain.set(envName, value);
          return 'keychain';
        } catch (error) {
          keychainFailure = messageOf(error);
        }
      }
      writeDotenv(dotenvFile, { [envName]: value }, fileOptions);
      if (keychainFailure !== undefined) {
        options.warn?.(`${keychainFailure}。已改存到 ${dotenvFile}（权限 600）`);
      }
      return 'dotenv';
    },

    async delete(envName) {
      const failures: string[] = [];
      if (keychain !== undefined) {
        try {
          await keychain.delete(envName);
        } catch (error) {
          failures.push(messageOf(error));
        }
      }
      try {
        writeDotenv(dotenvFile, { [envName]: undefined }, fileOptions);
      } catch (error) {
        failures.push(messageOf(error));
      }
      if (failures.length > 0) {
        throw new Error(`删除凭证 ${envName} 没有删干净：${failures.join('；')}`);
      }
    },
  };
}

export interface MemoryCredentialStore extends CredentialStore {
  /** 已保存的凭证：环境变量名 → 值与位置。测试可以预置，也可以在这里看结果。 */
  readonly entries: Map<string, StoredCredential>;
}

/** 全部放在内存里的凭证存储；新存入的都记到 `source` 指定的位置。 */
export function createMemoryCredentialStore(
  initial: Readonly<Record<string, string>> = {},
  source: CredentialSource = 'keychain',
): MemoryCredentialStore {
  const entries = new Map<string, StoredCredential>(
    Object.entries(initial).map(([envName, value]) => [envName, { value, source }]),
  );
  return {
    entries,
    get: envName => Promise.resolve(entries.get(envName)),
    set: (envName, value) => {
      entries.set(envName, { value, source });
      return Promise.resolve(source);
    },
    delete: envName => {
      entries.delete(envName);
      return Promise.resolve();
    },
  };
}

function assertStorableSecret(value: string): void {
  if (value.trim().length === 0) throw new InvalidSecretError('密钥不能为空');
  if (value.trim() !== value) {
    throw new InvalidSecretError('密钥首尾不能有空白字符，可能是粘贴时多带了空格或换行');
  }
  if (hasControlCharacters(value)) {
    throw new InvalidSecretError('密钥不能包含换行或控制字符');
  }
}

function hasControlCharacters(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
