import type {
  FinishReason,
  GatewayEvent,
  GatewayStreamOptions,
  HarnessConfig,
  ModelGateway,
  ModelRequest,
  ResolvedModel,
  ResolvedModelWithProfile,
  Usage,
} from '@xiaolu-agent/core';
import {
  createGateway,
  createModelCatalog,
  estimateCost,
  isConfigError,
  isHarnessError,
} from '@xiaolu-agent/core';
import { createProviders } from '@xiaolu-agent/models';
import { Command, InvalidArgumentError, Option } from 'commander';

import type { CredentialResolution } from '../auth/inject.js';
import { ensureCredentials } from '../auth/inject.js';
import { requiredApiKeyEnvOf } from '../auth/status.js';
import type { LoadedConfig } from '../config/load.js';
import type { CliOutput } from '../runtime.js';
import type { RunOutcome, RunProgressOutput } from './run-report.js';
import {
  createRunProgressOutput,
  modelErrorLine,
  reportRunProblems,
  runResultDocument,
  summaryLine,
} from './run-report.js';
import type { Preparation, RunOptions } from './run-request.js';
import {
  collectValues,
  describeInvalidEffort,
  isReasoningEffort,
  MEDIA_OPTIONS,
  prepareRunRequest,
  REASONING_EFFORTS,
  reasoningMismatchOf,
  unsupportedModalityOf,
} from './run-request.js';
import type { CommandContext } from './shared.js';
import { loadConfigOrReport, messageOf, writeErrorLine, writeJson } from './shared.js';

/** 退出码：配置或参数有问题，请求没有发出去。 */
const EXIT_CONFIGURATION_PROBLEM = 2;
/** 退出码：请求发出去了，但没拿到完整的回答。 */
const EXIT_MODEL_ERROR = 3;
/** 退出码：用户按 Ctrl-C 取消。 */
const EXIT_CANCELLED = 130;
/** 没给 `--task` 时用的任务名。 */
const DEFAULT_TASK = 'loop';
const LINE_FEED = String.fromCharCode(10);
const POSITIVE_INTEGER_PATTERN = /^[1-9][0-9]*$/;

export function registerRunCommands(program: Command, context: CommandContext): void {
  const command = program
    .command('run <prompt>')
    .usage('[选项] <提示词>')
    .description('向模型发一次请求，回答实时写到标准输出')
    .option('--model <别名|厂商/模型>', '用哪个模型；缺省用任务绑定的模型')
    .option('--task <任务名>', '按哪个任务找模型', DEFAULT_TASK)
    .option('--system <文本>', 'system 提示')
    .addOption(
      new Option('--max-tokens <n>', '输出长度上限（token 数）').argParser(parsePositiveInteger),
    )
    .addOption(
      new Option('--thinking <on|off>', '开或关思考')
        .argParser(parseThinkingSwitch)
        .conflicts('effort'),
    )
    .addOption(
      new Option('--effort <级别>', `按级别控制思考（${REASONING_EFFORTS.join(' / ')}）`)
        .argParser(parseReasoningEffort)
        .conflicts('thinking'),
    )
    .option('--json', '把结果以一条 JSON 写到标准输出；过程信息不写到标准错误')
    .option('--debug', '出错时连堆栈一起打印');
  for (const option of MEDIA_OPTIONS) {
    command.option(`--${option.name} <${option.placeholder}>`, option.description, collectValues);
  }
  command.action((prompt: string, options: RunOptions) => executeRun(context, prompt, options));
}

async function executeRun(
  context: CommandContext,
  prompt: string,
  options: RunOptions,
): Promise<void> {
  const { dependencies } = context;
  const json = options.json === true;
  const progress = createRunProgressOutput(dependencies.output, json);
  const answerSink = createAnswerSink(dependencies.output, json);
  const startedAt = dependencies.now();

  try {
    const request = await prepareRunRequest(prompt, options);
    if (!request.ok) {
      stopBeforeSending(context, request.problems);
      return;
    }

    const loaded = loadConfigOrReport(context);
    if (loaded === undefined) return;

    const plan = resolveRunPlan(context, loaded, request.value, options);
    if (!plan.ok) {
      stopBeforeSending(context, plan.problems);
      return;
    }

    const credentials = await loadCredentials(context, plan.value);
    if (!credentials.ok) {
      stopBeforeSending(context, credentials.problems);
      return;
    }

    const skipped = skippedFallbacksOf(plan.value, credentials.value);
    for (const entry of skipped) progress.note(`⤷ 不用回退模型 ${entry.label}：${entry.reason}`);

    const answer = await collectAnswer(context, plan.value, skipped, progress, answerSink);
    printResult(context, json, plan.value, answer, progress, answerSink, startedAt);
  } catch (error) {
    reportRunFailure(context, options, error, answerSink);
  }
}

function stopBeforeSending(context: CommandContext, problems: readonly string[]): void {
  reportRunProblems(context.dependencies.output, problems);
  context.exit(EXIT_CONFIGURATION_PROBLEM);
}

/** 回答文本的去处：实时写到标准输出，并记住写过没有（出错时要先补一个换行再报原因）。 */
interface AnswerSink {
  write(chunk: string): void;
  wroteAny(): boolean;
}

/** `--json` 时回答不实时写出，留到最后和其他结果拼成一条文档。 */
function createAnswerSink(output: CliOutput, json: boolean): AnswerSink {
  let writtenCharacters = 0;
  return {
    write(chunk) {
      if (json) return;
      output.writeStdout(chunk);
      writtenCharacters += chunk.length;
    },
    wroteAny: () => writtenCharacters > 0,
  };
}

/** 发请求前定下来的东西：请求本身、合并后的配置、网关、链上每个模型的能力位。 */
interface RunPlan {
  readonly request: ModelRequest;
  readonly config: HarnessConfig;
  readonly gateway: ModelGateway;
  readonly task: string;
  /** `--model` 给的值；没给时由任务绑定决定。 */
  readonly modelOverride: string | undefined;
  /** 主模型在前，回退模型按顺序在后。 */
  readonly members: readonly ResolvedModelWithProfile[];
}

/**
 * 解析模型引用、造网关，并对主模型做发请求前的检查（思考参数、输入模态）。
 * 任何一步不成立都带着说明返回，此时还没有发出任何请求。
 */
function resolveRunPlan(
  context: CommandContext,
  loaded: LoadedConfig,
  request: ModelRequest,
  options: RunOptions,
): Preparation<RunPlan> {
  const { dependencies } = context;
  const config = loaded.merged.config;
  const reference = options.model ?? config.tasks?.[options.task];
  if (reference === undefined) {
    return {
      ok: false,
      problems: [
        `任务 ${options.task} 没有绑定模型。用 --model 指定模型（如 --model zhipuai-coding-plan/glm-5.4），或先运行 xiaolu-agent auth login 设默认模型`,
      ],
    };
  }

  let gateway: ModelGateway;
  let members: readonly ResolvedModelWithProfile[];
  try {
    const providers = createProviders(config, {
      fetch: dependencies.fetch,
      env: dependencies.env,
    });
    gateway = createGateway({
      merged: loaded.merged,
      providers,
      ...(dependencies.sleep === undefined ? {} : { sleep: dependencies.sleep }),
    });
    const chain = gateway.resolve(reference);
    const catalog = createModelCatalog(config);
    members = [chain.primary, ...chain.fallbacks].map(member =>
      catalog.resolve(`${member.provider}/${member.model}`),
    );
  } catch (error) {
    if (isConfigError(error)) {
      return { ok: false, problems: error.issues.map(issue => `${issue.path}：${issue.message}`) };
    }
    throw error;
  }

  const primaryProfile = members[0]?.profile;
  if (primaryProfile === undefined) throw new Error('解析出的模型链没有主模型');
  const problems = [
    reasoningMismatchOf(request.params?.reasoning, primaryProfile),
    unsupportedModalityOf(request, primaryProfile),
  ].filter((problem): problem is string => problem !== undefined);
  if (problems.length > 0) return { ok: false, problems };

  return {
    ok: true,
    value: {
      request,
      config,
      gateway,
      task: options.task,
      modelOverride: options.model,
      members,
    },
  };
}

/** 给链上每一家补齐凭证（进程环境 → 钥匙串 → .env）。主模型没有凭证就不发请求。 */
async function loadCredentials(
  context: CommandContext,
  plan: RunPlan,
): Promise<Preparation<CredentialResolution>> {
  const envNames = new Set<string>();
  for (const member of plan.members) {
    const envName = requiredApiKeyEnvOf(plan.config.providers?.[member.provider]);
    if (envName !== undefined) envNames.add(envName);
  }

  const resolution = await ensureCredentials(envNames, {
    env: context.dependencies.env,
    store: context.dependencies.credentialStore,
  });
  if (resolution.issues.length > 0) {
    return {
      ok: false,
      problems: resolution.issues.map(issue => `${issue.path}：${issue.message}`),
    };
  }

  const primary = plan.members[0];
  const primaryEnvName = requiredApiKeyEnvOf(
    primary === undefined ? undefined : plan.config.providers?.[primary.provider],
  );
  if (
    primary !== undefined &&
    primaryEnvName !== undefined &&
    resolution.missing.includes(primaryEnvName)
  ) {
    return {
      ok: false,
      problems: [
        `${primary.provider}/${primary.model} 没有凭证：环境变量 ${primaryEnvName} 没有设置，钥匙串与 .env 里也没有。运行 xiaolu-agent auth login ${primary.provider} 存入，或先设置这个环境变量`,
      ],
    };
  }
  return { ok: true, value: resolution };
}

/** 一个用不上的回退模型，以及用不上的原因。 */
interface SkippedFallback {
  /** `厂商/模型`。 */
  readonly label: string;
  readonly reason: string;
  readonly member: ResolvedModelWithProfile;
}

/**
 * 回退模型缺凭证、思考参数对不上、收不了这次的输入时都不带上它：主模型失败后直接用下一个。
 * 收不了输入的本来也会被网关剔除；这里提前列出来，是为了让用户看得到链上实际还剩谁。
 */
function skippedFallbacksOf(
  plan: RunPlan,
  resolution: CredentialResolution,
): readonly SkippedFallback[] {
  const skipped: SkippedFallback[] = [];
  for (const member of plan.members.slice(1)) {
    const envName = requiredApiKeyEnvOf(plan.config.providers?.[member.provider]);
    const reason =
      envName !== undefined && resolution.missing.includes(envName)
        ? `没有凭证（环境变量 ${envName} 没有设置）`
        : (reasoningMismatchOf(plan.request.params?.reasoning, member.profile) ??
          unsupportedModalityOf(plan.request, member.profile));
    if (reason !== undefined) {
      skipped.push({ label: `${member.provider}/${member.model}`, reason, member });
    }
  }
  return skipped;
}

/** 一条流消费完攒下的结果。 */
interface Answer {
  readonly text: string;
  readonly reasoning: string;
  readonly usage: Usage | undefined;
  readonly finish: FinishReason | undefined;
  /** 最后一次尝试落在哪个模型上，也就是给出这个回答的模型。 */
  readonly servedBy: ResolvedModel | undefined;
}

/** 经网关发请求并消费这条流：文本实时交给回答去处，其余只记录。 */
async function collectAnswer(
  context: CommandContext,
  plan: RunPlan,
  skipped: readonly SkippedFallback[],
  progress: RunProgressOutput,
  answerSink: AnswerSink,
): Promise<Answer> {
  const controller = new AbortController();
  // Ctrl-C：取消这一次请求，已经写出的回答保留。
  context.dependencies.onInterrupt(() => {
    controller.abort();
  });

  let servedBy: ResolvedModel | undefined;
  const observe = (event: GatewayEvent): void => {
    if (event.type === 'attempt') servedBy = { provider: event.provider, model: event.model };
    progress.observe(event);
  };
  const streamOptions: GatewayStreamOptions = {
    task: plan.task,
    ...(plan.modelOverride === undefined ? {} : { model: plan.modelOverride }),
    signal: controller.signal,
    ...(skipped.length === 0 ? {} : { skip: skipped.map(entry => entry.member) }),
    observe,
  };

  let text = '';
  let reasoning = '';
  let usage: Usage | undefined;
  let finish: FinishReason | undefined;
  for await (const event of plan.gateway.stream(plan.request, streamOptions)) {
    switch (event.type) {
      case 'text-delta':
        text += event.text;
        answerSink.write(event.text);
        break;
      case 'reasoning-delta':
        reasoning += event.text;
        break;
      case 'usage':
        usage = event.usage;
        break;
      case 'finish':
        finish = event.reason;
        break;
      case 'tool-call-start':
      case 'tool-call-delta':
      case 'part-end':
        break;
    }
  }
  return { text, reasoning, usage, finish, servedBy };
}

function printResult(
  context: CommandContext,
  json: boolean,
  plan: RunPlan,
  answer: Answer,
  progress: RunProgressOutput,
  answerSink: AnswerSink,
  startedAt: number,
): void {
  const { dependencies } = context;
  const servedBy = answer.servedBy ?? primaryOf(plan);
  const servedProfile = plan.members.find(
    member => member.provider === servedBy.provider && member.model === servedBy.model,
  )?.profile;
  const outcome: RunOutcome = {
    text: answer.text,
    reasoning: answer.reasoning,
    usage: answer.usage,
    cost: answer.usage === undefined ? undefined : estimateCost(answer.usage, servedProfile?.cost),
    servedBy,
    finish: answer.finish,
    durationMs: Math.max(0, dependencies.now() - startedAt),
  };

  if (json) {
    writeJson(dependencies.output, runResultDocument(outcome, progress.diagnostics));
    return;
  }
  // 回答后面补一个换行，免得终端的提示符接在最后一个字后面。
  if (answerSink.wroteAny()) dependencies.output.writeStdout(LINE_FEED);
  writeErrorLine(
    dependencies.output,
    summaryLine({
      provider: servedBy.provider,
      model: servedBy.model,
      durationMs: outcome.durationMs,
      usage: outcome.usage,
      cost: outcome.cost,
    }),
  );
}

function primaryOf(plan: RunPlan): ResolvedModel {
  const primary = plan.members[0];
  if (primary === undefined) throw new Error('模型链没有主模型');
  return { provider: primary.provider, model: primary.model };
}

/** 请求没拿到完整回答：按错误的类别写一行原因并设退出码；已经写出的回答保留。 */
function reportRunFailure(
  context: CommandContext,
  options: RunOptions,
  error: unknown,
  answerSink: AnswerSink,
): void {
  const { output } = context.dependencies;

  if (isConfigError(error)) {
    reportRunProblems(
      output,
      error.issues.map(issue => `${issue.path}：${issue.message}`),
    );
    printStack(output, options, error);
    context.exit(EXIT_CONFIGURATION_PROBLEM);
    return;
  }

  if (!options.json && answerSink.wroteAny()) output.writeStdout(LINE_FEED);
  if (isHarnessError(error) && error.kind === 'cancelled') {
    // 按 Ctrl-C 时终端只回显一个 ^C、不换行。标准输出上还没有回答的话，先在标准错误上换一行，免得"已取消"接在 ^C 后面。
    if (!answerSink.wroteAny()) output.writeStderr(LINE_FEED);
    writeErrorLine(output, '已取消');
    context.exit(EXIT_CANCELLED);
    return;
  }
  if (isHarnessError(error)) {
    writeErrorLine(output, modelErrorLine(error));
    printStack(output, options, error);
    context.exit(EXIT_MODEL_ERROR);
    return;
  }
  writeErrorLine(output, `内部错误：${messageOf(error)}`);
  printStack(output, options, error);
  context.exit(EXIT_MODEL_ERROR);
}

function printStack(output: CliOutput, options: RunOptions, error: unknown): void {
  if (options.debug !== true || !(error instanceof Error) || error.stack === undefined) return;
  writeErrorLine(output, error.stack);
}

function parseThinkingSwitch(value: string): string {
  if (value !== 'on' && value !== 'off') {
    throw new InvalidArgumentError('--thinking 只能是 on 或 off');
  }
  return value;
}

function parseReasoningEffort(value: string): string {
  if (!isReasoningEffort(value)) throw new InvalidArgumentError(describeInvalidEffort(value));
  return value;
}

function parsePositiveInteger(value: string): number {
  if (!POSITIVE_INTEGER_PATTERN.test(value)) {
    throw new InvalidArgumentError('要填一个正整数');
  }
  return Number(value);
}
