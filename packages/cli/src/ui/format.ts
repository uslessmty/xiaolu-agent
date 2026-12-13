import type { Pricing } from '@xiaolu-agent/core';

const COMMA = ',';
const DIGITS_PER_GROUP = 3;
const NO_PRICE = 'unknown';

/** 128000 → `128,000`：给表格里的 token 数用。 */
export function formatCount(value: number): string {
  const digits = String(Math.trunc(value));
  const headLength = ((digits.length - 1) % DIGITS_PER_GROUP) + 1;
  const head = digits.slice(0, headLength);
  const groups: string[] = [];
  for (let start = headLength; start < digits.length; start += DIGITS_PER_GROUP) {
    groups.push(digits.slice(start, start + DIGITS_PER_GROUP));
  }
  return [head, ...groups].join(COMMA);
}

/** 每 100 万 tokens 的单价：`0.6·2.2`；没有单价时是 `unknown`。 */
export function formatPrice(pricing: Pricing | undefined): string {
  return pricing === undefined ? NO_PRICE : `${String(pricing.input)}·${String(pricing.output)}`;
}
