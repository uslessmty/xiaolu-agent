import type {
  HarnessConfig,
  ModelAlias,
  ModelCatalog,
  ResolvedModelWithProfile,
} from '@xiaolu-agent/core';
import { createModelCatalog, isConfigError } from '@xiaolu-agent/core';
import { Command } from 'commander';

import type { CredentialStatus } from '../auth/status.js';
import { describeCredentialStatus } from '../auth/status.js';
import type { LoadedConfig } from '../config/load.js';
import type { CliDependencies } from '../runtime.js';
import type { CommandContext } from './shared.js';
import {
  joinLines,
  loadConfigOf,
  lookupCredentialStatus,
  sourceLabel,
  writeJson,
  writeLine,
} from './shared.js';

interface CheckOptions {
  readonly printMerged?: boolean;
}

/** 退出码：配置有问题时用它。 */
const EXIT_CONFIGURATION_PROBLEM = 2;
const PRIMARY_ROLE = '主模型';
const FALLBACK_ROLE_PREFIX = '回退 ';

export function registerConfigCommands(program: Command, context: CommandContext): void {
  program
    .command('config')
    .usage('<命令> [选项]')
    .description('查看与检查配置')
    .command('check')
    .usage('[选项]')
    .description('列出配置层、配置问题、别名、任务与凭证情况')
    .option('--print-merged', '把合并后的配置以 JSON 打到标准输出（不含密钥）')
    .action((options: CheckOptions) => checkConfig(context, options));
}

async function checkConfig(context: CommandContext, options: CheckOptions): Promise<void> {
  const { dependencies } = context;
  const loaded = loadConfigOf(dependencies);

  if (options.printMerged === true) {
    writeJson(dependencies.output, loaded.merged.config);
  } else {
    const lines = await renderConfigReport(loaded, dependencies);
    writeLine(dependencies.output, joinLines(lines));
  }

  if (loaded.issues.length > 0) context.exit(EXIT_CONFIGURATION_PROBLEM);
}

async function renderConfigReport(
  loaded: LoadedConfig,
  dependencies: CliDependencies,
): Promise<string[]> {
  const config = loaded.merged.config;
  const lines: string[] = ['配置层：'];
  for (const layer of loaded.layers) {
    lines.push(`  - ${layer.path}（${sourceLabel(layer.source)}）`);
  }
  lines.push('');

  if (loaded.issues.length === 0) {
    lines.push('配置问题：无');
  } else {
    lines.push(`配置问题（${String(loaded.issues.length)} 条）：`);
    for (const issue of loaded.issues) lines.push(`  - ${issue.path}：${issue.message}`);
  }
  lines.push('');

  const aliases = Object.entries(config.models ?? {});
  lines.push(aliases.length === 0 ? '别名：无' : '别名：');
  for (const [alias, definition] of aliases) {
    lines.push(`  - ${alias} → ${describeAlias(definition)}`);
  }
  const tasks = Object.entries(config.tasks ?? {});
  lines.push(tasks.length === 0 ? '任务：无' : '任务：');
  for (const [task, reference] of tasks) lines.push(`  - ${task} → ${reference}`);
  lines.push('');

  const warnings = [...loaded.warnings];
  lines.push(...(await renderCredentials(config, dependencies, warnings)));
  lines.push(warnings.length === 0 ? '警告：无' : `警告（${String(warnings.length)} 条）：`);
  for (const warning of warnings) lines.push(`  - ${warning}`);
  return lines;
}

function describeAlias(definition: ModelAlias): string {
  const fallbacks = definition.fallbacks ?? [];
  return fallbacks.length === 0
    ? definition.use
    : `${definition.use}（回退：${fallbacks.join('、')}）`;
}

/** 一条引用（别名，或任务里直接写的模型）解析出来的整条链，每个成员带上它的角色。 */
type ChainMember = readonly [role: string, model: ResolvedModelWithProfile];

/**
 * 每条引用链上的模型，key 配没配。缺凭证不是错误，只进警告：
 * 主模型缺凭证时发请求前就会停下，回退模型缺凭证时那一个会被跳过。
 */
async function renderCredentials(
  config: HarnessConfig,
  dependencies: CliDependencies,
  warnings: string[],
): Promise<string[]> {
  const aliasTable = config.models ?? {};
  const directTaskReferences = Object.entries(config.tasks ?? {}).filter(
    ([, reference]) => !Object.hasOwn(aliasTable, reference),
  );
  const roots = [
    ...Object.keys(aliasTable).map(alias => ({ label: `别名 ${alias}`, reference: alias })),
    ...directTaskReferences.map(([task, reference]) => ({ label: `任务 ${task}`, reference })),
  ];
  if (roots.length === 0) {
    return ['凭证：没有别名与任务，没有要检查的引用。', ''];
  }

  const catalog = createModelCatalog(config);
  const statusCache = new Map<string, Promise<CredentialStatus>>();
  const statusOfProvider = (providerId: string): Promise<CredentialStatus> | undefined => {
    const provider = config.providers?.[providerId];
    if (provider === undefined) return undefined;
    const cached = statusCache.get(providerId);
    if (cached !== undefined) return cached;
    const status = lookupCredentialStatus(provider, dependencies);
    statusCache.set(providerId, status);
    return status;
  };

  const lines = ['凭证：'];
  for (const root of roots) {
    const chain = resolveChain(catalog, root.reference);
    if (chain === undefined) continue; // 解析不了的问题已经列在"配置问题"里。
    lines.push(`  ${root.label}`);
    for (const [role, member] of chainMembers(chain)) {
      const where = `${member.provider}/${member.model}`;
      const status = await statusOfProvider(member.provider);
      if (status === undefined) {
        lines.push(`    ${role}  ${where}  找不到这个厂商`);
        continue;
      }
      lines.push(`    ${role}  ${where}  ${describeCredentialStatus(status)}`);
      warnings.push(...credentialWarnings(root.label, role, where, member.provider, status));
    }
  }
  lines.push('');
  return lines;
}

function resolveChain(
  catalog: ModelCatalog,
  reference: string,
): ReturnType<ModelCatalog['aliasChain']> | undefined {
  try {
    return catalog.aliasChain(reference);
  } catch (error) {
    if (isConfigError(error)) return undefined;
    throw error;
  }
}

function chainMembers(chain: ReturnType<ModelCatalog['aliasChain']>): readonly ChainMember[] {
  return [
    [PRIMARY_ROLE, chain.primary],
    ...chain.fallbacks.map((model, index): ChainMember => [
      `${FALLBACK_ROLE_PREFIX}${String(index + 1)}`,
      model,
    ]),
  ];
}

function credentialWarnings(
  rootLabel: string,
  role: string,
  where: string,
  providerId: string,
  status: CredentialStatus,
): string[] {
  const subject = `${rootLabel} 的${role} ${where}`;
  if (status.state === 'missing') {
    return [
      role === PRIMARY_ROLE
        ? `${subject} 没有凭证；运行前先 xiaolu-agent auth login ${providerId}`
        : `${subject} 没有凭证；用到它时这个模型会被跳过`,
    ];
  }
  if (status.state === 'rejected') {
    return [`${subject}：${describeCredentialStatus(status)}；运行时会报配置错误`];
  }
  return [];
}
