import type { ConfigSource } from './types.js';

/** 一条配置问题：出在哪、是什么。 */
export interface ConfigIssue {
  /** 配置里的路径，如 providers.my-relay.kind、models.main.use。 */
  readonly path: string;
  readonly message: string;
  readonly source?: ConfigSource;
}

/** 配置类错误的统一形状；与 HarnessError 并列，不进模型错误体系。 */
export class ConfigError extends Error {
  readonly issues: readonly ConfigIssue[];

  constructor(issues: readonly ConfigIssue[]) {
    super(issues.map(issue => `${issue.path}：${issue.message}`).join('；'));
    this.issues = issues;
  }
}

/** 按形状判别（带 issues 数组的 Error），来自另一个模块副本的 ConfigError 同样成立。 */
export function isConfigError(error: unknown): error is ConfigError {
  return error instanceof Error && 'issues' in error && Array.isArray(error.issues);
}
