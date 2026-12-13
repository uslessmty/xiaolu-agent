import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const CONFIG_DIRECTORY = '.xiaolu-agent';
const CONFIG_FILE_NAME = 'config.json';
/** 设了它就用它替代 home 目录（用户级配置与 .env 都跟着走）。 */
const HOME_OVERRIDE_VARIABLE = 'XIAOLU_AGENT_HOME';

export interface UserDirectoryOptions {
  readonly env: Record<string, string | undefined>;
  readonly homeDir: string;
}

export interface ProjectConfigSearchOptions {
  readonly cwd: string;
  readonly homeDir: string;
}

/** 用户目录下的 `.xiaolu-agent`：配置文件与 .env 都放在这里；`XIAOLU_AGENT_HOME` 替代的是 home 目录。 */
export function userDirectory(options: UserDirectoryOptions): string {
  const override = options.env[HOME_OVERRIDE_VARIABLE];
  const home = override !== undefined && override.length > 0 ? override : options.homeDir;
  return join(home, CONFIG_DIRECTORY);
}

/** 用户级配置的路径：`${XIAOLU_AGENT_HOME ?? homeDir}/.xiaolu-agent/config.json`。 */
export function userConfigPath(options: UserDirectoryOptions): string {
  return join(userDirectory(options), CONFIG_FILE_NAME);
}

/**
 * 从 cwd 逐级向上找第一份 `.xiaolu-agent/config.json`，只取最近的一份。
 * 不把 home 目录本身算进去（那是用户级配置的位置）；走到文件系统根还没有就停。
 */
export function findProjectConfig(options: ProjectConfigSearchOptions): string | undefined {
  const home = resolve(options.homeDir);
  let directory = resolve(options.cwd);
  for (;;) {
    if (directory === home) return undefined;
    const candidate = join(directory, CONFIG_DIRECTORY, CONFIG_FILE_NAME);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}
