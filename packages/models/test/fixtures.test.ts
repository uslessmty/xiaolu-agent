import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { CompatOptions, ModelProfile, ModelRequest, StreamEvent } from '@xiaolu-agent/core';
import { assembleMessage } from '@xiaolu-agent/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildChatCompletionsRequest } from '../src/openai-compatible/index.js';
import { createOpenAiCompatibleProvider } from '../src/openai-compatible/index.js';

const FIXTURE_KEY_ENV = 'XIAOLU_AGENT_FIXTURE_KEY';
const FIXTURES_DIR = fileURLToPath(new URL('./fixtures/', import.meta.url));
const REQUIRED_PROFILE_KEYS = {
  id: 'string',
  supportsTools: 'boolean',
  supportsParallelToolCalls: 'boolean',
  reasoning: 'string',
  structuredOutput: 'string',
  supportsImageInput: 'boolean',
  supportsVideoInput: 'boolean',
  supportsAudioInput: 'boolean',
  supportsFileInput: 'boolean',
  promptCaching: 'string',
  contextWindow: 'number',
  maxOutputTokens: 'number',
  systemPrompt: 'string',
  toolResult: 'string',
} as const;

const fixtureDirectories = readdirSync(FIXTURES_DIR, { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name);

beforeAll(() => {
  process.env[FIXTURE_KEY_ENV] = 'fixture-placeholder';
});

afterAll(() => {
  Reflect.deleteProperty(process.env, FIXTURE_KEY_ENV);
});

describe('fixture 回放', () => {
  it('至少有一份 fixture，否则回放测试等于空跑', () => {
    expect(fixtureDirectories.length).toBeGreaterThanOrEqual(4);
  });

  it.each(fixtureDirectories)('%s：请求映射、响应解析与组装都与存档一致', async directory => {
    const expected = mustRecord(parseJsonFile(directory, 'expected.json'), 'expected.json');
    const recorded = nestedRecord(expected, 'recorded');

    // 人工 review 闸门：没对照过原始流的 fixture 不能进回放。
    expect(recorded.reviewed, `${directory} 的 recorded.reviewed 必须为 true`).toBe(true);
    expect(['recorded', 'openai-docs']).toContain(recorded.source);

    const profile = profileOf(nestedRecord(expected, 'profile'));
    const compat = compatOf(nestedRecord(expected, 'compat'));
    const input = requestOf(nestedRecord(expected, 'input'));

    // 1. 请求映射：内部请求 → 请求体，必须与存档的 request.json 完全一致。
    await expect(buildChatCompletionsRequest(input, { profile, compat })).resolves.toEqual(
      parseJsonFile(directory, 'request.json'),
    );

    // 2. 响应解析：存档的原始响应字节 → 事件序列。
    const streamBytes = new Uint8Array(readFileSync(join(FIXTURES_DIR, directory, 'stream.sse')));
    const fetchStub: typeof globalThis.fetch = () =>
      Promise.resolve(
        new Response(streamBytes, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
      );
    const provider = createOpenAiCompatibleProvider({
      id: String(recorded.provider),
      baseUrl: 'http://fixture.invalid/v1',
      apiKeyEnv: FIXTURE_KEY_ENV,
      compat,
      profiles: new Map([[profile.id, profile]]),
      fetch: fetchStub,
    });
    const events: StreamEvent[] = [];
    for await (const event of provider.stream(input, { model: profile.id })) events.push(event);

    expect(events).toEqual(expected.events);

    // 3. 组装：事件序列 → assistant 消息、用量与结束原因。
    expect(assembleMessage(events)).toEqual(
      mustRecord(expected['assembled'], 'expected.json 的 assembled'),
    );
  });
});

function parseJsonFile(directory: string, fileName: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES_DIR, directory, fileName), 'utf8')) as unknown;
}

function mustRecord(value: unknown, what: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${what} 必须是对象`);
  return value;
}

function nestedRecord(parent: Record<string, unknown>, key: string): Record<string, unknown> {
  return mustRecord(parent[key], `expected.json 的 ${key}`);
}

/** 逐项核对类型后再当成 ModelProfile 用；缺字段或类型不对直接让测试失败。 */
function profileOf(record: Record<string, unknown>): ModelProfile {
  for (const [key, expectedType] of Object.entries(REQUIRED_PROFILE_KEYS)) {
    if (typeof record[key] !== expectedType) throw new Error(`profile.${key} 不是 ${expectedType}`);
  }
  return record as unknown as ModelProfile;
}

function compatOf(record: Record<string, unknown>): CompatOptions {
  return { ...record };
}

/** 只核对到"消息数组 + 每条有角色与部件数组"这一层；部件的形状由请求映射与回放断言把关。 */
function requestOf(input: Record<string, unknown>): ModelRequest {
  const messages: unknown = input.messages;
  if (!Array.isArray(messages)) throw new Error('input.messages 必须是数组');
  for (const message of messages) {
    if (!isRecord(message) || typeof message.role !== 'string' || !Array.isArray(message.parts)) {
      throw new Error('input.messages 的每一项都要有 role 与 parts');
    }
  }
  return input as unknown as ModelRequest;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
