import { parseArgs } from 'node:util';

export * from './auth/dotenv.js';
export * from './auth/inject.js';
export * from './auth/keychain.js';
export * from './auth/store.js';
export * from './config/discover.js';
export * from './config/jsonc.js';
export * from './config/load.js';
export * from './config/schema/index.js';

export interface CliOutput {
  readonly writeStdout: (text: string) => void;
  readonly writeStderr: (text: string) => void;
}

export interface CliDependencies {
  /** 打印在 `--version` 后面的版本号，来自 cli 包自己的 package.json。 */
  readonly version: string;
  readonly output: CliOutput;
}

export const USAGE = `xiaolu-agent <command> [options]

选项：
  --version, -v    打印版本号
`;

/** 解析命令行参数并执行对应动作，返回进程退出码。只通过 dependencies 与外界交互。 */
export function run(argv: readonly string[], dependencies: CliDependencies): number {
  const versionRequested = parseVersionFlag(argv);
  if (versionRequested === 'unknown-option') {
    dependencies.output.writeStderr(USAGE);
    return 1;
  }
  if (versionRequested) {
    dependencies.output.writeStdout(`${dependencies.version}\n`);
    return 0;
  }
  dependencies.output.writeStderr(USAGE);
  return 1;
}

function parseVersionFlag(argv: readonly string[]): boolean | 'unknown-option' {
  try {
    const { values } = parseArgs({
      args: [...argv],
      options: { version: { type: 'boolean', short: 'v' } },
      allowPositionals: true,
    });
    return values.version === true;
  } catch {
    return 'unknown-option';
  }
}
