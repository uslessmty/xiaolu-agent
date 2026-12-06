import type { PermissionRule } from '../permissions/rule.js';
import type { ConfigSource, HarnessConfig } from './types.js';

export interface ConfigLayer {
  readonly source: ConfigSource;
  readonly config: HarnessConfig;
}

export interface RuleLayer {
  readonly source: ConfigSource;
  readonly rules: readonly PermissionRule[];
}

export interface MergedConfig {
  readonly config: HarnessConfig;
  readonly ruleLayers: readonly RuleLayer[];
}

const UNSAFE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * 按优先级从低到高合并受信的配置层。
 * 对象递归深合并，数组整体替换，值为 undefined 的键视为不存在；
 * permissions.rules 不参与合并，按层原样返回（只含至少有一条规则的层）。不修改输入。
 */
export function mergeConfig(layers: readonly ConfigLayer[]): MergedConfig {
  const ruleLayers: RuleLayer[] = [];
  let config: HarnessConfig = {};
  for (const layer of layers) {
    const rules = layer.config.permissions?.rules ?? [];
    if (rules.length > 0) ruleLayers.push({ source: layer.source, rules });
    config = mergeRecords(config, withoutPermissionRules(layer.config));
  }
  return { config, ruleLayers };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mergeValues(baseValue: unknown, overrideValue: unknown): unknown {
  if (!isRecord(baseValue) || !isRecord(overrideValue)) return overrideValue;
  return mergeRecords(baseValue, overrideValue);
}

function mergeRecords(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const [key, baseValue] of Object.entries(base)) {
    if (!UNSAFE_KEYS.has(key)) merged[key] = baseValue;
  }
  for (const [key, overrideValue] of Object.entries(override)) {
    if (UNSAFE_KEYS.has(key) || overrideValue === undefined) continue;
    merged[key] = mergeValues(merged[key], overrideValue);
  }
  return merged;
}

function withoutPermissionRules(config: HarnessConfig): HarnessConfig {
  if (config.permissions === undefined) return config;
  return { ...config, permissions: omit(config.permissions, 'rules') };
}

function omit<T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> {
  const copy: Partial<T> = { ...value };
  Reflect.deleteProperty(copy, key);
  return copy as Omit<T, K>;
}
