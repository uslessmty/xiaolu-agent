/**
 * 两份配置 schema 共用的片段（JSON Schema draft-07，写成 TS 对象）。
 * 字段清单与 core 的类型一一对应；每个对象都关掉 additionalProperties，拼错字段名会直接报出而不是被悄悄忽略。
 */

const NON_EMPTY_STRING = { type: 'string', minLength: 1 };
const NON_NEGATIVE_NUMBER = { type: 'number', minimum: 0 };
const NON_NEGATIVE_INTEGER = { type: 'integer', minimum: 0 };
const POSITIVE_INTEGER = { type: 'integer', minimum: 1 };

const STRING_ENUM = (
  values: readonly string[],
): { readonly type: 'string'; readonly enum: readonly string[] } => ({
  type: 'string',
  enum: values,
});

/** 兼容线路的 quirk。 */
export const COMPAT_OPTIONS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    auth: STRING_ENUM(['bearer', 'x-api-key', 'api-key', 'none']),
    reasoningRequest: STRING_ENUM([
      'none',
      'openai-effort',
      'thinking-type',
      'qwen-enable-thinking',
    ]),
    reasoningField: NON_EMPTY_STRING,
    maxTokensField: STRING_ENUM(['max_tokens', 'max_completion_tokens', 'by-reasoning']),
    sendStreamOptions: { type: 'boolean' },
    dropTemperatureForReasoning: { type: 'boolean' },
  },
};

/** 一个模型的完整能力声明：能力位全部必填，价格、兼容线路 quirk 与视频上限可选。 */
export const MODEL_PROFILE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'id',
    'supportsTools',
    'supportsParallelToolCalls',
    'reasoning',
    'structuredOutput',
    'supportsImageInput',
    'supportsVideoInput',
    'supportsAudioInput',
    'supportsFileInput',
    'promptCaching',
    'contextWindow',
    'maxOutputTokens',
    'systemPrompt',
    'toolResult',
  ],
  properties: {
    id: NON_EMPTY_STRING,
    supportsTools: { type: 'boolean' },
    supportsParallelToolCalls: { type: 'boolean' },
    reasoning: STRING_ENUM(['none', 'onoff', 'effort', 'budget']),
    structuredOutput: STRING_ENUM(['none', 'json_object', 'json_schema']),
    supportsImageInput: { type: 'boolean' },
    supportsVideoInput: { type: 'boolean' },
    supportsAudioInput: { type: 'boolean' },
    supportsFileInput: { type: 'boolean' },
    videoInputLimits: {
      type: 'object',
      additionalProperties: false,
      properties: {
        maxInlineBytes: NON_NEGATIVE_INTEGER,
        maxBytes: NON_NEGATIVE_INTEGER,
        maxDurationSeconds: NON_NEGATIVE_INTEGER,
      },
    },
    promptCaching: STRING_ENUM(['none', 'automatic', 'explicit']),
    contextWindow: POSITIVE_INTEGER,
    maxOutputTokens: POSITIVE_INTEGER,
    systemPrompt: STRING_ENUM(['system', 'developer', 'field']),
    toolResult: STRING_ENUM(['role', 'user-blocks']),
    cost: {
      type: 'object',
      additionalProperties: false,
      required: ['input', 'output'],
      properties: {
        input: NON_NEGATIVE_NUMBER,
        output: NON_NEGATIVE_NUMBER,
        cacheRead: NON_NEGATIVE_NUMBER,
        cacheWrite: NON_NEGATIVE_NUMBER,
      },
    },
    compat: COMPAT_OPTIONS_SCHEMA,
  },
};

export const MODEL_LIST_SCHEMA = { type: 'array', items: MODEL_PROFILE_SCHEMA };

/** 别名表：别名 → 用哪个模型引用、回退到哪些。引用能否解析由模型目录判定，这里只要求非空字符串。 */
export const ALIAS_TABLE_SCHEMA = {
  type: 'object',
  additionalProperties: {
    type: 'object',
    additionalProperties: false,
    required: ['use'],
    properties: {
      use: NON_EMPTY_STRING,
      fallbacks: { type: 'array', items: NON_EMPTY_STRING },
    },
  },
};

/** 任务表：任务名 → 模型引用。 */
export const TASK_TABLE_SCHEMA = { type: 'object', additionalProperties: NON_EMPTY_STRING };

export const PROVIDER_KINDS: readonly string[] = [
  'openai',
  'anthropic',
  'gemini',
  'openai-compatible',
];
