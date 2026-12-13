import type { HarnessConfig } from '@xiaolu-agent/core';
import type { ValidateFunction } from 'ajv';
import { Ajv } from 'ajv';

import {
  ALIAS_TABLE_SCHEMA,
  COMPAT_OPTIONS_SCHEMA,
  MODEL_LIST_SCHEMA,
  MODEL_PROFILE_SCHEMA,
  PROVIDER_KINDS,
  TASK_TABLE_SCHEMA,
} from './fragments.js';
import type { ProjectConfig } from './project.js';
import { PROJECT_CONFIG_SCHEMA } from './project.js';
import { USER_CONFIG_SCHEMA } from './user.js';

export {
  ALIAS_TABLE_SCHEMA,
  COMPAT_OPTIONS_SCHEMA,
  MODEL_LIST_SCHEMA,
  MODEL_PROFILE_SCHEMA,
  PROJECT_CONFIG_SCHEMA,
  PROVIDER_KINDS,
  TASK_TABLE_SCHEMA,
  USER_CONFIG_SCHEMA,
};

export interface ConfigValidator {
  /** 校验用户级配置；通过后值可以当作 HarnessConfig 用。 */
  readonly user: ValidateFunction<HarnessConfig>;
  /** 校验项目级配置；形状比 HarnessConfig 窄——厂商只能补模型声明。 */
  readonly project: ValidateFunction<ProjectConfig>;
}

/** 建两份 schema 的校验器。URI 格式用手写的判断：能被 URL 解析即视为合法。 */
export function createValidator(): ConfigValidator {
  const ajv = new Ajv({ strict: true, allErrors: true });
  ajv.addFormat('uri', (value: string): boolean => URL.canParse(value));
  return {
    user: ajv.compile<HarnessConfig>(USER_CONFIG_SCHEMA),
    project: ajv.compile<ProjectConfig>(PROJECT_CONFIG_SCHEMA),
  };
}
