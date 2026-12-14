import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import type {
  CliDependencies,
  CliOutput,
  CredentialStore,
  Keychain,
  PromptAdapter,
  SelectOption,
} from '../../src/index.js';
import { parseJsonc } from '../../src/index.js';
import { createMemoryCredentialStore } from '../../src/index.js';
import { run as runCommand } from '../../src/program.js';

/**
 * 测试里读写真实 `.env` 时交给凭证存储的平台。Windows 没有 POSIX 权限位：`chmod` 不起作用，文件一律报 666，
 * 所以在 Windows 上按 `win32` 测（不查权限）；其余平台按有权限位的语义测。
 * 专门测"权限过宽要拒绝"的用例不用它：那种用例写死 POSIX 平台，靠 Windows 上的 666 同样能复现，或者干脆跳过。
 */
export const DOTENV_PLATFORM: NodeJS.Platform = process.platform === 'win32' ? 'win32' : 'darwin';

/** 一次交互选择被问到的内容，测试用它断言选项列表。 */
export interface SelectCall {
  readonly title: string;
  readonly options: readonly SelectOption<string>[];
}

/** 按脚本回答的提问：每类回答按先后顺序各排一队。 */
export interface PromptScript {
  readonly select?: readonly ((call: SelectCall) => string | undefined)[];
  /** `undefined` 表示用户取消。 */
  readonly password?: readonly (string | undefined)[];
  readonly confirm?: readonly boolean[];
}

export interface ScriptedPrompt extends PromptAdapter {
  readonly selectCalls: readonly SelectCall[];
  readonly confirmTitles: readonly string[];
}

export function scriptedPrompt(script: PromptScript = {}): ScriptedPrompt {
  const selections = [...(script.select ?? [])];
  const passwords = [...(script.password ?? [])];
  const confirmations = [...(script.confirm ?? [])];
  const selectCalls: SelectCall[] = [];
  const confirmTitles: string[] = [];
  let selectionIndex = 0;
  let passwordIndex = 0;
  let confirmIndex = 0;

  return {
    selectCalls,
    confirmTitles,
    select<T extends string>(
      title: string,
      options: readonly SelectOption<T>[],
    ): Promise<T | undefined> {
      const call: SelectCall = {
        title,
        options: options,
      };
      selectCalls.push(call);
      const answer = selections[selectionIndex];
      selectionIndex += 1;
      if (answer === undefined) throw new Error(`测试脚本没有为这次选择准备回答：${title}`);
      return Promise.resolve(answer(call) as T | undefined);
    },
    password(title) {
      if (passwordIndex >= passwords.length) {
        throw new Error(`测试脚本没有为这次输入准备回答：${title}`);
      }
      const answer = passwords[passwordIndex];
      passwordIndex += 1;
      return Promise.resolve(answer);
    },
    confirm(title) {
      confirmTitles.push(title);
      if (confirmIndex >= confirmations.length) {
        throw new Error(`测试脚本没有为这次确认准备回答：${title}`);
      }
      const answer = confirmations[confirmIndex];
      confirmIndex += 1;
      if (answer === undefined) throw new Error(`测试脚本没有为这次确认准备回答：${title}`);
      return Promise.resolve(answer);
    },
  };
}

/** 假的钥匙串：条目放在一个对象里；没有的条目读出来是 undefined，与真钥匙串一致。 */
export function fakeKeychain(entries: Record<string, string>): Keychain {
  return {
    get: name => Promise.resolve(entries[name]),
    set: (name, secret) => {
      entries[name] = secret;
      return Promise.resolve();
    },
    delete: name => {
      Reflect.deleteProperty(entries, name);
      return Promise.resolve();
    },
  };
}

/** 不该有人来问：来了就说明命令没先判断是不是终端。 */
export const neverPrompt: PromptAdapter = {
  select() {
    return Promise.reject(new Error('这次调用不该发起交互选择'));
  },
  password() {
    return Promise.reject(new Error('这次调用不该发起交互输入'));
  },
  confirm() {
    return Promise.reject(new Error('这次调用不该发起交互确认'));
  },
};

export interface Sandbox {
  readonly home: string;
  /** 当前工作目录：一个与 home 无关的空目录，不会误把别处的配置当成项目级配置。 */
  readonly cwd: string;
  readonly userConfig: string;
  readonly projectConfig: string;
  readonly dotenvFile: string;
}

export interface RunOverrides {
  readonly env?: Record<string, string | undefined>;
  readonly isTTY?: boolean;
  readonly prompt?: PromptAdapter;
  readonly credentialStore?: CredentialStore;
  /** `--api-key-stdin` 读到的内容。 */
  readonly stdin?: string;
  /** 接住 Ctrl-C 处理函数的登记；测试拿到后直接调用它来模拟按下 Ctrl-C。 */
  readonly onInterrupt?: (handler: () => void) => void;
  /** 时钟；缺省永远返回 0。 */
  readonly now?: () => number;
}

export interface CliHarness {
  readonly sandbox: Sandbox;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
  readonly run: (argv: readonly string[], overrides?: RunOverrides) => Promise<number>;
  readonly outputText: () => string;
  readonly errorText: () => string;
}

const temporaryDirectories: string[] = [];
const LINE_FEED = String.fromCharCode(10);

export function removeTemporaryDirectories(): void {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** 写用户级配置（JSONC 原文），目录不存在就一并建好。 */
export function writeUserConfig(sandbox: Sandbox, text: string): void {
  mkdirSync(dirname(sandbox.userConfig), { recursive: true });
  writeFileSync(sandbox.userConfig, text);
}

/** 写项目级配置（当前工作目录下的 .xiaolu-agent/config.json）。 */
export function writeProjectConfig(sandbox: Sandbox, text: string): void {
  mkdirSync(dirname(sandbox.projectConfig), { recursive: true });
  writeFileSync(sandbox.projectConfig, text);
}

/** 把 `--json` 的输出或用户级配置读成一个对象；读不出来时让测试失败。 */
export function parseObject(text: string, what: string): Record<string, unknown> {
  const parsed = parseJsonc(text, { path: what });
  if (parsed.issues.length > 0)
    throw new Error(
      `${what} 不是合法的 JSON：${parsed.issues.map(issue => issue.message).join('；')}`,
    );
  const value: unknown = parsed.value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} 不是一个对象`);
  }
  return value as Record<string, unknown>;
}

/** 读回用户级配置文件，确认它还是合法的 JSONC，并且注释没有被弄丢。 */
export function readUserConfig(sandbox: Sandbox): Record<string, unknown> {
  return parseObject(readFileSync(sandbox.userConfig, 'utf8'), sandbox.userConfig);
}

/** 把命令的输出按行拆开，去掉空行，方便逐行断言。 */
export function outputLines(harness: CliHarness): readonly string[] {
  return harness
    .outputText()
    .split(LINE_FEED)
    .filter(line => line.length > 0);
}

/** 造一套隔离的环境：临时 home、临时工作目录、内存输出、内存凭证存储。 */
export function createCliHarness(
  prepare: (sandbox: Sandbox) => void = () => undefined,
): CliHarness {
  const root = mkdtempSync(join(tmpdir(), 'xiaolu-agent-cli-'));
  temporaryDirectories.push(root);
  const home = join(root, 'home');
  const cwd = join(root, 'project');
  mkdirSync(home);
  mkdirSync(cwd);
  const sandbox: Sandbox = {
    home,
    cwd,
    userConfig: join(home, '.xiaolu-agent', 'config.json'),
    projectConfig: join(cwd, '.xiaolu-agent', 'config.json'),
    dotenvFile: join(home, '.xiaolu-agent', '.env'),
  };
  prepare(sandbox);

  const stdout: string[] = [];
  const stderr: string[] = [];
  const output: CliOutput = {
    writeStdout: text => stdout.push(text),
    writeStderr: text => stderr.push(text),
  };
  const run = async (argv: readonly string[], overrides: RunOverrides = {}): Promise<number> => {
    const dependencies: CliDependencies = {
      version: '0.0.0-test',
      output,
      env: overrides.env ?? {},
      homeDir: home,
      cwd,
      platform: 'darwin',
      isTTY: overrides.isTTY ?? false,
      fetch: globalThis.fetch,
      prompt: overrides.prompt ?? neverPrompt,
      credentialStore: overrides.credentialStore ?? createMemoryCredentialStore(),
      now: overrides.now ?? (() => 0),
      onInterrupt: overrides.onInterrupt ?? (() => undefined),
      readStdin: () => Promise.resolve(overrides.stdin ?? ''),
      // 重试不等真的时间过去，测试里每次重试立即发生。
      sleep: () => Promise.resolve(),
    };
    return runCommand(argv, dependencies);
  };
  return {
    sandbox,
    stdout,
    stderr,
    run,
    outputText: () => stdout.join(''),
    errorText: () => stderr.join(''),
  };
}
