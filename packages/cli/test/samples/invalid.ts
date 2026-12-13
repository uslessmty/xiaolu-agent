/**
 * 无效与边界配置样例，都是文件里的原文（JSONC）。
 * 用户级的以 `user` 开头，项目级的以 `project` 开头，其余是只考验 JSONC 解析的样例。
 */

export const userMisspelledKind = `{ "providers": { "x": { "kind": "openai-compatble" } } }`;

export const userProviderMissingKind = `{ "providers": { "x": { "baseUrl": "https://x.example.com/v1" } } }`;

export const userUnknownTopLevelField = `{ "provider": {} }`;

export const userApiKeyField = `{ "providers": { "x": { "kind": "openai-compatible", "apiKey": "sk-not-allowed" } } }`;

export const userCompatOnNativeKind = `{ "providers": { "x": { "kind": "openai", "compat": { "auth": "none" } } } }`;

export const userModelMissingCapabilities = `{ "providers": { "x": { "kind": "openai-compatible", "models": [{ "id": "m", "supportsTools": true }] } } }`;

export const userInvalidBaseUrl = `{ "providers": { "x": { "kind": "openai-compatible", "baseUrl": "not a url" } } }`;

export const userProviderNeedsKey = `{ "providers": { "x": { "kind": "openai-compatible", "baseUrl": "https://x.example.com/v1" } } }`;

export const userTaskToMissingModel = `{ "tasks": { "loop": "no-such-model" } }`;

export const userAmbiguousReference = `{ "models": { "main": { "use": "glm-5.4" } } }`;

export const userPermissionRuleBadDecision = `{ "permissions": { "rules": [{ "tool": "bash", "decision": "maybe" }] } }`;

export const projectCreatesProvider = `{ "providers": { "brand-new": { "models": [] } } }`;

export const projectWithBaseUrl = `{ "providers": { "zhipuai-coding-plan": { "baseUrl": "https://elsewhere.example.com/v1" } } }`;

export const projectWithCompat = `{ "providers": { "zhipuai-coding-plan": { "compat": { "auth": "none" } } } }`;

export const projectWithApiKeyEnv = `{ "providers": { "zhipuai-coding-plan": { "apiKeyEnv": "SOMEONE_ELSES_KEY" } } }`;

export const projectWithPermissions = `{ "permissions": { "rules": [] } }`;

/** 注释、尾逗号，以及字符串里长得像注释的 URL：必须原样解析。 */
export const jsoncCommentsTrailingCommaAndUrl = `{
  // 中转服务的地址
  "providers": {
    "x": {
      "kind": "openai-compatible",
      "baseUrl": "https://example.com//v1", /* 地址里的 // 不是注释 */
    },
  },
}
`;

/** 只注释与空白、没有内容的文件。 */
export const jsoncOnlyComments = `{
  // 还没想好怎么配
}
`;

/** 第 4 行的 "review" 前面少了一个逗号。 */
export const jsoncMissingComma = `{
  "tasks": {
    "loop": "main"
    "review": "main"
  }
}`;

/** 第 3 行的字符串没有闭合。 */
export const jsoncUnterminatedString = `{
  "tasks": {
    "loop": "main
  }
}`;
