import type { AuthStyle, ConfigSource, ProviderConfig, ProviderKind } from '@xiaolu-agent/core';
import { Command, Option } from 'commander';

import { userConfigPath } from '../config/discover.js';
import { updateUserConfig } from '../config/write.js';
import type { CommandContext } from './shared.js';
import {
  displayName,
  fail,
  loadConfigOf,
  loadConfigOrReport,
  providerEntries,
  sourceLabel,
  writeErrorLine,
  writeJson,
  writeLine,
  writeTable,
} from './shared.js';

interface AddOptions {
  readonly baseUrl?: string;
  readonly apiKeyEnv?: string;
  readonly auth?: string;
  readonly kind?: string;
  readonly yes?: boolean;
}

interface YesOption {
  readonly yes?: boolean;
}

interface JsonOption {
  readonly json?: boolean;
}

/** 命令行里能添加的线路：目前只有走 chat.completions 的两种。 */
const ADDABLE_KINDS: readonly ProviderKind[] = ['openai-compatible', 'openai'];
const AUTH_STYLES: readonly AuthStyle[] = ['bearer', 'x-api-key', 'api-key', 'none'];
const DEFAULT_KIND: ProviderKind = 'openai-compatible';
/** 与兼容线路的默认鉴权方式一致。 */
const DEFAULT_AUTH_STYLE: AuthStyle = 'bearer';
const AUTH_NONE: AuthStyle = 'none';

/** 厂商名会当配置里的键，也会出现在"厂商/模型"的写法里，所以收窄到这些字符。 */
const PROVIDER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** 环境变量名：钥匙串条目与进程环境的键都用它。 */
const ENVIRONMENT_VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SOURCE_SEPARATOR = ' + ';

export function registerProviderCommands(program: Command, context: CommandContext): void {
  const provider = program.command('provider').usage('<命令> [选项]').description('管理厂商');

  provider
    .command('add <name>')
    .usage('[选项] <厂商id>')
    .description('添加一个自定义厂商，写进用户级配置')
    .requiredOption('--base-url <url>', 'OpenAI 兼容接口的地址，如 https://api.example.com/v1')
    .option('--api-key-env <ENV>', 'key 所在的环境变量名')
    .addOption(new Option('--auth <方式>', '鉴权方式，写进 compat.auth').choices(AUTH_STYLES))
    .addOption(new Option('--kind <线路>', '线路类型').choices(ADDABLE_KINDS).default(DEFAULT_KIND))
    .option('--yes', '已存在同名厂商时不再确认，直接覆盖')
    .action((name: string, options: AddOptions) => addProvider(context, name, options));

  provider
    .command('remove <name>')
    .usage('[选项] <厂商id>')
    .description('从用户级配置删除一个厂商')
    .option('--yes', '不再确认，直接删除')
    .action((name: string, options: YesOption) => removeProvider(context, name, options));

  provider
    .command('list')
    .usage('[选项]')
    .description('查看全部厂商')
    .option('--json', '以 JSON 输出')
    .action((options: JsonOption) => {
      listProviders(context, options);
    });
}

async function addProvider(
  context: CommandContext,
  name: string,
  options: AddOptions,
): Promise<void> {
  const { dependencies } = context;
  const { output } = dependencies;

  // 先查命令本身写得对不对，再去读配置。
  const kind = options.kind ?? DEFAULT_KIND;
  const isAddableKind = ADDABLE_KINDS.some(candidate => candidate === kind);
  const requestedAuthStyle = authStyleOf(options.auth);
  const apiKeyEnv = options.apiKeyEnv;
  if (!PROVIDER_NAME_PATTERN.test(name)) {
    fail(context, `厂商名只能有字母、数字、点、下划线和短横线，且以字母或数字开头：${name}`);
    return;
  }
  const baseUrl = options.baseUrl ?? '';
  if (!isHttpUrl(baseUrl)) {
    fail(context, `--base-url 要以 http:// 或 https:// 开头：${baseUrl}`);
    return;
  }
  if (!isAddableKind) {
    fail(context, `这里只能添加 ${ADDABLE_KINDS.join(' 或 ')} 两种线路，收到的是 ${kind}`);
    return;
  }
  if (options.auth !== undefined && requestedAuthStyle === undefined) {
    fail(context, `--auth 只能是 ${AUTH_STYLES.join(' / ')}，收到的是 ${options.auth}`);
    return;
  }
  if (kind === 'openai' && options.auth !== undefined) {
    fail(
      context,
      'openai 线路的鉴权方式是写死的，不能用 --auth；要自定义请用 --kind openai-compatible',
    );
    return;
  }
  if (apiKeyEnv !== undefined && !ENVIRONMENT_VARIABLE_NAME_PATTERN.test(apiKeyEnv)) {
    fail(context, `环境变量名只能有字母、数字、下划线，且不以数字开头：${apiKeyEnv}`);
    return;
  }
  const authStyle: AuthStyle = requestedAuthStyle ?? DEFAULT_AUTH_STYLE;
  const usesKey = authStyle !== AUTH_NONE;
  // 不写 apiKeyEnv 的厂商过不了配置校验，与其写进去让之后的每条命令都报错，不如现在就说清楚。
  if (usesKey && apiKeyEnv === undefined) {
    fail(
      context,
      '这个厂商需要 key：请补 --api-key-env <环境变量名>；不需要 key 的厂商请加 --auth none',
    );
    return;
  }

  const loaded = loadConfigOrReport(context);
  if (loaded === undefined) return;

  const existing = loaded.merged.config.providers?.[name];
  if (existing !== undefined) {
    const origin = describeOrigin(loaded.providerOrigins[name]?.layers ?? []);
    if (options.yes !== true) {
      if (!dependencies.isTTY) {
        fail(context, `已经有一个叫 ${name} 的厂商（${origin}）；确认覆盖请加 --yes`);
        return;
      }
      const confirmed = await dependencies.prompt.confirm(
        `已经有一个叫 ${name} 的厂商（${origin}）。要在用户级配置里覆盖它吗？`,
      );
      if (!confirmed) {
        writeLine(output, '已取消，没有改动。');
        return;
      }
    }
  }

  const provider: Record<string, unknown> = { kind, baseUrl };
  if (apiKeyEnv !== undefined) provider['apiKeyEnv'] = apiKeyEnv;
  if (kind === 'openai-compatible' && options.auth !== undefined) {
    provider['compat'] = { auth: authStyle };
  }
  updateUserConfig(userConfigPath(dependencies), edit => {
    edit.set(['providers', name], provider);
  });

  writeLine(
    output,
    existing === undefined
      ? `已添加厂商 ${name}（${kind}，${baseUrl}）。`
      : `已在用户级配置里覆盖厂商 ${name}（${kind}，${baseUrl}）。`,
  );
  writeLine(output, `如需声明模型能力，编辑用户级配置的 providers.${name}，示例见 README。`);
  if (usesKey) {
    const keyHint = apiKeyEnv === undefined ? '' : `（读的是环境变量 ${apiKeyEnv}）`;
    writeLine(output, `接着存 key：xiaolu-agent auth login ${name}${keyHint}。`);
  }
}

async function removeProvider(
  context: CommandContext,
  name: string,
  options: YesOption,
): Promise<void> {
  const { dependencies } = context;
  const { output } = dependencies;

  const loaded = loadConfigOrReport(context);
  if (loaded === undefined) return;

  const origin = loaded.providerOrigins[name];
  const isUserDefined = origin?.layers.includes('user') === true;
  if (!isUserDefined) {
    fail(
      context,
      origin === undefined
        ? `找不到厂商 ${name}；用 xiaolu-agent provider list 查看全部厂商`
        : `厂商 ${name} 来自${describeOrigin(origin.layers)}，不是用户级配置添加的，删不掉；要改它只能用同名厂商覆盖`,
    );
    return;
  }
  if (options.yes !== true) {
    if (!dependencies.isTTY) {
      fail(context, `确认删除厂商 ${name} 请加 --yes`);
      return;
    }
    const confirmed = await dependencies.prompt.confirm(`要从用户级配置删除厂商 ${name} 吗？`);
    if (!confirmed) {
      writeLine(output, '已取消，没有改动。');
      return;
    }
  }

  updateUserConfig(userConfigPath(dependencies), edit => {
    edit.remove(['providers', name]);
  });
  writeLine(output, `已从用户级配置删除厂商 ${name}。`);

  // 别名或任务可能还在引用它，删完再看一眼配置还成不成立。
  const reloaded = loadConfigOf(dependencies);
  if (reloaded.issues.length > 0) {
    writeErrorLine(
      output,
      `删除后配置里有 ${String(reloaded.issues.length)} 条问题（别名或任务可能还在引用它）：`,
    );
    for (const issue of reloaded.issues) {
      writeErrorLine(output, `  - ${issue.path}：${issue.message}`);
    }
  }
}

function listProviders(context: CommandContext, options: JsonOption): void {
  const { dependencies } = context;
  const loaded = loadConfigOrReport(context);
  if (loaded === undefined) return;

  const rows = providerEntries(loaded).map(([id, provider]) => ({
    id,
    provider,
    origin: loaded.providerOrigins[id],
  }));

  if (options.json === true) {
    writeJson(
      dependencies.output,
      rows.map(({ id, provider, origin }) => ({
        id,
        name: provider.name ?? null,
        kind: provider.kind,
        baseUrl: provider.baseUrl ?? null,
        models: (provider.models ?? []).length,
        sources: origin?.layers ?? [],
      })),
    );
    return;
  }
  writeTable(
    dependencies.output,
    ['厂商', '线路', '地址', '模型数', '来源'],
    rows.map(({ id, provider, origin }) => [
      displayName(id, provider),
      provider.kind,
      provider.baseUrl ?? '-',
      describeModelCount(provider),
      describeOrigin(origin?.layers ?? []),
    ]),
  );
}

/** 有模型表就报个数；不带模型表的 chat.completions 线路对任意模型 id 都开放。 */
function describeModelCount(provider: ProviderConfig): string {
  const count = (provider.models ?? []).length;
  if (count > 0) return String(count);
  const isOpenLine = provider.kind === 'openai' || provider.kind === 'openai-compatible';
  return isOpenLine ? '任意' : '-';
}

function describeOrigin(layers: readonly ConfigSource[]): string {
  return layers.length === 0 ? '来源未知' : layers.map(sourceLabel).join(SOURCE_SEPARATOR);
}

/** 用户给的鉴权方式对不对；没给时是 undefined。 */
function authStyleOf(value: string | undefined): AuthStyle | undefined {
  return AUTH_STYLES.find(style => style === value);
}

function isHttpUrl(value: string): boolean {
  const lowerCased = value.toLowerCase();
  return (
    (lowerCased.startsWith('http://') || lowerCased.startsWith('https://')) && URL.canParse(value)
  );
}
