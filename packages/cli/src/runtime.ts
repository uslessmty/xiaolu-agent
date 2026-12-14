import type { CredentialStore } from './auth/store.js';

export interface CliOutput {
  readonly writeStdout: (text: string) => void;
  readonly writeStderr: (text: string) => void;
}

/** 交互选择里的一项。 */
export interface SelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly hint?: string | undefined;
}

/** 交互提问的最小接口。生产用 @clack/prompts；测试注入按脚本回答的实现。 */
export interface PromptAdapter {
  /** 返回 undefined 表示用户取消。 */
  select<T extends string>(
    title: string,
    options: readonly SelectOption<T>[],
  ): Promise<T | undefined>;
  /** 返回 undefined 表示用户取消。 */
  password(title: string): Promise<string | undefined>;
  confirm(title: string): Promise<boolean>;
}

/** 命令与外界打交道的全部通道；命令实现只经它与进程、终端、凭证存储交互。 */
export interface CliDependencies {
  /** 打印在 `--version` 后面的版本号，来自 cli 包自己的 package.json。 */
  readonly version: string;
  readonly output: CliOutput;
  /** 会被写回：钥匙串或 .env 里取到的 key 写进这里，之后适配器按环境变量名读。 */
  readonly env: Record<string, string | undefined>;
  readonly homeDir: string;
  readonly cwd: string;
  readonly platform: NodeJS.Platform;
  /** 标准输出是不是终端；不是终端就不发起交互提问。 */
  readonly isTTY: boolean;
  readonly fetch: typeof globalThis.fetch;
  readonly prompt: PromptAdapter;
  readonly credentialStore: CredentialStore;
  readonly now: () => number;
  /** Ctrl-C：生产接 SIGINT，测试直接调用 handler。 */
  readonly onInterrupt: (handler: () => void) => void;
  /** 把标准输入一次读完；`auth login --api-key-stdin` 用。 */
  readonly readStdin: () => Promise<string>;
  /** 重试间隔的等待；缺省真实等待，测试注入立即返回的实现。 */
  readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** 一行用法摘要；完整帮助见 `--help`。 */
export const USAGE = '用法：xiaolu-agent <命令> [选项]。运行 xiaolu-agent --help 查看全部命令。';
