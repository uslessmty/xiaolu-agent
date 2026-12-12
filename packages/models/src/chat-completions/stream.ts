import type { FinishReason, MergedCompat, StreamEvent, Usage } from '@xiaolu-agent/core';

import { mapStreamError } from '../internal/errors.js';
import { parseSseStream } from '../internal/sse.js';

const TEXT_PART_ID = 'text';
const REASONING_PART_ID = 'reasoning';
const TOOL_CALL_PART_ID_PREFIX = 'tc:';
const DONE_MARKER = '[DONE]';

const FINISH_REASONS: ReadonlyMap<string, FinishReason> = new Map([
  ['stop', 'stop'],
  ['tool_calls', 'tool-calls'],
  ['function_call', 'tool-calls'],
  ['length', 'length'],
  ['content_filter', 'content-filter'],
]);

interface TrackedToolCall {
  /** 增量归属的部件 id，也是分组键：有 index 用 index，没有用 id，都没有按 0。 */
  readonly partId: string;
  readonly toolCallId: string;
}

/**
 * 把 chat.completions 的 SSE 字节流解析成归一化增量。流里的 error 帧以规范化错误抛出，
 * 是否重试由网关按"是否已有首个内容 token"决定。
 */
export async function* parseChatCompletionsStream(
  body: ReadableStream<Uint8Array>,
  compat: MergedCompat,
): AsyncGenerator<StreamEvent> {
  const reasoningField = compat.reasoningField;
  const toolCalls = new Map<string, TrackedToolCall>();
  let sawTerminator = false;

  for await (const frame of parseSseStream(body)) {
    if (frame.data === DONE_MARKER) {
      sawTerminator = true;
      break;
    }
    const chunk = parseJson(frame.data);
    if (!isRecord(chunk)) continue;
    if (isRecord(chunk.error)) throw mapStreamError(chunk);

    if (isRecord(chunk.usage)) yield usageEventOf(chunk.usage);
    const choice = firstChoiceOf(chunk.choices);
    if (choice === undefined) continue;

    if (isRecord(choice.delta)) {
      yield* deltaEvents(choice.delta, reasoningField, toolCalls);
    }
    const finishReason = finishEventOf(choice.finish_reason);
    if (finishReason !== undefined) {
      sawTerminator = true;
      yield finishReason;
    }
  }

  if (!sawTerminator) yield { type: 'finish', reason: 'unknown' };
}

function* deltaEvents(
  delta: Record<string, unknown>,
  reasoningField: string | undefined,
  toolCalls: Map<string, TrackedToolCall>,
): Generator<StreamEvent> {
  const text = nonEmptyString(delta.content);
  if (text !== undefined) yield { type: 'text-delta', id: TEXT_PART_ID, text };

  if (reasoningField !== undefined) {
    const reasoning = nonEmptyString(delta[reasoningField]);
    if (reasoning !== undefined)
      yield { type: 'reasoning-delta', id: REASONING_PART_ID, text: reasoning };
  }

  if (Array.isArray(delta.tool_calls)) {
    for (const fragment of delta.tool_calls) {
      if (!isRecord(fragment)) continue;
      yield* toolCallEvents(fragment, toolCalls);
    }
  }
}

function* toolCallEvents(
  fragment: Record<string, unknown>,
  toolCalls: Map<string, TrackedToolCall>,
): Generator<StreamEvent> {
  const groupKey = groupingKeyOf(fragment);
  const tracked = toolCalls.get(groupKey);
  if (tracked === undefined) {
    const created: TrackedToolCall = {
      partId: TOOL_CALL_PART_ID_PREFIX + groupKey,
      toolCallId: typeof fragment.id === 'string' ? fragment.id : '',
    };
    toolCalls.set(groupKey, created);
    const name = functionNameOf(fragment.function);
    yield {
      type: 'tool-call-start',
      id: created.partId,
      toolCallId: created.toolCallId,
      name,
    };
  }
  const partId = tracked?.partId ?? TOOL_CALL_PART_ID_PREFIX + groupKey;
  const functionFields = isRecord(fragment.function) ? fragment.function : {};
  const argumentsDelta = nonEmptyString(functionFields.arguments);
  if (argumentsDelta !== undefined)
    yield { type: 'tool-call-delta', id: partId, inputDelta: argumentsDelta };
}

function groupingKeyOf(fragment: Record<string, unknown>): string {
  if (typeof fragment.index === 'number') return String(fragment.index);
  if (typeof fragment.id === 'string') return fragment.id;
  return '0';
}

function functionNameOf(fn: unknown): string {
  return isRecord(fn) && typeof fn.name === 'string' ? fn.name : '';
}

function firstChoiceOf(choices: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(choices) || choices.length === 0) return undefined;
  const first: unknown = choices[0];
  return isRecord(first) ? first : undefined;
}

function finishEventOf(finishReason: unknown): StreamEvent | undefined {
  if (typeof finishReason !== 'string') return undefined;
  return { type: 'finish', reason: FINISH_REASONS.get(finishReason) ?? 'unknown' };
}

function usageEventOf(usage: Record<string, unknown>): StreamEvent {
  const promptDetails = recordOrEmpty(usage.prompt_tokens_details);
  const completionDetails = recordOrEmpty(usage.completion_tokens_details);
  const normalized: Usage = {
    inputTokens: numberOf(usage.prompt_tokens),
    outputTokens: numberOf(usage.completion_tokens),
    ...optionalField('cacheReadTokens', numberOfOrUndefined(promptDetails.cached_tokens)),
    ...optionalField('reasoningTokens', numberOfOrUndefined(completionDetails.reasoning_tokens)),
  };
  return { type: 'usage', usage: normalized };
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function numberOfOrUndefined(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function optionalField(name: string, value: number | undefined): Record<string, number> {
  return value === undefined ? {} : { [name]: value };
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data) as unknown;
  } catch {
    // 个别服务器会在流里夹心跳文本，解析不了的帧跳过。
    return undefined;
  }
}

function recordOrEmpty(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
