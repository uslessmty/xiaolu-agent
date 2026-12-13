import type { ModelProfile, ProviderConfig } from '@xiaolu-agent/core';
import { Command } from 'commander';

import { dotenvPath } from '../auth/dotenv.js';
import {
  credentialStateOfJson,
  describeCredentialStatus,
  providerNeedsApiKey,
} from '../auth/status.js';
import { userConfigPath } from '../config/discover.js';
import type { LoadedConfig } from '../config/load.js';
import { updateUserConfig } from '../config/write.js';
import { formatCount } from '../ui/format.js';
import type { CommandContext } from './shared.js';
import {
  displayName,
  fail,
  loadConfigOf,
  loadConfigOrReport,
  lookupCredentialStatus,
  messageOf,
  providerEntries,
  reportIssues,
  writeErrorLine,
  writeJson,
  writeLine,
  writeTable,
} from './shared.js';

type ProviderEntry = readonly [string, ProviderConfig];

interface LoginOptions {
  readonly apiKeyStdin?: boolean;
}

interface JsonOption {
  readonly json?: boolean;
}

/** 登录时默认模型用的别名与任务名。 */
const DEFAULT_MODEL_ALIAS = 'main';
const LOOP_TASK = 'loop';

export function registerAuthCommands(program: Command, context: CommandContext): void {
  const auth = program.command('auth').usage('<命令> [选项]').description('管理厂商的 API key');

  auth
    .command('login [provider]')
    .usage('[选项] [厂商id]')
    .description('存入某个厂商的 key，可以顺手设默认模型')
    .option('--api-key-stdin', '从标准输入读 key（脚本里用）')
    .action((provider: string | undefined, options: LoginOptions) =>
      login(context, provider, options),
    );

  auth
    .command('logout [provider]')
    .usage('[选项] [厂商id]')
    .description('删除存过的 key')
    .action((provider: string | undefined) => logout(context, provider));

  auth
    .command('list')
    .usage('[选项]')
    .description('查看每个厂商的 key 从哪里来')
    .option('--json', '以 JSON 输出')
    .action((options: JsonOption) => listCredentials(context, options));
}

async function login(
  context: CommandContext,
  providerId: string | undefined,
  options: LoginOptions,
): Promise<void> {
  const { dependencies } = context;
  const loaded = loadConfigOrReport(context);
  if (loaded === undefined) return;

  const picked = await pickProvider(
    context,
    loaded,
    providerId,
    '要给哪个厂商存 key？',
    'xiaolu-agent auth login zhipuai-coding-plan',
  );
  if (picked === undefined) return;
  const [id, provider] = picked;

  const envName = provider.apiKeyEnv;
  if (!providerNeedsApiKey(provider) || envName === undefined) {
    writeLine(dependencies.output, `${displayName(id, provider)} 不需要 key。`);
    return;
  }

  const key = await readKey(context, id, provider, options);
  if (key === undefined) return;

  let location: 'dotenv' | 'keychain';
  try {
    location = await dependencies.credentialStore.set(envName, key);
  } catch (error) {
    fail(context, `没有存进去：${messageOf(error)}`);
    return;
  }
  writeLine(
    dependencies.output,
    location === 'keychain'
      ? `已把 ${envName} 存进钥匙串。`
      : `已把 ${envName} 存进 ${dotenvPath(dependencies)}（权限 600）。`,
  );

  await offerDefaultModel(
    context,
    id,
    provider,
    loaded.merged.config.models?.[DEFAULT_MODEL_ALIAS]?.use,
  );
}

/**
 * 用户点了哪个厂商：给了名字就直接找，否则列出来让用户选。
 * 找不到、用户取消或当前不是终端时，已经把原因说清并设好退出码，返回 undefined。
 */
async function pickProvider(
  context: CommandContext,
  loaded: LoadedConfig,
  providerId: string | undefined,
  title: string,
  commandExample: string,
): Promise<ProviderEntry | undefined> {
  const { dependencies } = context;
  if (providerId !== undefined) {
    const provider = loaded.merged.config.providers?.[providerId];
    if (provider === undefined) {
      fail(context, `找不到厂商 ${providerId}；用 xiaolu-agent auth list 查看全部厂商`);
      return undefined;
    }
    return [providerId, provider];
  }

  if (!dependencies.isTTY) {
    fail(context, `当前不是终端，没法选厂商；请直接写出厂商名，如 ${commandExample}`);
    return undefined;
  }
  const options = await Promise.all(
    providerEntries(loaded).map(async ([id, provider]) => ({
      value: id,
      label: `${displayName(id, provider)}（${describeCredentialStatus(
        await lookupCredentialStatus(provider, dependencies),
      )}）`,
      hint: provider.apiKeyEnv,
    })),
  );
  const choice = await dependencies.prompt.select(title, options);
  if (choice === undefined) {
    fail(context, '已取消。');
    return undefined;
  }
  const picked = providerEntries(loaded).find(([id]) => id === choice);
  if (picked === undefined) {
    fail(context, `找不到厂商 ${choice}`);
    return undefined;
  }
  return picked;
}

/** 拿到要存的 key：从标准输入读，或让用户粘贴。拿不到时已经设好退出码，返回 undefined。 */
async function readKey(
  context: CommandContext,
  providerId: string,
  provider: ProviderConfig,
  options: LoginOptions,
): Promise<string | undefined> {
  const { dependencies } = context;

  if (options.apiKeyStdin === true) {
    const fromStdin = (await dependencies.readStdin()).trim();
    if (fromStdin.length === 0) {
      fail(context, '标准输入里没有读到 key');
      return undefined;
    }
    return fromStdin;
  }

  if (!dependencies.isTTY) {
    fail(context, '当前不是终端，没法输入 key；脚本里请用 --api-key-stdin');
    return undefined;
  }
  const typed = await dependencies.prompt.password(
    `粘贴 ${displayName(providerId, provider)} 的 key`,
  );
  if (typed === undefined) {
    fail(context, '已取消，没有保存。');
    return undefined;
  }
  const trimmed = typed.trim();
  if (trimmed.length === 0) {
    fail(context, 'key 不能为空');
    return undefined;
  }
  return trimmed;
}

/** key 存好之后，问用户要不要顺手把默认模型设成这个厂商的某个模型。 */
async function offerDefaultModel(
  context: CommandContext,
  providerId: string,
  provider: ProviderConfig,
  currentDefaultUse: string | undefined,
): Promise<void> {
  const { dependencies } = context;
  const { output } = dependencies;

  if (!dependencies.isTTY) {
    writeLine(
      output,
      `当前不是终端，没有设置默认模型；需要时编辑用户级配置的 models.${DEFAULT_MODEL_ALIAS} 与 tasks.${LOOP_TASK}。`,
    );
    return;
  }
  const models = provider.models ?? [];
  if (models.length === 0) {
    writeLine(output, `${providerId} 没有模型表，跳过设置默认模型。`);
    return;
  }

  const question =
    currentDefaultUse === undefined
      ? `要把 ${providerId} 下的一个模型设为默认模型吗？`
      : `已经有默认模型 ${currentDefaultUse}；要换成 ${providerId} 下的模型吗？`;
  if (!(await dependencies.prompt.confirm(question))) return;

  const modelId = await dependencies.prompt.select(
    '用哪个模型做默认模型？',
    models.map(model => ({
      value: model.id,
      label: model.id,
      hint: describeModelSize(model),
    })),
  );
  if (modelId === undefined) {
    writeErrorLine(output, '已取消，默认模型没有改。');
    return;
  }

  const use = `${providerId}/${modelId}`;
  updateUserConfig(userConfigPath(dependencies), edit => {
    edit.set(['models', DEFAULT_MODEL_ALIAS], { use });
    edit.set(['tasks', LOOP_TASK], DEFAULT_MODEL_ALIAS);
  });
  writeLine(output, `已把默认模型设为 ${use}（别名 ${DEFAULT_MODEL_ALIAS}，任务 ${LOOP_TASK}）。`);

  // 复查一遍：项目级配置里如果也定义了默认模型或任务，用户级的这份设置不会生效。
  const reloaded = loadConfigOf(dependencies);
  if (reloaded.issues.length > 0) {
    reportIssues(output, reloaded.issues);
    context.exit(2);
    return;
  }
  const effective = reloaded.merged.config;
  const tookEffect =
    effective.tasks?.[LOOP_TASK] === DEFAULT_MODEL_ALIAS &&
    effective.models?.[DEFAULT_MODEL_ALIAS]?.use === use;
  if (!tookEffect) {
    writeErrorLine(output, '注意：项目级配置里也定义了默认模型或任务，用户级的这份设置不会生效。');
  }
}

function describeModelSize(model: ModelProfile): string {
  return `上下文 ${formatCount(model.contextWindow)} · 最大输出 ${formatCount(model.maxOutputTokens)}`;
}

async function logout(context: CommandContext, providerId: string | undefined): Promise<void> {
  const { dependencies } = context;
  const loaded = loadConfigOrReport(context);
  if (loaded === undefined) return;

  let picked: ProviderEntry | undefined;
  if (providerId !== undefined) {
    const provider = loaded.merged.config.providers?.[providerId];
    if (provider === undefined) {
      fail(context, `找不到厂商 ${providerId}；用 xiaolu-agent auth list 查看全部厂商`);
      return;
    }
    picked = [providerId, provider];
  } else {
    picked = await pickStoredProvider(context, loaded);
    if (picked === undefined) return;
  }

  const [id, provider] = picked;
  const envName = provider.apiKeyEnv;
  if (!providerNeedsApiKey(provider) || envName === undefined) {
    writeLine(dependencies.output, `${displayName(id, provider)} 不需要 key，没有可退出的凭证。`);
    return;
  }
  try {
    await dependencies.credentialStore.delete(envName);
  } catch (error) {
    fail(context, `没有删干净：${messageOf(error)}`);
    return;
  }
  writeLine(
    dependencies.output,
    `已删除 ${id} 的凭证（钥匙串与 .env 都清了一遍）。环境变量 ${envName} 里如果设了值，那一份不会被动。`,
  );
}

/** 让用户从"存过 key 的厂商"里选一个；没有可退出的、用户取消或不是终端时返回 undefined。 */
async function pickStoredProvider(
  context: CommandContext,
  loaded: LoadedConfig,
): Promise<ProviderEntry | undefined> {
  const { dependencies } = context;
  const stored: ProviderEntry[] = [];
  for (const [id, provider] of providerEntries(loaded)) {
    if (!providerNeedsApiKey(provider)) continue;
    const status = await lookupCredentialStatus(provider, dependencies);
    const hasCredential =
      status.state === 'env' || status.state === 'keychain' || status.state === 'dotenv';
    if (hasCredential) stored.push([id, provider]);
  }
  if (stored.length === 0) {
    writeLine(dependencies.output, '没有存过任何厂商的 key。');
    return undefined;
  }
  if (!dependencies.isTTY) {
    fail(
      context,
      '当前不是终端，没法选厂商；请直接写出厂商名，如 xiaolu-agent auth logout zhipuai-coding-plan',
    );
    return undefined;
  }
  const choice = await dependencies.prompt.select(
    '要退出哪个厂商？',
    stored.map(([id, provider]) => ({
      value: id,
      label: displayName(id, provider),
      hint: provider.apiKeyEnv,
    })),
  );
  if (choice === undefined) {
    fail(context, '已取消。');
    return undefined;
  }
  return stored.find(([id]) => id === choice);
}

async function listCredentials(context: CommandContext, options: JsonOption): Promise<void> {
  const { dependencies } = context;
  const loaded = loadConfigOrReport(context);
  if (loaded === undefined) return;

  const rows = [];
  for (const [id, provider] of providerEntries(loaded)) {
    rows.push({
      id,
      name: provider.name ?? null,
      apiKeyEnv: provider.apiKeyEnv ?? null,
      status: await lookupCredentialStatus(provider, dependencies),
    });
  }

  if (options.json === true) {
    writeJson(
      dependencies.output,
      rows.map(row => ({
        id: row.id,
        name: row.name,
        apiKeyEnv: row.apiKeyEnv,
        source: credentialStateOfJson(row.status),
      })),
    );
    return;
  }
  writeTable(
    dependencies.output,
    ['厂商', '名称', '环境变量', 'key 来源'],
    rows.map(row => [
      row.id,
      row.name ?? '-',
      row.apiKeyEnv ?? '-',
      describeCredentialStatus(row.status),
    ]),
  );
}
