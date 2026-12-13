import type { ConfigSource, ModelProfile } from '@xiaolu-agent/core';
import { Command } from 'commander';

import { formatCount, formatPrice } from '../ui/format.js';
import type { CommandContext } from './shared.js';
import {
  fail,
  loadConfigOrReport,
  providerEntries,
  sourceLabel,
  writeJson,
  writeLine,
  writeTable,
} from './shared.js';

interface ListOptions {
  readonly provider?: string;
  readonly json?: boolean;
}

/** 输入模态里除文本之外的四种；文本永远支持，不占这里的位置。 */
interface OptionalModality {
  /** 表头与单元格里代表它的字母。 */
  readonly letter: string;
  /** `--json` 里的名字。 */
  readonly name: string;
  readonly isSupported: (model: ModelProfile) => boolean;
}

const OPTIONAL_MODALITIES: readonly OptionalModality[] = [
  { letter: 'I', name: 'image', isSupported: model => model.supportsImageInput },
  { letter: 'V', name: 'video', isSupported: model => model.supportsVideoInput },
  { letter: 'A', name: 'audio', isSupported: model => model.supportsAudioInput },
  { letter: 'F', name: 'file', isSupported: model => model.supportsFileInput },
];
const TEXT_MODALITY = 'text';
const TEXT_MODALITY_LETTER = 'T';
const UNSUPPORTED_MODALITY_LETTER = '·';
const MODALITY_SEPARATOR = ' ';
/** 模型表一定来自某一层；万一查不到就按内置算。 */
const FALLBACK_SOURCE: ConfigSource = 'builtin';

export function registerModelsCommands(program: Command, context: CommandContext): void {
  program
    .command('models')
    .usage('<命令> [选项]')
    .description('查看可用模型')
    .command('list')
    .usage('[选项]')
    .description('列出合并后的全部模型，可以只看一个厂商')
    .option('--provider <id>', '只看这个厂商')
    .option('--json', '以 JSON 输出')
    .action((options: ListOptions) => {
      listModels(context, options);
    });
}

function listModels(context: CommandContext, options: ListOptions): void {
  const { dependencies } = context;
  const loaded = loadConfigOrReport(context);
  if (loaded === undefined) return;

  const providerId = options.provider;
  const entries = providerEntries(loaded);
  if (providerId !== undefined && !entries.some(([id]) => id === providerId)) {
    fail(context, `找不到厂商 ${providerId}；用 xiaolu-agent provider list 查看全部厂商`);
    return;
  }

  const rows = [];
  for (const [id, provider] of entries) {
    if (providerId !== undefined && id !== providerId) continue;
    const modelsFrom = loaded.providerOrigins[id]?.modelsFrom ?? FALLBACK_SOURCE;
    for (const model of provider.models ?? []) {
      rows.push({ provider: id, model, modelsFrom });
    }
  }

  if (options.json === true) {
    writeJson(
      dependencies.output,
      rows.map(({ provider, model, modelsFrom }) => ({
        provider,
        model: model.id,
        contextWindow: model.contextWindow,
        maxOutputTokens: model.maxOutputTokens,
        reasoning: model.reasoning,
        input: supportedInputModalities(model),
        cost: model.cost ?? null,
        source: modelsFrom,
      })),
    );
    return;
  }
  if (rows.length === 0) {
    writeLine(
      dependencies.output,
      providerId === undefined
        ? '没有带模型表的厂商。'
        : `${providerId} 是开放厂商，不带模型表，任意模型 id 都能用。`,
    );
    return;
  }
  writeTable(
    dependencies.output,
    ['厂商', '模型', '上下文', '最大输出', '推理', '输入 T I V A F', '价格 美元/1M', '来源'],
    rows.map(({ provider, model, modelsFrom }) => [
      provider,
      model.id,
      formatCount(model.contextWindow),
      formatCount(model.maxOutputTokens),
      model.reasoning,
      describeInputModalities(model),
      formatPrice(model.cost),
      sourceLabel(modelsFrom),
    ]),
  );
}

function supportedInputModalities(model: ModelProfile): string[] {
  const modalities = [TEXT_MODALITY];
  for (const modality of OPTIONAL_MODALITIES) {
    if (modality.isSupported(model)) modalities.push(modality.name);
  }
  return modalities;
}

/** 表格里的一格：五个字母各占一列，不支持的写成 `·`。 */
function describeInputModalities(model: ModelProfile): string {
  const letters = [
    TEXT_MODALITY_LETTER,
    ...OPTIONAL_MODALITIES.map(modality =>
      modality.isSupported(model) ? modality.letter : UNSUPPORTED_MODALITY_LETTER,
    ),
  ];
  return letters.join(MODALITY_SEPARATOR);
}
