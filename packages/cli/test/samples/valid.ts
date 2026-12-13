import type { HarnessConfig, ModelProfile } from '@xiaolu-agent/core';

import type { ProjectConfig } from '../../src/config/schema/project.js';

const RELAY_MODEL: ModelProfile = {
  id: 'relay-model',
  supportsTools: true,
  supportsParallelToolCalls: true,
  reasoning: 'effort',
  structuredOutput: 'json_schema',
  supportsImageInput: true,
  supportsVideoInput: false,
  supportsAudioInput: false,
  supportsFileInput: true,
  videoInputLimits: { maxInlineBytes: 1_000_000 },
  promptCaching: 'automatic',
  contextWindow: 200_000,
  maxOutputTokens: 32_000,
  systemPrompt: 'system',
  toolResult: 'role',
  cost: { input: 1, output: 2, cacheRead: 0.1 },
};

/** 一份各项都写到的用户级配置：类型与 schema 都必须通过。 */
export const validUserConfig = {
  providers: {
    'zhipuai-coding-plan': { kind: 'openai-compatible', apiKeyEnv: 'ZHIPU_API_KEY' },
    'my-relay': {
      kind: 'openai-compatible',
      name: '我的中转',
      baseUrl: 'https://relay.example.com/v1',
      apiKeyEnv: 'MY_RELAY_API_KEY',
      compat: {
        auth: 'api-key',
        reasoningRequest: 'openai-effort',
        reasoningField: 'reasoning_content',
      },
      models: [RELAY_MODEL],
    },
    'local-ollama': {
      kind: 'openai-compatible',
      baseUrl: 'http://127.0.0.1:11434/v1',
      compat: { auth: 'none' },
    },
  },
  models: {
    main: {
      use: 'zhipuai-coding-plan/glm-5.4',
      fallbacks: ['my-relay/relay-model', 'local-ollama/llama3'],
    },
  },
  tasks: { loop: 'main', review: 'zhipuai-coding-plan/glm-5.3' },
  permissions: {
    rules: [
      { tool: 'bash', match: { command: 'rm -rf' }, decision: 'deny' },
      { tool: 'read_file', decision: 'allow' },
    ],
  },
} satisfies HarnessConfig;

/** 一份合规的项目级配置：只写别名、任务，以及给已有厂商补模型声明。 */
export const validProjectConfig = {
  models: { quick: { use: 'local-ollama/llama3' } },
  tasks: { review: 'quick' },
  providers: {
    'my-relay': { models: [RELAY_MODEL, { ...RELAY_MODEL, id: 'relay-model-v2' }] },
  },
} satisfies ProjectConfig;
