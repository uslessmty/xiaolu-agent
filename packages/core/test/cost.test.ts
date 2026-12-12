import { describe, expect, it } from 'vitest';

import type { Pricing, Usage } from '../src/index.js';
import { estimateCost } from '../src/index.js';

const usage = (overrides: Partial<Usage> = {}): Usage => ({
  inputTokens: 1000,
  outputTokens: 500,
  ...overrides,
});

describe('estimateCost', () => {
  it('四项单价齐全：三类输入 token 互不重叠，各按各的单价计', () => {
    const pricing: Pricing = { input: 2, output: 8, cacheRead: 0.5, cacheWrite: 3 };
    // 未缓存 600 × 2 = 1200；缓存读 300 × 0.5 = 150；缓存写 100 × 3 = 300；合计 1650。输出 500 × 8 = 4000
    const cost = estimateCost(usage({ cacheReadTokens: 300, cacheWriteTokens: 100 }), pricing);

    expect(cost?.input).toBeCloseTo(0.00165, 12);
    expect(cost?.output).toBeCloseTo(0.004, 12);
    expect(cost?.total).toBeCloseTo(0.00565, 12);
  });

  it('缺 cacheRead 单价时按输入价算', () => {
    const cost = estimateCost(usage({ cacheReadTokens: 400 }), { input: 2, output: 8 });

    // 1000 个输入 token 全按输入价：1000 × 2 = 2000
    expect(cost?.input).toBeCloseTo(0.002, 12);
  });

  it('缺单价 → undefined；用量里没有缓存字段也能算', () => {
    expect(estimateCost(usage(), undefined)).toBeUndefined();
    expect(estimateCost(usage(), { input: 2, output: 8 })).toEqual({
      input: 0.002,
      output: 0.004,
      total: 0.006,
    });
  });

  it('单价为 0 → 费用为 0（而不是未知）', () => {
    expect(
      estimateCost(usage({ cacheReadTokens: 100 }), { input: 0, output: 0, cacheRead: 0 }),
    ).toEqual({
      input: 0,
      output: 0,
      total: 0,
    });
  });

  it('缓存子集数超出输入总量时差值钳制为 0，不出现负数', () => {
    const cost = estimateCost(usage({ cacheReadTokens: 800, cacheWriteTokens: 500 }), {
      input: 2,
      output: 0,
      cacheRead: 0.5,
      cacheWrite: 1,
    });

    // 差值 1000 − 800 − 500 < 0 → 0；缓存读 800 × 0.5 + 缓存写 500 × 1 = 900
    expect(cost?.input).toBeCloseTo(0.0009, 12);
    expect(cost?.total).toBeGreaterThanOrEqual(0);
  });
});
