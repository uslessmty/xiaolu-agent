import type { ConfigIssue, ConfigSource, ProviderConfig } from '@xiaolu-agent/core';

import type { CredentialStatus } from '../auth/status.js';
import { credentialStatusOf } from '../auth/status.js';
import type { LoadedConfig } from '../config/load.js';
import { loadConfig } from '../config/load.js';
import type { CliDependencies, CliOutput } from '../runtime.js';
import { renderTable } from '../ui/table.js';

/** 命令执行时拿到的东西：全部依赖，外加一个设定退出码的口子。 */
export interface CommandContext {
  readonly dependencies: CliDependencies;
  /** 设定这次命令的退出码；不调用就是 0。 */
  exit(code: number): void;
}

const LINE_FEED = String.fromCharCode(10);
const EXIT_CONFIGURATION_PROBLEM = 2;
const EXIT_FAILURE = 1;
const CONFIG_SOURCE_LABELS: Readonly<Record<ConfigSource, string>> = {
  builtin: '内置',
  user: '用户',
  project: '项目',
  cli: '命令行',
};

export function loadConfigOf(dependencies: CliDependencies): LoadedConfig {
  return loadConfig({
    env: dependencies.env,
    homeDir: dependencies.homeDir,
    cwd: dependencies.cwd,
  });
}

/** 读配置；有问题就逐条打到 stderr、把退出码设成 2，并返回 undefined。 */
export function loadConfigOrReport(context: CommandContext): LoadedConfig | undefined {
  const loaded = loadConfigOf(context.dependencies);
  if (loaded.issues.length > 0) {
    reportIssues(context.dependencies.output, loaded.issues);
    context.exit(EXIT_CONFIGURATION_PROBLEM);
    return undefined;
  }
  return loaded;
}

export function reportIssues(output: CliOutput, issues: readonly ConfigIssue[]): void {
  writeErrorLine(output, `配置有问题（${String(issues.length)} 条）：`);
  for (const issue of issues) {
    writeErrorLine(output, `  - ${issue.path}：${issue.message}`);
  }
  writeErrorLine(output, '  用 xiaolu-agent config check 查看完整情况。');
}

/** 合并后的厂商表，保持配置里的顺序。 */
export function providerEntries(
  loaded: LoadedConfig,
): readonly (readonly [string, ProviderConfig])[] {
  return Object.entries(loaded.merged.config.providers ?? {});
}

/** 展示名：有别名时是"id  名称"，否则就是 id。 */
export function displayName(id: string, provider: ProviderConfig): string {
  return provider.name === undefined ? id : `${id}  ${provider.name}`;
}

export function lookupCredentialStatus(
  provider: ProviderConfig,
  dependencies: CliDependencies,
): Promise<CredentialStatus> {
  return credentialStatusOf(provider, {
    env: dependencies.env,
    store: dependencies.credentialStore,
  });
}

export function sourceLabel(source: ConfigSource): string {
  return CONFIG_SOURCE_LABELS[source];
}

export function writeLine(output: CliOutput, text: string): void {
  output.writeStdout(text + LINE_FEED);
}

export function writeErrorLine(output: CliOutput, text: string): void {
  output.writeStderr(text + LINE_FEED);
}

export function writeJson(output: CliOutput, value: unknown): void {
  output.writeStdout(JSON.stringify(value, null, 2) + LINE_FEED);
}

export function writeTable(
  output: CliOutput,
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): void {
  output.writeStdout(renderTable(headers, rows));
}

/** 这一步做不下去：把原因写到 stderr，并把退出码设成 1。 */
export function fail(context: CommandContext, message: string): void {
  writeErrorLine(context.dependencies.output, message);
  context.exit(EXIT_FAILURE);
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function joinLines(lines: readonly string[]): string {
  return lines.join(LINE_FEED);
}
