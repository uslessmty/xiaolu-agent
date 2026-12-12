import type { Pricing } from './capabilities.js';
import type { Usage } from './usage.js';

/** 一次请求的费用估算，单位 USD。 */
export interface Cost {
  readonly input: number;
  readonly output: number;
  readonly total: number;
}

/** 单价的计量单位：每 100 万 tokens 多少美元。 */
const TOKENS_PER_PRICING_UNIT = 1_000_000;

/**
 * 按 token 用量估算费用。cacheRead 与 cacheWrite 是 inputTokens 的子集，三类输入 token 互不重叠地各按各的单价计；
 * 缺少的缓存单价按输入价算（高估不失真）；差值钳制为不小于 0。单价未知时返回 undefined。
 */
export function estimateCost(usage: Usage, pricing: Pricing | undefined): Cost | undefined {
  if (pricing === undefined) return undefined;
  const cacheReadTokens = usage.cacheReadTokens ?? 0;
  const cacheWriteTokens = usage.cacheWriteTokens ?? 0;
  const uncachedTokens = Math.max(0, usage.inputTokens - cacheReadTokens - cacheWriteTokens);

  const input =
    (uncachedTokens * pricing.input +
      cacheReadTokens * (pricing.cacheRead ?? pricing.input) +
      cacheWriteTokens * (pricing.cacheWrite ?? pricing.input)) /
    TOKENS_PER_PRICING_UNIT;
  const output = (usage.outputTokens * pricing.output) / TOKENS_PER_PRICING_UNIT;
  return { input, output, total: input + output };
}
