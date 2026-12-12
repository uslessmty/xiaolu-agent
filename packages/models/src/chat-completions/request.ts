import type {
  CompatOptions,
  MediaStore,
  MergedCompat,
  ModelProfile,
  ModelRequest,
  Part,
  ProviderConfig,
  ReasoningParams,
  ToolDefinition,
} from '@xiaolu-agent/core';
import { ConfigError, InvalidRequestError, mergeCompat } from '@xiaolu-agent/core';

const LINE_FEED = String.fromCharCode(10);
const PARAGRAPH_BREAK = LINE_FEED + LINE_FEED;

type ContentPart =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image_url'; readonly image_url: { readonly url: string } }
  | { readonly type: 'video_url'; readonly video_url: { readonly url: string } }
  | {
      readonly type: 'input_audio';
      readonly input_audio: { readonly data: string; readonly format: string };
    }
  | { readonly type: 'file'; readonly file: { readonly filename: string; file_data: string } };

export interface ChatCompletionsToolCall {
  readonly id: string;
  readonly type: 'function';
  readonly function: { readonly name: string; readonly arguments: string };
}

export type ChatCompletionsMessage =
  | { readonly role: 'system' | 'developer'; readonly content: string }
  | { readonly role: 'user'; readonly content: string | readonly ContentPart[] }
  | {
      readonly role: 'assistant';
      readonly content: string | null;
      readonly tool_calls?: readonly ChatCompletionsToolCall[];
    }
  | {
      readonly role: 'tool';
      readonly tool_call_id: string;
      readonly content: string | readonly ContentPart[];
    };

/** 发给厂商的请求体。厂商扩展字段多，这里只约束顶层是对象。 */
export interface ChatCompletionsRequestBody {
  readonly [field: string]: unknown;
}

export interface ChatCompletionsRequestContext {
  readonly profile: ModelProfile;
  /** 厂商级 quirk；模型级在 profile.compat，两者浅合并。 */
  readonly compat?: CompatOptions;
  /** 已经合并好的 quirk（线路写死时用）；给了就不再看 compat 与 profile.compat。 */
  readonly resolvedCompat?: MergedCompat;
  /** 发出去的模型 id；缺省用 profile.id。 */
  readonly model?: string;
  readonly mediaStore?: MediaStore;
}

/** 四种媒体部件的公共形状。 */
type MediaPart = Extract<Part, { readonly mime: string }>;

/** 音频块只收这两种 mime，其余拒绝。 */
const AUDIO_FORMATS: ReadonlyMap<string, string> = new Map([
  ['audio/wav', 'wav'],
  ['audio/x-wav', 'wav'],
  ['audio/mpeg', 'mp3'],
]);

/**
 * 把内部请求映射成 chat.completions 的请求体。发请求之前能发现的问题在这里拒绝：
 * 本线路表达不了的输入抛 InvalidRequestError，模型与思考参数不匹配抛 ConfigError。
 */
export async function buildChatCompletionsRequest(
  request: ModelRequest,
  context: ChatCompletionsRequestContext,
): Promise<ChatCompletionsRequestBody> {
  const compat = resolveCompat(context);
  const messages: ChatCompletionsMessage[] = [];
  for (const message of request.messages) {
    messages.push(...(await toChatCompletionsMessages(message.parts, message.role, context)));
  }

  const body: Record<string, unknown> = {
    model: context.model ?? context.profile.id,
    messages,
    stream: true,
  };
  if (compat.sendStreamOptions) body.stream_options = { include_usage: true };

  if (request.tools !== undefined && request.tools.length > 0) {
    body.tools = request.tools.map(toChatCompletionsTool);
  }

  const params = request.params;
  const reasoningModel = context.profile.reasoning !== 'none';
  if (params?.maxTokens !== undefined) {
    body[maxTokensFieldOf(compat.maxTokensField, reasoningModel)] = params.maxTokens;
  }
  const dropSampling = compat.dropTemperatureForReasoning && reasoningModel;
  if (params?.temperature !== undefined && !dropSampling) body.temperature = params.temperature;
  if (params?.topP !== undefined && !dropSampling) body.top_p = params.topP;
  if (params?.stopSequences !== undefined) body.stop = [...params.stopSequences];
  if (params?.seed !== undefined) body.seed = params.seed;
  Object.assign(body, reasoningFields(params?.reasoning, compat, context.profile));

  return body;
}

function resolveCompat(context: ChatCompletionsRequestContext): MergedCompat {
  if (context.resolvedCompat !== undefined) return context.resolvedCompat;
  const providerConfig: ProviderConfig = {
    kind: 'openai-compatible',
    ...(context.compat === undefined ? {} : { compat: context.compat }),
  };
  return mergeCompat(context.profile, providerConfig);
}

/** by-reasoning：推理模型才换成 max_completion_tokens，其余模型仍用 max_tokens。 */
function maxTokensFieldOf(field: MergedCompat['maxTokensField'], reasoningModel: boolean): string {
  if (field !== 'by-reasoning') return field;
  return reasoningModel ? 'max_completion_tokens' : 'max_tokens';
}

/** 按策略发思考控制字段；参数与模型的思考模式对不上是配置错误。 */
function reasoningFields(
  reasoning: ReasoningParams | undefined,
  compat: MergedCompat,
  profile: ModelProfile,
): Record<string, unknown> {
  if (reasoning === undefined) return {};
  const reject = (description: string): never => {
    throw new ConfigError([
      {
        path: 'params.reasoning',
        message: `${profile.id} 的思考模式是 ${profile.reasoning}，${description}`,
      },
    ]);
  };
  const effort = 'effort' in reasoning ? reasoning.effort : undefined;

  switch (compat.reasoningRequest) {
    case 'none':
      return reject('这条线路不收思考控制参数');
    case 'openai-effort':
      if (effort === undefined) return reject('这条线路只认按级别控制（--effort）');
      return { reasoning_effort: effort };
    case 'zhipu-thinking':
      if (effort !== undefined) {
        return { thinking: { type: 'enabled' }, reasoning_effort: effort };
      }
      if ('enabled' in reasoning)
        return { thinking: { type: reasoning.enabled ? 'enabled' : 'disabled' } };
      return reject('这条线路只认思考开关或按级别控制');
    case 'qwen-enable-thinking':
      if ('enabled' in reasoning) return { enable_thinking: reasoning.enabled };
      return reject('这条线路只认思考开关（--thinking）');
  }
}

function toChatCompletionsTool(tool: ToolDefinition): Record<string, unknown> {
  return {
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
  };
}

async function toChatCompletionsMessages(
  parts: readonly Part[],
  role: string,
  context: ChatCompletionsRequestContext,
): Promise<ChatCompletionsMessage[]> {
  switch (role) {
    case 'system':
      return [systemMessageOf(parts, context)];
    case 'user':
      return [{ role: 'user', content: await userContentOf(parts, context) }];
    case 'assistant':
      return [assistantMessageOf(parts)];
    case 'tool':
      return await toolMessagesOf(parts, context);
    default:
      throw new InvalidRequestError(`不支持的消息角色：${role}`);
  }
}

function systemMessageOf(
  parts: readonly Part[],
  context: ChatCompletionsRequestContext,
): ChatCompletionsMessage {
  const mode = context.profile.systemPrompt;
  if (mode === 'field') {
    throw new InvalidRequestError('这条线路没有顶层 system 字段，不支持 field 方式的 system 提示');
  }
  return { role: mode, content: joinTextParts(parts, 'system 消息只能放 text 部件') };
}

function joinTextParts(parts: readonly Part[], complaint: string): string {
  for (const part of parts) {
    if (part.type !== 'text') throw new InvalidRequestError(complaint);
  }
  return textPartsOf(parts)
    .map(part => part.text)
    .join(PARAGRAPH_BREAK);
}

/** 取出全部 text 部件；调用前先确认没有别的部件。 */
function textPartsOf(parts: readonly Part[]): readonly Extract<Part, { type: 'text' }>[] {
  return parts.filter((part): part is Extract<Part, { type: 'text' }> => part.type === 'text');
}

async function userContentOf(
  parts: readonly Part[],
  context: ChatCompletionsRequestContext,
): Promise<string | readonly ContentPart[]> {
  if (isTextOnly(parts)) {
    return textPartsOf(parts)
      .map(part => part.text)
      .join(PARAGRAPH_BREAK);
  }
  const content: ContentPart[] = [];
  for (const part of parts) {
    switch (part.type) {
      case 'text':
        content.push({ type: 'text', text: part.text });
        break;
      case 'image':
        content.push({ type: 'image_url', image_url: { url: await mediaUrlOf(part, context) } });
        break;
      case 'video':
        content.push({ type: 'video_url', video_url: { url: await mediaUrlOf(part, context) } });
        break;
      case 'audio':
        content.push(await audioBlockOf(part, context));
        break;
      case 'file': {
        if ('url' in part.source) {
          throw new InvalidRequestError('这条线路的文件块只收字节，不接受 url 来源');
        }
        const dataUrl = await mediaUrlOf(part, context);
        content.push({ type: 'file', file: { filename: part.name, file_data: dataUrl } });
        break;
      }
      default:
        throw new InvalidRequestError(`user 消息里出现了 ${part.type} 部件，这条线路发不出去`);
    }
  }
  return content;
}

function assistantMessageOf(parts: readonly Part[]): ChatCompletionsMessage {
  const text = textPartsOf(parts)
    .map(part => part.text)
    .join(PARAGRAPH_BREAK);
  const toolCalls: ChatCompletionsToolCall[] = [];
  for (const part of parts) {
    if (part.type === 'tool-call') {
      toolCalls.push({
        id: part.id,
        type: 'function',
        function: { name: part.name, arguments: JSON.stringify(part.input) },
      });
    } else if (
      part.type === 'image' ||
      part.type === 'video' ||
      part.type === 'audio' ||
      part.type === 'file'
    ) {
      throw new InvalidRequestError('assistant 消息里的媒体部件这条线路发不出去');
    } else if (part.type === 'tool-result') {
      throw new InvalidRequestError('assistant 消息里不能放 tool-result 部件');
    }
  }
  return {
    role: 'assistant',
    content: text.length > 0 ? text : null,
    ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
  };
}

async function toolMessagesOf(
  parts: readonly Part[],
  context: ChatCompletionsRequestContext,
): Promise<ChatCompletionsMessage[]> {
  return Promise.all(
    parts.map(async (part): Promise<ChatCompletionsMessage> => {
      if (part.type !== 'tool-result') {
        throw new InvalidRequestError('tool 消息里只能放 tool-result 部件');
      }
      return {
        role: 'tool',
        tool_call_id: part.toolCallId,
        content: await toolResultContentOf(part.content, context),
      };
    }),
  );
}

async function toolResultContentOf(
  parts: readonly Part[],
  context: ChatCompletionsRequestContext,
): Promise<string | readonly ContentPart[]> {
  if (isTextOnly(parts)) {
    return textPartsOf(parts)
      .map(part => part.text)
      .join(PARAGRAPH_BREAK);
  }
  const content: ContentPart[] = [];
  for (const part of parts) {
    if (part.type === 'text') content.push({ type: 'text', text: part.text });
    else if (part.type === 'image') {
      content.push({ type: 'image_url', image_url: { url: await mediaUrlOf(part, context) } });
    } else {
      throw new InvalidRequestError(`tool 结果里只能放 text 与 image 部件，收到 ${part.type}`);
    }
  }
  return content;
}

/** 媒体部件的地址：url 来源原样转发，data 来源拼 data URL，ref 来源向媒体库取字节。 */
async function mediaUrlOf(
  part: MediaPart,
  context: ChatCompletionsRequestContext,
): Promise<string> {
  if ('url' in part.source) return part.source.url;
  const base64 = await base64OfInlineSource(part.source, context);
  rejectOverVideoLimits(part, decodedByteLength(base64), context.profile);
  return `data:${part.mime};base64,${base64}`;
}

/** 内联来源转成 base64：data 原样用，ref 向媒体库取字节。 */
async function base64OfInlineSource(
  source: { readonly data: string } | { readonly ref: string },
  context: ChatCompletionsRequestContext,
): Promise<string> {
  if ('data' in source) return source.data;
  if (context.mediaStore === undefined) {
    throw new InvalidRequestError('没有媒体库，无法解析 ref 来源的媒体');
  }
  return Buffer.from(await context.mediaStore.get(source.ref)).toString('base64');
}

function isTextOnly(parts: readonly Part[]): boolean {
  return parts.every(part => part.type === 'text');
}

/** 视频的内联上限与总上限都按解码后的字节数比；这条线路没有上传路径，超限只能拒绝。 */
function rejectOverVideoLimits(part: MediaPart, byteLength: number, profile: ModelProfile): void {
  if (part.type !== 'video') return;
  const limits = profile.videoInputLimits;
  if (limits?.maxInlineBytes !== undefined && byteLength > limits.maxInlineBytes) {
    throw new InvalidRequestError(
      `视频超过这条线路的内联上限：${String(byteLength)} 字节 > ${String(limits.maxInlineBytes)} 字节`,
    );
  }
  if (limits?.maxBytes !== undefined && byteLength > limits.maxBytes) {
    throw new InvalidRequestError(
      `视频超过该模型的上限：${String(byteLength)} 字节 > ${String(limits.maxBytes)} 字节`,
    );
  }
}

async function audioBlockOf(
  part: MediaPart,
  context: ChatCompletionsRequestContext,
): Promise<ContentPart> {
  if ('url' in part.source) {
    throw new InvalidRequestError('这条线路的音频块只收字节，不接受 url 来源');
  }
  const format = AUDIO_FORMATS.get(part.mime.toLowerCase());
  if (format === undefined) {
    throw new InvalidRequestError(`这条线路的音频块只收 wav / mp3，收到 ${part.mime}`);
  }
  return {
    type: 'input_audio',
    input_audio: { data: await base64OfInlineSource(part.source, context), format },
  };
}

/** base64 长度换算成解码后的字节数。 */
export function decodedByteLength(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}
