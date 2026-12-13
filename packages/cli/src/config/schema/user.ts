import {
  ALIAS_TABLE_SCHEMA,
  COMPAT_OPTIONS_SCHEMA,
  MODEL_LIST_SCHEMA,
  PROVIDER_KINDS,
  TASK_TABLE_SCHEMA,
} from './fragments.js';

const NON_EMPTY_STRING = { type: 'string', minLength: 1 };

/**
 * 用户级配置（~/.xiaolu-agent/config.json）的 schema。
 * 信任根在用户级：这里可以定义厂商（含 baseUrl 与 apiKeyEnv）、别名、任务和权限规则。
 */
export const USER_CONFIG_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  properties: {
    providers: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        required: ['kind'],
        properties: {
          kind: { type: 'string', enum: [...PROVIDER_KINDS] },
          name: NON_EMPTY_STRING,
          baseUrl: { type: 'string', format: 'uri' },
          apiKeyEnv: NON_EMPTY_STRING,
          compat: COMPAT_OPTIONS_SCHEMA,
          models: MODEL_LIST_SCHEMA,
        },
      },
    },
    models: ALIAS_TABLE_SCHEMA,
    tasks: TASK_TABLE_SCHEMA,
    permissions: {
      type: 'object',
      additionalProperties: false,
      properties: {
        rules: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['tool', 'decision'],
            properties: {
              tool: NON_EMPTY_STRING,
              match: { type: 'object', additionalProperties: { type: 'string' } },
              decision: { type: 'string', enum: ['allow', 'deny', 'ask'] },
            },
          },
        },
      },
    },
  },
};
