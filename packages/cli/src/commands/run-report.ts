import type {
  Cost,
  ErrorKind,
  FinishReason,
  GatewayEvent,
  HarnessError,
  ResolvedModel,
  Usage,
} from '@xiaolu-agent/core';

import type { CliOutput } from '../runtime.js';

const LINE_FEED = String.fromCharCode(10);
const MILLISECONDS_PER_SECOND = 1000;
/** 金额最多保留的小数位数。 */
const COST_DECIMALS = 6;
const COST_UNIT_SCALE = 10 ** COST_DECIMALS;

/** `run` 的过程输出：跳过某个回退模型的说明、重试与回退各一行。`--json` 时这些都不写，只留进 diagnostics。 */
export interface RunProgressOutput {
  /** 一行过程说明。 */
  note(line: string): void;
  /** 转交网关的诊断事件：记一份，并按类型写成重试 / 回退行。 */
  observe(event: GatewayEvent): void;
  /** 到目前为止收到的全部诊断事件。 */
  readonly diagnostics: readonly GatewayEvent[];
}

/** quiet 为 true（`--json`）时过程行不写到标准错误。 */
export function createRunProgressOutput(output: CliOutput, quiet: boolean): RunProgressOutput {
  const diagnostics: GatewayEvent[] = [];
  // 每次尝试前网关先报 attempt（带总尝试数），紧接着的 retry 事件沿用它。
  let maxAttemptsOfCurrentModel = 0;
  return {
    diagnostics,
    note(line) {
      if (!quiet) output.writeStderr(line + LINE_FEED);
    },
    observe(event) {
      diagnostics.push(event);
      if (quiet) return;
      if (event.type === 'attempt') {
        maxAttemptsOfCurrentModel = event.maxAttempts;
      } else if (event.type === 'retry') {
        const maxRetries = Math.max(1, maxAttemptsOfCurrentModel - 1);
        output.writeStderr(retryLine(event, maxRetries) + LINE_FEED);
      } else {
        output.writeStderr(fallbackLine(event) + LINE_FEED);
      }
    },
  };
}

function retryLine(
  event: Extract<GatewayEvent, { readonly type: 'retry' }>,
  maxRetries: number,
): string {
  return `↻ 重试 ${String(event.attempt)}/${String(maxRetries)}：${event.error.kind}，${formatDuration(event.delayMs)} 后`;
}

function fallbackLine(event: Extract<GatewayEvent, { readonly type: 'fallback' }>): string {
  return `⤷ 回退 → ${event.to.provider}/${event.to.model}：${event.error.kind}`;
}

/** 3.2s、0.0s；给摘要与重试行用。 */
export function formatDuration(durationMs: number): string {
  const seconds = durationMs / MILLISECONDS_PER_SECOND;
  return `${seconds.toFixed(1)}s`;
}

/** 摘要行：`glm-5.4 via zhipuai-coding-plan · 3.2s · in 12 / out 340（reasoning 210）· $0`。 */
export function summaryLine(summary: RunSummary): string {
  const tokenUsage = tokenUsageText(summary.usage);
  // 全角括号右边自带留白，紧挨着它的分隔符不再加空格。
  const costSeparator = tokenUsage.endsWith('）') ? '· ' : ' · ';
  return [
    `${summary.model} via ${summary.provider}`,
    formatDuration(summary.durationMs),
    `${tokenUsage}${costSeparator}${formatCost(summary.cost)}`,
  ].join(' · ');
}

export interface RunSummary {
  readonly provider: string;
  readonly model: string;
  readonly durationMs: number;
  readonly usage: Usage | undefined;
  readonly cost: Cost | undefined;
}

function tokenUsageText(usage: Usage | undefined): string {
  if (usage === undefined) return 'in - / out -';
  const reasoning =
    usage.reasoningTokens === undefined ? '' : `（reasoning ${String(usage.reasoningTokens)}）`;
  return `in ${String(usage.inputTokens)} / out ${String(usage.outputTokens)}${reasoning}`;
}

/** 金额为 0 显示 `$0`，非 0 最多 6 位小数，没有单价显示 `cost unknown`。 */
function formatCost(cost: Cost | undefined): string {
  if (cost === undefined) return 'cost unknown';
  const rounded = Math.round(cost.total * COST_UNIT_SCALE) / COST_UNIT_SCALE;
  return rounded === 0 ? '$0' : `$${String(rounded)}`;
}

/** 发不出请求：把原因逐条写到标准错误。 */
export function reportRunProblems(output: CliOutput, problems: readonly string[]): void {
  output.writeStderr(`请求发不出去（${String(problems.length)} 条）：${LINE_FEED}`);
  for (const problem of problems) {
    output.writeStderr(`  - ${problem}${LINE_FEED}`);
  }
}

const MODEL_ERROR_HINTS: Readonly<Record<ErrorKind, (message: string) => string>> = {
  auth: () => '认证失败：检查 key（xiaolu-agent auth login 或环境变量）',
  'rate-limit': () => '限流且重试耗尽：稍后再试或换默认模型',
  overloaded: () => '厂商过载且回退链全部失败：稍后再试',
  network: () => '网络错误或超时：检查网络、代理（NODE_USE_ENV_PROXY）',
  timeout: () => '网络错误或超时：检查网络、代理（NODE_USE_ENV_PROXY）',
  'context-overflow': () => '输入超过模型上下文窗口：缩短输入或换大窗口模型',
  'invalid-request': message => `请求被拒绝：${message}`,
  provider: message => `厂商错误：${message}`,
  cancelled: () => '已取消',
};

/** 模型错误的一行说明：先说怎么办，再带上类别与厂商的原话。 */
export function modelErrorLine(error: HarnessError): string {
  const hint = MODEL_ERROR_HINTS[error.kind](error.message);
  if (error.kind === 'invalid-request' || error.kind === 'provider' || error.kind === 'cancelled') {
    return `模型错误：${hint}`;
  }
  return `模型错误：${hint} · ${error.kind}：${error.message}`;
}

/** 一次 `run` 攒下的结果。 */
export interface RunOutcome {
  readonly text: string;
  readonly reasoning: string;
  readonly usage: Usage | undefined;
  readonly cost: Cost | undefined;
  /** 实际给出回答的模型（回退后是回退模型）；一次尝试都没发生时为 undefined。 */
  readonly servedBy: ResolvedModel | undefined;
  readonly finish: FinishReason | undefined;
  readonly durationMs: number;
}

/** `--json` 写到标准输出的那一条文档。 */
export function runResultDocument(
  outcome: RunOutcome,
  diagnostics: readonly GatewayEvent[],
): Record<string, unknown> {
  const servedBy = outcome.servedBy;
  return {
    text: outcome.text,
    reasoning: outcome.reasoning,
    usage: outcome.usage ?? null,
    cost: outcome.cost ?? null,
    model: servedBy === undefined ? null : { provider: servedBy.provider, model: servedBy.model },
    finish: outcome.finish ?? null,
    durationMs: outcome.durationMs,
    diagnostics,
  };
}
