import type { Message, Part, ProviderMeta } from './message.js';
import type { FinishReason, StreamEvent } from './stream.js';
import type { Usage } from './usage.js';

export interface AssembledStream {
  readonly message: Message;
  /** 最后一个 usage 事件；流里没有则为 undefined。 */
  readonly usage: Usage | undefined;
  /** 最后一个 finish 事件的原因；流里没有则为 undefined。 */
  readonly finish: FinishReason | undefined;
}

interface TextAccumulator {
  readonly type: 'text' | 'reasoning';
  text: string;
}

interface ToolCallAccumulator {
  readonly toolCallId: string;
  readonly name: string;
  arguments: string;
}

interface PartEnd {
  readonly signature?: string;
  readonly providerMeta?: ProviderMeta;
}

/**
 * 把一条流的事件组装成一条 assistant 消息。部件按 id 首次出现的顺序排列：
 * text 与 reasoning 各成一个部件，每个 tool call 一个部件（同 id 的参数片段拼接后解析）。
 * 没有对应 tool-call-start 的参数片段、没有对应部件的 part-end 都被忽略。
 */
export function assembleMessage(events: Iterable<StreamEvent>): AssembledStream {
  const orderedIds: string[] = [];
  const textParts = new Map<string, TextAccumulator>();
  const toolCalls = new Map<string, ToolCallAccumulator>();
  const partEnds = new Map<string, PartEnd>();
  let usage: Usage | undefined;
  let finish: FinishReason | undefined;
  let messageProviderMeta: ProviderMeta | undefined;

  for (const event of events) {
    switch (event.type) {
      case 'text-delta':
        appendText(event.id, 'text', event.text);
        break;
      case 'reasoning-delta':
        appendText(event.id, 'reasoning', event.text);
        break;
      case 'tool-call-start':
        if (!toolCalls.has(event.id)) {
          toolCalls.set(event.id, {
            toolCallId: event.toolCallId,
            name: event.name,
            arguments: '',
          });
          orderedIds.push(event.id);
        }
        break;
      case 'tool-call-delta': {
        const toolCall = toolCalls.get(event.id);
        if (toolCall !== undefined) toolCall.arguments += event.inputDelta;
        break;
      }
      case 'part-end':
        recordPartEnd(event.id, event.signature, event.providerMeta);
        break;
      case 'usage':
        usage = event.usage;
        break;
      case 'finish':
        finish = event.reason;
        messageProviderMeta = event.providerMeta;
        break;
    }
  }

  return {
    message: {
      role: 'assistant',
      parts: orderedIds.map(id => buildPart(id)),
      ...(messageProviderMeta === undefined ? {} : { providerMeta: messageProviderMeta }),
    },
    usage,
    finish,
  };

  function appendText(id: string, type: 'text' | 'reasoning', text: string): void {
    const existing = textParts.get(id);
    if (existing !== undefined) {
      existing.text += text;
      return;
    }
    if (toolCalls.has(id)) return;
    textParts.set(id, { type, text });
    orderedIds.push(id);
  }

  function recordPartEnd(
    id: string,
    signature: string | undefined,
    providerMeta: ProviderMeta | undefined,
  ): void {
    const previous = partEnds.get(id) ?? {};
    partEnds.set(id, {
      ...(signature === undefined ? previous : { ...previous, signature }),
      ...(providerMeta === undefined
        ? {}
        : { ...previous, providerMeta: { ...previous.providerMeta, ...providerMeta } }),
    });
  }

  function buildPart(id: string): Part {
    const partEnd = partEnds.get(id);
    const providerMeta = partEnd?.providerMeta;
    const toolCall = toolCalls.get(id);
    if (toolCall !== undefined) {
      const parsed = parseArguments(toolCall.arguments);
      return {
        type: 'tool-call',
        id: toolCall.toolCallId,
        name: toolCall.name,
        input: parsed.input,
        ...(parsed.parseError
          ? { providerMeta: { ...providerMeta, parseError: true, raw: toolCall.arguments } }
          : providerMeta === undefined
            ? {}
            : { providerMeta }),
      };
    }
    const text = textParts.get(id);
    const signature = partEnd?.signature;
    if (text?.type === 'reasoning') {
      return {
        type: 'reasoning',
        text: text.text,
        ...(signature === undefined ? {} : { signature }),
        ...(providerMeta === undefined ? {} : { providerMeta }),
      };
    }
    return {
      type: 'text',
      text: text?.text ?? '',
      ...(providerMeta === undefined ? {} : { providerMeta }),
    };
  }
}

/** 解析工具参数：解析不了不抛，由调用方从 parseError 标记看出来。 */
function parseArguments(argumentsText: string): {
  readonly input: unknown;
  readonly parseError: boolean;
} {
  try {
    const input: unknown = JSON.parse(argumentsText);
    return { input, parseError: false };
  } catch {
    return { input: {}, parseError: true };
  }
}
