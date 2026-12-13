import type { HarnessConfig, ModelProfile } from '@xiaolu-agent/core';

import { ALIAS_TABLE_SCHEMA, MODEL_LIST_SCHEMA, TASK_TABLE_SCHEMA } from './fragments.js';

/** 项目级配置能写的范围：别名、任务，以及给已有厂商补模型声明。 */
export interface ProjectConfig {
  readonly providers?: {
    readonly [name: string]: { readonly models?: readonly ModelProfile[] };
  };
  readonly models?: HarnessConfig['models'];
  readonly tasks?: HarnessConfig['tasks'];
}

/**
 * 项目级配置（从 cwd 向上找到的第一份 .xiaolu-agent/config.json）的 schema。
 * 项目目录可以被克隆下来，所以它只能写不影响"请求发到哪里、带谁的 key"的字段：
 * 别名、任务、给已有厂商补模型声明；不能新建厂商，也不能带 permissions。
 */
export const PROJECT_CONFIG_SCHEMA = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  type: 'object',
  additionalProperties: false,
  properties: {
    providers: {
      type: 'object',
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        properties: {
          models: MODEL_LIST_SCHEMA,
        },
      },
    },
    models: ALIAS_TABLE_SCHEMA,
    tasks: TASK_TABLE_SCHEMA,
  },
};
