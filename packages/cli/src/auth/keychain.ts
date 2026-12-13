import { spawn } from 'node:child_process';

/** 钥匙串条目的服务名；账户名用环境变量名，一个变量一条。 */
export const KEYCHAIN_SERVICE_NAME = 'xiaolu-agent';

/** macOS 自带的钥匙串命令行工具。写绝对路径：凭证要经它落盘，不从 PATH 里找。 */
const SECURITY_EXECUTABLE = '/usr/bin/security';
/** security 找不到条目时的退出码；删除一个不存在的条目也是它。 */
const NOT_FOUND_EXIT_CODE = 44;
const SUCCESS_EXIT_CODE = 0;
/** 进程被信号结束等情况拿不到退出码时记成 -1。 */
const MISSING_EXIT_CODE = -1;
/** 能当账户名的环境变量名：字母、数字、下划线，不以数字开头。 */
const ACCOUNT_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** 可打印 ASCII 的范围：空格到波浪号。 */
const FIRST_PRINTABLE_ASCII = 0x20;
const LAST_PRINTABLE_ASCII = 0x7e;

const LINE_FEED = String.fromCharCode(10);
const SINGLE_QUOTE = String.fromCharCode(39);
const DOUBLE_QUOTE = String.fromCharCode(34);
const BACKSLASH = String.fromCharCode(92);

export interface SecurityInvocation {
  readonly args: readonly string[];
  /** 喂给 security 标准输入的内容；不需要时是空串。 */
  readonly stdin: string;
}

export interface SecurityRunResult {
  readonly exitCode: number;
  readonly stdout: string;
}

/** 跑一次 security。生产是起子进程；测试换成假的，不碰系统钥匙串。 */
export type SecurityRunner = (invocation: SecurityInvocation) => Promise<SecurityRunResult>;

export interface Keychain {
  /** 读一条；不存在返回 undefined。 */
  get(account: string): Promise<string | undefined>;
  /** 写一条，已有则更新。写完读回核对，对不上就删掉并报错。 */
  set(account: string, secret: string): Promise<void>;
  /** 删一条；本来就不存在也算成功。 */
  delete(account: string): Promise<void>;
}

export type KeychainOperation = 'read' | 'write' | 'verify' | 'delete';

/**
 * 调 security 失败。报错信息只带退出码，不带 security 的输出：它可能把整条命令（含密钥）回显出来。
 */
export class KeychainError extends Error {
  readonly operation: KeychainOperation;
  readonly exitCode: number;

  constructor(operation: KeychainOperation, exitCode: number) {
    super(describeFailure(operation, exitCode));
    this.operation = operation;
    this.exitCode = exitCode;
  }
}

/** 值里有 security 的命令行表达不了的字符（非 ASCII 字符、反斜杠，或单双引号同时出现），不能进钥匙串。 */
export class UnquotableSecretError extends Error {
  constructor() {
    super(
      '这个值里有钥匙串命令行表达不了的字符（中文等非 ASCII 字符、反斜杠，或单双引号同时出现），存不进钥匙串',
    );
  }
}

export function createKeychain(runner: SecurityRunner = runSecurityCommand): Keychain {
  const read = async (account: string): Promise<string | undefined> => {
    assertAccountName(account);
    const result = await runner({
      args: ['find-generic-password', '-s', KEYCHAIN_SERVICE_NAME, '-a', account, '-w'],
      stdin: '',
    });
    if (result.exitCode === NOT_FOUND_EXIT_CODE) return undefined;
    if (result.exitCode !== SUCCESS_EXIT_CODE) throw new KeychainError('read', result.exitCode);
    return stripFinalLineFeed(result.stdout);
  };

  const remove = async (account: string): Promise<void> => {
    assertAccountName(account);
    const result = await runner({
      args: ['delete-generic-password', '-s', KEYCHAIN_SERVICE_NAME, '-a', account],
      stdin: '',
    });
    const failed = result.exitCode !== SUCCESS_EXIT_CODE && result.exitCode !== NOT_FOUND_EXIT_CODE;
    if (failed) throw new KeychainError('delete', result.exitCode);
  };

  return {
    get: read,
    delete: remove,
    async set(account: string, secret: string): Promise<void> {
      assertAccountName(account);
      const quotedSecret = quoteForSecurityCommand(secret);
      if (quotedSecret === undefined) throw new UnquotableSecretError();

      // 命令从标准输入喂，密钥不进 argv，不出现在进程列表里。
      const result = await runner({
        args: ['-i'],
        stdin: `add-generic-password -s ${KEYCHAIN_SERVICE_NAME} -a ${account} -U -w ${quotedSecret}${LINE_FEED}`,
      });
      if (result.exitCode !== SUCCESS_EXIT_CODE) throw new KeychainError('write', result.exitCode);

      // security 的命令语言没有文档保证每种写法都原样保留，所以读回来对一遍。
      const stored = await read(account).catch(() => undefined);
      if (stored === secret) return;
      await remove(account).catch(() => undefined);
      throw new KeychainError('verify', result.exitCode);
    },
  };
}

function runSecurityCommand(invocation: SecurityInvocation): Promise<SecurityRunResult> {
  const child = spawn(SECURITY_EXECUTABLE, [...invocation.args], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string): void => {
    stdout += chunk;
  });
  // 标准错误收下就丢：出错时它可能带着整条命令，不让密钥进任何报错或日志。
  child.stderr.resume();

  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (exitCode: number | null): void => {
      resolve({ exitCode: exitCode ?? MISSING_EXIT_CODE, stdout });
    });
    // 进程提前退出时往标准输入写会报错；那一次调用已经按退出码算失败了，这里不用再管。
    child.stdin.on('error', swallowStreamError);
    child.stdin.end(invocation.stdin);
  });
}

/**
 * `security -i` 读的是它自己的命令语言，不认 shell 那套转义，所以按值里的字符挑一种不会被改写的写法：
 * 没有单引号就用单引号包住；有单引号、但既没有双引号也没有反斜杠，就用双引号包住；其余的值表达不了。
 * 只收可打印的 ASCII：实测中文写进去后读回来就不是原来的值，控制字符与 DEL 则可能把一条命令拆坏。
 */
function quoteForSecurityCommand(value: string): string | undefined {
  if (!isPrintableAscii(value) || value.includes(BACKSLASH)) return undefined;
  if (!value.includes(SINGLE_QUOTE)) return SINGLE_QUOTE + value + SINGLE_QUOTE;
  if (!value.includes(DOUBLE_QUOTE)) return DOUBLE_QUOTE + value + DOUBLE_QUOTE;
  return undefined;
}

function assertAccountName(account: string): void {
  if (!ACCOUNT_NAME_PATTERN.test(account)) {
    throw new Error(
      `环境变量名 ${account} 不能用作钥匙串账户名：只能有字母、数字、下划线，且不以数字开头`,
    );
  }
}

function describeFailure(operation: KeychainOperation, exitCode: number): string {
  switch (operation) {
    case 'read':
      return `读取钥匙串失败（security 退出码 ${String(exitCode)}）`;
    case 'write':
      return `写入钥匙串失败（security 退出码 ${String(exitCode)}）`;
    case 'verify':
      return '写进钥匙串的值读回来对不上，条目已删除';
    case 'delete':
      return `删除钥匙串条目失败（security 退出码 ${String(exitCode)}）`;
  }
}

function isPrintableAscii(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < FIRST_PRINTABLE_ASCII || code > LAST_PRINTABLE_ASCII) return false;
  }
  return true;
}

function stripFinalLineFeed(text: string): string {
  return text.endsWith(LINE_FEED) ? text.slice(0, -1) : text;
}

function swallowStreamError(): void {
  // 这里只是接住错误事件，见调用处的说明。
}
