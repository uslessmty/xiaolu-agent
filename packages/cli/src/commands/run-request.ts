import type {
  Message,
  ModelProfile,
  ModelRequest,
  Part,
  ReasoningEffort,
  ReasoningParams,
  RequestParams,
} from '@xiaolu-agent/core';
import type { LoadedMedia, MediaKind } from '@xiaolu-agent/tools';
import { loadMedia, MediaLoadError } from '@xiaolu-agent/tools';

/** `run` 命令解析后的选项；用户没给的选项不出现在对象里，媒体选项缺省是空数组。 */
export interface RunOptions {
  readonly model?: string;
  /** 缺省是 `loop`。 */
  readonly task: string;
  readonly system?: string;
  readonly maxTokens?: number;
  /** `on` 或 `off`。 */
  readonly thinking?: string;
  readonly effort?: string;
  /** 每个媒体选项收集到的值，按出现的先后；没给时不出现在对象里。 */
  readonly image?: readonly string[];
  readonly video?: readonly string[];
  readonly audio?: readonly string[];
  readonly file?: readonly string[];
  readonly json?: boolean;
  readonly debug?: boolean;
}

/** 发请求前某一步的结果；做不下去时带着给用户看的说明。 */
export type Preparation<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problems: readonly string[] };

/** 一个可重复的媒体选项。 */
export interface MediaOption {
  readonly name: 'image' | 'video' | 'audio' | 'file';
  readonly kind: MediaKind;
  /** 选项值在帮助里的写法。 */
  readonly placeholder: string;
  readonly description: string;
}

/** 顺序即媒体部件在消息里的顺序。 */
export const MEDIA_OPTIONS: readonly MediaOption[] = [
  {
    name: 'image',
    kind: 'image',
    placeholder: '路径|地址',
    description: '图片输入：本地路径或 http(s) 地址，可重复',
  },
  {
    name: 'video',
    kind: 'video',
    placeholder: '路径|地址',
    description: '视频输入：本地路径或 http(s) 地址，可重复',
  },
  {
    name: 'audio',
    kind: 'audio',
    placeholder: '路径',
    description: '音频输入：wav / mp3 的本地路径，可重复',
  },
  {
    name: 'file',
    kind: 'file',
    placeholder: '路径',
    description: '文件输入：PDF 的本地路径，可重复',
  },
];

const LABEL_BY_KIND: Readonly<Record<MediaKind, string>> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  file: '文件',
};

/** `--effort` 能取的值。写成对象再取键：core 的 ReasoningEffort 增减取值时这里会跟着报错。 */
const EFFORT_VALUES = {
  none: true,
  minimal: true,
  low: true,
  medium: true,
  high: true,
  xhigh: true,
  max: true,
} satisfies Record<ReasoningEffort, true>;

export const REASONING_EFFORTS: readonly string[] = Object.keys(EFFORT_VALUES);

export function isReasoningEffort(value: string): value is ReasoningEffort {
  return Object.hasOwn(EFFORT_VALUES, value);
}

/** `--effort` 收到不合法的值时给用户看的说明。 */
export function describeInvalidEffort(value: string): string {
  return `--effort 只能是 ${REASONING_EFFORTS.join(' / ')}，收到的是 ${value}`;
}

/** 可重复的选项：每出现一次就把值接到数组后面（第一次出现时还没有数组）。 */
export function collectValues(
  value: string,
  previous: readonly string[] | undefined,
): readonly string[] {
  return previous === undefined ? [value] : [...previous, value];
}

/**
 * 把提示词与选项组装成内部请求：`--system` 是一条 system 消息，用户消息里媒体部件在前、提示词在后。
 * 媒体读不进来、选项值不合法时带着说明返回，请求不会发出去。
 */
export async function prepareRunRequest(
  prompt: string,
  options: RunOptions,
): Promise<Preparation<ModelRequest>> {
  const reasoning = reasoningParamsOf(options.thinking, options.effort);
  if (!reasoning.ok) return reasoning;

  const mediaParts: Part[] = [];
  for (const option of MEDIA_OPTIONS) {
    for (const value of options[option.name] ?? []) {
      const loaded = await loadMediaPart(option, value);
      if (!loaded.ok) return loaded;
      mediaParts.push(loaded.part);
    }
  }

  const userParts: Part[] = [...mediaParts, { type: 'text', text: prompt }];
  const messages: Message[] = [
    ...(options.system === undefined ? [] : [systemMessageOf(options.system)]),
    { role: 'user', parts: userParts },
  ];
  const params: RequestParams = {
    ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
    ...(reasoning.value === undefined ? {} : { reasoning: reasoning.value }),
  };
  const hasParams = options.maxTokens !== undefined || reasoning.value !== undefined;

  return {
    ok: true,
    value: { messages, ...(hasParams ? { params } : {}) },
  };
}

function systemMessageOf(text: string): Message {
  return { role: 'system', parts: [{ type: 'text', text }] };
}

function reasoningParamsOf(
  thinking: string | undefined,
  effort: string | undefined,
): Preparation<ReasoningParams | undefined> {
  if (thinking !== undefined) {
    return thinking === 'on' || thinking === 'off'
      ? { ok: true, value: { enabled: thinking === 'on' } }
      : { ok: false, problems: [`--thinking 只能是 on 或 off，收到的是 ${thinking}`] };
  }
  if (effort === undefined) return { ok: true, value: undefined };
  if (!isReasoningEffort(effort)) {
    return { ok: false, problems: [describeInvalidEffort(effort)] };
  }
  return { ok: true, value: { effort } };
}

type MediaPartOutcome =
  | { readonly ok: true; readonly part: Part }
  | { readonly ok: false; readonly problems: readonly string[] };

/** 读一个媒体值。音频与文件只收本地文件：这条线路的音频块、文件块只带字节，地址发出去必被拒。 */
async function loadMediaPart(option: MediaOption, value: string): Promise<MediaPartOutcome> {
  const flag = `--${option.name}`;
  if ((option.kind === 'audio' || option.kind === 'file') && isHttpUrl(value)) {
    return {
      ok: false,
      problems: [
        `${flag} 不接受地址：${value}。这条线路的${LABEL_BY_KIND[option.kind]}只能读本地文件，请先下载到本地`,
      ],
    };
  }

  try {
    return { ok: true, part: mediaPartOf(await loadMedia(value, option.kind)) };
  } catch (error) {
    if (error instanceof MediaLoadError) {
      return { ok: false, problems: [`${flag} 的值读不进来：${error.message}`] };
    }
    throw error;
  }
}

/** 读进来的媒体变成消息部件：`file` 带文件名，其余三种只带类型、MIME 与来源。 */
function mediaPartOf(loaded: LoadedMedia): Part {
  if (loaded.kind !== 'file') {
    return { type: loaded.kind, mime: loaded.mime, source: loaded.source };
  }
  const name = loaded.name;
  if (name === undefined) throw new Error(`loadMedia 没有给文件（${loaded.mime}）起文件名`);
  return { type: 'file', mime: loaded.mime, source: loaded.source, name };
}

function isHttpUrl(value: string): boolean {
  const lowerCased = value.toLowerCase();
  return lowerCased.startsWith('http://') || lowerCased.startsWith('https://');
}

/** 思考参数与模型的思考模式对不上时返回说明；对得上、或没给思考参数时返回 undefined。 */
export function reasoningMismatchOf(
  reasoning: ReasoningParams | undefined,
  profile: ModelProfile,
): string | undefined {
  if (reasoning === undefined) return undefined;
  if ('enabled' in reasoning) {
    return profile.reasoning === 'effort'
      ? `${profile.id} 用级别控制思考，不支持 --thinking；想少思考请用 --effort low`
      : undefined;
  }
  if ('effort' in reasoning && profile.reasoning !== 'effort') {
    const advice =
      profile.reasoning === 'onoff'
        ? '；这个模型用 --thinking on|off 控制思考'
        : profile.reasoning === 'none'
          ? '（它不思考）'
          : '';
    return `${profile.id} 不支持按级别控制思考${advice}`;
  }
  return undefined;
}

type MediaPartType = 'image' | 'video' | 'audio' | 'file';
type ModalityCapability =
  'supportsImageInput' | 'supportsVideoInput' | 'supportsAudioInput' | 'supportsFileInput';

/** 四种输入模态各看哪个能力位、在说明里叫什么。 */
const MODALITY_CHECKS: readonly (readonly [MediaPartType, ModalityCapability, string])[] = [
  ['image', 'supportsImageInput', '图片'],
  ['video', 'supportsVideoInput', '视频'],
  ['audio', 'supportsAudioInput', '音频'],
  ['file', 'supportsFileInput', '文件'],
];

/** 请求里有这个模型收不了的输入时返回说明（点名模型与模态）；都收得了返回 undefined。 */
export function unsupportedModalityOf(
  request: ModelRequest,
  profile: ModelProfile,
): string | undefined {
  for (const [partType, capability, label] of MODALITY_CHECKS) {
    if (requestContainsPart(request, partType) && !profile[capability]) {
      return `${profile.id} 不支持${label}输入`;
    }
  }
  return undefined;
}

function requestContainsPart(request: ModelRequest, partType: MediaPartType): boolean {
  return request.messages.some(message => message.parts.some(part => part.type === partType));
}
