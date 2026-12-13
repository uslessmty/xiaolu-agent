import { afterEach, describe, expect, it } from 'vitest';

import { validUserConfig } from './samples/valid.js';
import {
  createCliHarness,
  outputLines,
  removeTemporaryDirectories,
  writeUserConfig,
} from './support/cli.js';

afterEach(removeTemporaryDirectories);

interface ModelRow {
  readonly provider: string;
  readonly model: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly reasoning: string;
  readonly input: readonly string[];
  readonly cost: { readonly input: number; readonly output: number } | null;
  readonly source: string;
}

function parseRows(text: string): ModelRow[] {
  return JSON.parse(text) as ModelRow[];
}

describe('models list', () => {
  it('表格：表头、模态字母、千分位、价格与来源', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['models', 'list']);

    expect(exitCode).toBe(0);
    const lines = outputLines(harness);
    expect(lines[0]).toContain('厂商');
    expect(lines[0]).toContain('输入 T I V A F');
    expect(lines[0]).toContain('价格 美元/1M');
    expect(lines[0]).toContain('来源');

    const json = createCliHarness();
    await json.run(['models', 'list', '--json']);
    const sample = parseRows(json.outputText()).find(
      row => row.provider === 'zhipuai-coding-plan' && row.model === 'glm-5.4',
    );
    if (sample === undefined) throw new Error('内置注册表里没有 zhipuai-coding-plan/glm-5.4');
    const row = lines.find(
      line => line.startsWith('zhipuai-coding-plan') && line.includes('glm-5.4'),
    );
    if (row === undefined) throw new Error('表格里没有 zhipuai-coding-plan/glm-5.4 这一行');
    expect(row).toContain(sample.model);
    expect(row).toContain(formatCount(sample.contextWindow));
    expect(row).toContain(formatCount(sample.maxOutputTokens));
    expect(row).toContain(sample.reasoning);
    expect(row).toContain(expectedModalityLetters(sample.input));
    expect(row).toContain(formatPrice(sample.cost));
    expect(row).toContain('内置');
  });

  it('--provider 只看一个厂商；厂商不存在返回 1；开放厂商说明一句', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['models', 'list', '--provider', 'kimi', '--json']);

    expect(exitCode).toBe(0);
    const rows = parseRows(harness.outputText());
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every(row => row.provider === 'kimi')).toBe(true);

    const open = createCliHarness();
    expect(await open.run(['models', 'list', '--provider', 'ollama'])).toBe(0);
    expect(open.outputText()).toContain('ollama 是开放厂商');

    const missing = createCliHarness();
    expect(await missing.run(['models', 'list', '--provider', 'no-such-provider'])).toBe(1);
    expect(missing.errorText()).toContain('找不到厂商 no-such-provider');
  });

  it('--json：每项的字段', async () => {
    const harness = createCliHarness();

    const exitCode = await harness.run(['models', 'list', '--json']);

    expect(exitCode).toBe(0);
    const rows = parseRows(harness.outputText());
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(typeof row.provider).toBe('string');
      expect(typeof row.model).toBe('string');
      expect(typeof row.contextWindow).toBe('number');
      expect(typeof row.maxOutputTokens).toBe('number');
      expect(row.input[0]).toBe('text');
      expect(['builtin', 'user', 'project']).toContain(row.source);
    }
    const cost = rows.find(row => row.cost !== null)?.cost;
    if (cost === null || cost === undefined) throw new Error('没有任何一行带单价');
    expect(typeof cost.input).toBe('number');
    expect(typeof cost.output).toBe('number');
  });

  it('用户级配置替换了某个厂商的模型表：来源标成用户', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, JSON.stringify(validUserConfig, null, 2));
    });

    const exitCode = await harness.run(['models', 'list', '--provider', 'my-relay', '--json']);

    expect(exitCode).toBe(0);
    const rows = parseRows(harness.outputText());
    expect(rows.map(row => row.model)).toEqual(['relay-model']);
    expect(rows.every(row => row.source === 'user')).toBe(true);
  });

  it('配置有问题：逐条报出并返回 2', async () => {
    const harness = createCliHarness(sandbox => {
      writeUserConfig(sandbox, '{ "tasks": { "loop": "nope" } }');
    });

    const exitCode = await harness.run(['models', 'list']);

    expect(exitCode).toBe(2);
    expect(harness.outputText()).toBe('');
    expect(harness.errorText()).toContain('tasks.loop');
  });
});

function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

function formatPrice(cost: { readonly input: number; readonly output: number } | null): string {
  return cost === null ? 'unknown' : `${String(cost.input)}·${String(cost.output)}`;
}

/** 与表格里的写法一致：文本永远有，其余四种按 json 里的 input 数组点亮。 */
function expectedModalityLetters(input: readonly string[]): string {
  const letters = ['T'];
  for (const [letter, name] of [
    ['I', 'image'],
    ['V', 'video'],
    ['A', 'audio'],
    ['F', 'file'],
  ] as const) {
    letters.push(input.includes(name) ? letter : '·');
  }
  return letters.join(' ');
}
