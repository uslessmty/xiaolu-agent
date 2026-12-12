import type { ModelRequest, ReasoningParams } from '@xiaolu-agent/core';
import { ConfigError, InvalidRequestError } from '@xiaolu-agent/core';
import { describe, expect, it } from 'vitest';

import { buildChatCompletionsRequest } from '../src/chat-completions/request.js';
import {
  memoryMediaStore,
  OPENAI_LIKE_COMPAT,
  profileOf,
  THINKING_TYPE_COMPAT,
} from './profiles.js';

const LINE_FEED = String.fromCharCode(10);
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
const PARAGRAPH_BREAK = LINE_FEED + LINE_FEED;

function text(text: string) {
  return { type: 'text' as const, text };
}

function build(
  request: ModelRequest,
  overrides: Parameters<typeof profileOf>[0] = {},
  compat = {},
) {
  return buildChatCompletionsRequest(request, {
    profile: profileOf(overrides),
    compat,
    model: 'test-model',
  });
}

describe('buildChatCompletionsRequest：消息映射', () => {
  it('system 消息按 profile.systemPrompt 选角色；多条 text 以空行拼接；只有 text 的 user 内容是字符串', async () => {
    const body = await build({
      messages: [
        { role: 'system', parts: [text('第一段'), text('第二段')] },
        { role: 'user', parts: [text('你好')] },
      ],
    });

    expect(body.messages).toEqual([
      { role: 'system', content: ['第一段', '第二段'].join(PARAGRAPH_BREAK) },
      { role: 'user', content: '你好' },
    ]);
    expect(body.model).toBe('test-model');
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
  });

  it('systemPrompt 为 developer 时角色名换成 developer', async () => {
    const body = await build(
      { messages: [{ role: 'system', parts: [text('be terse')] }] },
      { systemPrompt: 'developer' },
    );

    expect(body.messages).toEqual([{ role: 'developer', content: 'be terse' }]);
  });

  it('systemPrompt 为 field：这条线路没有顶层字段，拒绝', async () => {
    await expect(
      build({ messages: [{ role: 'system', parts: [text('x')] }] }, { systemPrompt: 'field' }),
    ).rejects.toBeInstanceOf(InvalidRequestError);
  });

  it('assistant：text 拼成 content，没有 text 时为 null；reasoning 不回传；tool-call 进 tool_calls', async () => {
    const body = await build({
      messages: [
        {
          role: 'assistant',
          parts: [
            { type: 'reasoning', text: '想一想' },
            { type: 'tool-call', id: 'call_1', name: 'lookup', input: { key: 'a' } },
          ],
        },
        {
          role: 'assistant',
          parts: [text('结果如上'), { type: 'tool-call', id: 'call_2', name: 'noop', input: {} }],
        },
      ],
    });

    expect(body.messages).toEqual([
      {
        role: 'assistant',
        content: null,
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: { name: 'lookup', arguments: '{"key":"a"}' },
          },
        ],
      },
      {
        role: 'assistant',
        content: '结果如上',
        tool_calls: [
          { id: 'call_2', type: 'function', function: { name: 'noop', arguments: '{}' } },
        ],
      },
    ]);
  });

  it('tool 消息：每个 tool-result 部件一条，isError 不编码；结果里的图片进 content 数组', async () => {
    const body = await build({
      messages: [
        {
          role: 'tool',
          parts: [
            { type: 'tool-result', toolCallId: 'call_1', name: 'lookup', content: [text('ok')] },
            {
              type: 'tool-result',
              toolCallId: 'call_2',
              name: 'shot',
              content: [
                text('截图如下'),
                { type: 'image', mime: 'image/png', source: { data: PNG_BASE64 } },
              ],
              isError: true,
            },
          ],
        },
      ],
    });

    expect(body.messages).toEqual([
      { role: 'tool', tool_call_id: 'call_1', content: 'ok' },
      {
        role: 'tool',
        tool_call_id: 'call_2',
        content: [
          { type: 'text', text: '截图如下' },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_BASE64}` } },
        ],
      },
    ]);
  });

  it('tools 映射成 function 定义；tool_choice 不暴露', async () => {
    const body = await build({
      messages: [{ role: 'user', parts: [text('hi')] }],
      tools: [{ name: 'lookup', description: '查一下', inputSchema: { type: 'object' } }],
    });

    expect(body.tools).toEqual([
      {
        type: 'function',
        function: { name: 'lookup', description: '查一下', parameters: { type: 'object' } },
      },
    ]);
    expect(body).not.toHaveProperty('tool_choice');
  });
});

describe('buildChatCompletionsRequest：媒体', () => {
  it('四种媒体块进请求体，保持部件原顺序；url 原样转发', async () => {
    const body = await build({
      messages: [
        {
          role: 'user',
          parts: [
            { type: 'image', mime: 'image/jpeg', source: { url: 'https://example.com/a.jpg' } },
            { type: 'video', mime: 'video/mp4', source: { data: 'AAAA' } },
            { type: 'audio', mime: 'audio/mpeg', source: { data: 'BBBB' } },
            { type: 'file', mime: 'application/pdf', source: { data: 'CCCC' }, name: 'doc.pdf' },
            text('看看这些'),
          ],
        },
      ],
    });

    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: 'https://example.com/a.jpg' } },
          { type: 'video_url', video_url: { url: 'data:video/mp4;base64,AAAA' } },
          { type: 'input_audio', input_audio: { data: 'BBBB', format: 'mp3' } },
          {
            type: 'file',
            file: { filename: 'doc.pdf', file_data: 'data:application/pdf;base64,CCCC' },
          },
          { type: 'text', text: '看看这些' },
        ],
      },
    ]);
  });

  it('ref 来源：有媒体库就取字节拼 data URL，没有就拒绝', async () => {
    const request: ModelRequest = {
      messages: [
        {
          role: 'user',
          parts: [{ type: 'image', mime: 'image/png', source: { ref: 'sha-1' } }, text('看图')],
        },
      ],
    };
    const store = memoryMediaStore({ 'sha-1': 'raw-bytes' });

    const body = await buildChatCompletionsRequest(request, {
      profile: profileOf(),
      mediaStore: store,
    });
    expect(body.messages).toEqual([
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: `data:image/png;base64,${btoa('raw-bytes')}` } },
          { type: 'text', text: '看图' },
        ],
      },
    ]);

    await expect(
      buildChatCompletionsRequest(request, { profile: profileOf() }),
    ).rejects.toBeInstanceOf(InvalidRequestError);
  });

  it('视频超过 maxInlineBytes（按解码后字节数）→ 拒绝；没超 → 放行', async () => {
    // 'AAAA' 解码后是 3 字节。
    const request: ModelRequest = {
      messages: [
        {
          role: 'user',
          parts: [{ type: 'video', mime: 'video/mp4', source: { data: 'AAAA' } }, text('看视频')],
        },
      ],
    };

    await expect(
      build(request, { supportsVideoInput: true, videoInputLimits: { maxInlineBytes: 2 } }),
    ).rejects.toBeInstanceOf(InvalidRequestError);
    await expect(
      build(request, { supportsVideoInput: true, videoInputLimits: { maxInlineBytes: 3 } }),
    ).resolves.toBeDefined();
  });

  it.each([
    [
      'field 方式的 system 提示',
      { systemPrompt: 'field' as const },
      [{ role: 'system' as const, parts: [text('x')] }],
    ],
    [
      '音频的 url 来源',
      {},
      [
        {
          role: 'user' as const,
          parts: [
            { type: 'audio' as const, mime: 'audio/wav', source: { url: 'https://e.com/a.wav' } },
          ],
        },
      ],
    ],
    [
      '认不出的音频 mime',
      {},
      [
        {
          role: 'user' as const,
          parts: [{ type: 'audio' as const, mime: 'audio/ogg', source: { data: 'AA' } }],
        },
      ],
    ],
    [
      '文件的 url 来源',
      {},
      [
        {
          role: 'user' as const,
          parts: [
            {
              type: 'file' as const,
              mime: 'application/pdf',
              source: { url: 'https://e.com/a.pdf' },
              name: 'a.pdf',
            },
          ],
        },
      ],
    ],
    [
      'tool 结果里的视频',
      {},
      [
        {
          role: 'tool' as const,
          parts: [
            {
              type: 'tool-result' as const,
              toolCallId: 'c',
              name: 'n',
              content: [{ type: 'video' as const, mime: 'video/mp4', source: { data: 'AA' } }],
            },
          ],
        },
      ],
    ],
  ])('这条线路表达不了的输入（%s）→ InvalidRequestError', async (_name, overrides, messages) => {
    await expect(build({ messages }, overrides)).rejects.toBeInstanceOf(InvalidRequestError);
  });
});

describe('buildChatCompletionsRequest：参数', () => {
  const sampling = { maxTokens: 100, temperature: 0.5, topP: 0.9, stopSequences: ['END'], seed: 7 };

  it('maxTokens 的字段名取 compat.maxTokensField；by-reasoning 只在推理模型上换字段', async () => {
    const plain = await build({
      messages: [{ role: 'user', parts: [text('hi')] }],
      params: sampling,
    });
    const reasoning = await build(
      { messages: [{ role: 'user', parts: [text('hi')] }], params: sampling },
      { reasoning: 'effort' },
      OPENAI_LIKE_COMPAT,
    );

    expect(plain.max_tokens).toBe(100);
    expect(plain).not.toHaveProperty('max_completion_tokens');
    expect(plain).toMatchObject({ temperature: 0.5, top_p: 0.9, stop: ['END'], seed: 7 });
    expect(reasoning.max_completion_tokens).toBe(100);
    expect(reasoning).not.toHaveProperty('max_tokens');
    expect(reasoning).not.toHaveProperty('temperature');
    expect(reasoning).not.toHaveProperty('top_p');
    expect(reasoning).toHaveProperty('stop', ['END']);
  });

  it('sendStreamOptions 为假时不发 stream_options；params 缺省时什么都不发', async () => {
    const body = await build(
      { messages: [{ role: 'user', parts: [text('hi')] }] },
      {},
      { sendStreamOptions: false },
    );

    expect(body).not.toHaveProperty('stream_options');
    expect(Object.keys(body).sort()).toEqual(['messages', 'model', 'stream']);
  });
});

describe('buildChatCompletionsRequest：思考控制策略', () => {
  const ask = (
    reasoning: ReasoningParams,
    overrides: Parameters<typeof profileOf>[0] = {},
    compat: Parameters<typeof build>[2] = {},
  ) =>
    build(
      { messages: [{ role: 'user', parts: [text('hi')] }], params: { reasoning } },
      overrides,
      compat,
    );

  it('reasoning 参数缺省：任何策略都不发字段', async () => {
    for (const reasoningRequest of [
      'none',
      'openai-effort',
      'thinking-type',
      'qwen-enable-thinking',
    ] as const) {
      const body = await build(
        { messages: [{ role: 'user', parts: [text('hi')] }] },
        { reasoning: 'effort' },
        { reasoningRequest },
      );
      expect(body).not.toHaveProperty('reasoning_effort');
      expect(body).not.toHaveProperty('thinking');
      expect(body).not.toHaveProperty('enable_thinking');
    }
  });

  it('none：任何 reasoning 参数都是配置错误', async () => {
    await expect(ask({ enabled: true })).rejects.toBeInstanceOf(ConfigError);
    await expect(ask({ effort: 'high' }, { reasoning: 'effort' })).rejects.toBeInstanceOf(
      ConfigError,
    );
  });

  it('openai-effort：effort 模型发 reasoning_effort；onoff 模型与 budget 是配置错误', async () => {
    const onoffProfile = { reasoning: 'onoff' as const };
    const effortProfile = { reasoning: 'effort' as const };
    const budgetProfile = { reasoning: 'budget' as const };

    await expect(ask({ enabled: true }, onoffProfile, OPENAI_LIKE_COMPAT)).rejects.toBeInstanceOf(
      ConfigError,
    );
    await expect(
      ask({ budgetTokens: 1024 }, budgetProfile, OPENAI_LIKE_COMPAT),
    ).rejects.toBeInstanceOf(ConfigError);
    await expect(ask({ effort: 'high' }, effortProfile, OPENAI_LIKE_COMPAT)).resolves.toMatchObject(
      {
        reasoning_effort: 'high',
      },
    );
  });

  it('thinking-type：开关模型发 thinking.type；effort 模型必须同发 thinking.type=enabled 与 reasoning_effort', async () => {
    const onoffProfile = { reasoning: 'onoff' as const };
    const effortProfile = { reasoning: 'effort' as const };

    await expect(ask({ enabled: true }, onoffProfile, THINKING_TYPE_COMPAT)).resolves.toMatchObject(
      {
        thinking: { type: 'enabled' },
      },
    );
    await expect(
      ask({ enabled: false }, onoffProfile, THINKING_TYPE_COMPAT),
    ).resolves.toMatchObject({
      thinking: { type: 'disabled' },
    });
    await expect(
      ask({ effort: 'high' }, effortProfile, THINKING_TYPE_COMPAT),
    ).resolves.toMatchObject({
      thinking: { type: 'enabled' },
      reasoning_effort: 'high',
    });
    await expect(
      ask({ budgetTokens: 1024 }, effortProfile, THINKING_TYPE_COMPAT),
    ).rejects.toBeInstanceOf(ConfigError);
  });

  it('qwen-enable-thinking：只认开关，发 enable_thinking', async () => {
    const compat = { reasoningRequest: 'qwen-enable-thinking' as const };
    const onoffProfile = { reasoning: 'onoff' as const };
    const effortProfile = { reasoning: 'effort' as const };

    await expect(ask({ enabled: true }, onoffProfile, compat)).resolves.toMatchObject({
      enable_thinking: true,
    });
    await expect(ask({ effort: 'low' }, effortProfile, compat)).rejects.toBeInstanceOf(ConfigError);
  });

  it('配置错误带路径 params.reasoning，且点名模型', async () => {
    const caught: unknown = await ask({ enabled: true }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(ConfigError);
    if (!(caught instanceof ConfigError)) throw new Error('预期 ConfigError');
    expect(caught.issues[0]?.path).toBe('params.reasoning');
    expect(caught.issues[0]?.message).toContain('test-model');
  });
});
