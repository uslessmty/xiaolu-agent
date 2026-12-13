import { existsSync, readFileSync } from 'node:fs';

import type {
  ConfigIssue,
  ConfigLayer,
  ConfigSource,
  HarnessConfig,
  MergedConfig,
  ModelCatalog,
  ProviderConfig,
} from '@xiaolu-agent/core';
import { createModelCatalog, isConfigError, mergeConfig } from '@xiaolu-agent/core';
import { builtinConfig } from '@xiaolu-agent/models/registry';
import type { ErrorObject, ValidateFunction } from 'ajv';

import { providerNeedsApiKey } from '../auth/status.js';
import { findProjectConfig, userConfigPath } from './discover.js';
import { parseJsonc } from './jsonc.js';
import { createValidator } from './schema/index.js';
import type { ProjectConfig } from './schema/project.js';

export interface LayerInfo {
  readonly source: ConfigSource;
  /** 配置文件的路径；内置层没有文件，用说明文字代替。 */
  readonly path: string;
}

export interface LoadConfigOptions {
  /** 生产环境传 process.env。 */
  readonly env: Record<string, string | undefined>;
  readonly homeDir: string;
  readonly cwd: string;
}

/** 一个厂商是哪几层定义的，以及它当前的模型表来自哪一层。 */
export interface ProviderOrigin {
  /** 定义了这个厂商的层，按优先级从低到高。 */
  readonly layers: readonly ConfigSource[];
  /** 当前生效的模型表来自哪一层；厂商没有模型表时省略。 */
  readonly modelsFrom?: ConfigSource;
}

export interface LoadedConfig {
  readonly merged: MergedConfig;
  /** 实际参与合并的层，按优先级从低到高。 */
  readonly layers: readonly LayerInfo[];
  /** 每个厂商的来源：哪几层定义了它、模型表来自哪一层。 */
  readonly providerOrigins: Readonly<Record<string, ProviderOrigin>>;
  /** 配置问题；非空时调用方应当拒绝继续。 */
  readonly issues: readonly ConfigIssue[];
  /** 提醒，不影响退出码。 */
  readonly warnings: readonly string[];
}

const BUILTIN_LAYER_PATH = '内置注册表';
const ROOT_PATH_LABEL = '(顶层)';
/** 设了其中任意一个就说明用户在用代理。 */
const PROXY_VARIABLE_NAMES: readonly string[] = [
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'ALL_PROXY',
  'all_proxy',
];
const PROXY_SWITCH_VARIABLE = 'NODE_USE_ENV_PROXY';

/**
 * 按 内置 → 用户级 → 项目级 的顺序读取并校验配置，再做跨层检查与合并。
 * 文件不存在不算错；语法错误或 schema 不过的层会被整层跳过。返回的合并结果总是可用的。
 */
export function loadConfig(options: LoadConfigOptions): LoadedConfig {
  const validator = createValidator();
  const issues: ConfigIssue[] = [];
  const layers: ConfigLayer[] = [builtinConfig];
  const layerInfos: LayerInfo[] = [{ source: 'builtin', path: BUILTIN_LAYER_PATH }];

  const userPath = userConfigPath(options);
  const userConfig = readLayer(userPath, 'user', validator.user, issues);
  if (userConfig !== undefined) {
    layers.push({ source: 'user', config: userConfig });
    layerInfos.push({ source: 'user', path: userPath });
  }

  const projectPath = findProjectConfig(options);
  const projectConfig =
    projectPath === undefined
      ? undefined
      : readLayer(projectPath, 'project', validator.project, issues);
  if (projectConfig !== undefined && projectPath !== undefined) {
    checkProjectLayer(projectConfig, mergeConfig(layers).config, issues);
    // 项目层只写别名、任务与模型声明，厂商的其余字段来自它下面的层。
    const completed: HarnessConfig = completeProjectLayer(
      projectConfig,
      mergeConfig(layers).config,
    );
    if (!issues.some(issue => issue.source === 'project')) {
      layers.push({ source: 'project', config: completed });
      layerInfos.push({ source: 'project', path: projectPath });
    }
  }

  const merged = mergeConfig(layers);
  if (issues.length === 0) checkReferences(issues, layers, merged);
  return {
    merged,
    layers: layerInfos,
    providerOrigins: providerOriginsOf(layers),
    issues,
    warnings: proxyWarnings(options.env),
  };
}

function providerOriginsOf(
  layers: readonly ConfigLayer[],
): Readonly<Record<string, ProviderOrigin>> {
  const origins: Record<string, { layers: ConfigSource[]; modelsFrom?: ConfigSource }> = {};
  for (const layer of layers) {
    for (const [name, provider] of Object.entries(layer.config.providers ?? {})) {
      const origin = origins[name] ?? { layers: [] };
      origin.layers.push(layer.source);
      // 模型表整表替换，所以后一层一旦写了 models，就以它为准。
      if ((provider.models ?? []).length > 0) origin.modelsFrom = layer.source;
      origins[name] = origin;
    }
  }
  return origins;
}

/** 读一层配置：文件不存在不算错；语法错误或 schema 不过都转成问题并放弃这一层。 */
function readLayer<T>(
  path: string,
  source: ConfigSource,
  validate: ValidateFunction<T>,
  issues: ConfigIssue[],
): T | undefined {
  if (!existsSync(path)) return undefined;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    issues.push({ path, message: `无法读取配置文件：${describe(error)}`, source });
    return undefined;
  }

  const parsed = parseJsonc(text, { path });
  if (parsed.issues.length > 0) {
    issues.push(...parsed.issues.map(issue => ({ ...issue, source })));
    return undefined;
  }
  const value: unknown = parsed.value ?? {};
  if (!validate(value)) {
    issues.push(...schemaIssuesOf(validate.errors ?? [], source));
    return undefined;
  }
  return value;
}

/**
 * schema 的报错转成配置问题。同一个位置缺多个必填字段时合并成一条，免得一个残缺的模型条目刷出十几行。
 */
function schemaIssuesOf(errors: readonly ErrorObject[], source: ConfigSource): ConfigIssue[] {
  const missingFields = new Map<string, string[]>();
  for (const error of errors) {
    if (error.keyword !== 'required') continue;
    const field: unknown = error.params['missingProperty'];
    const names = missingFields.get(error.instancePath);
    if (names === undefined) missingFields.set(error.instancePath, [textOf(field)]);
    else names.push(textOf(field));
  }

  const issues: ConfigIssue[] = [];
  const reportedRequiredPaths = new Set<string>();
  for (const error of errors) {
    if (error.keyword === 'required') {
      if (reportedRequiredPaths.has(error.instancePath)) continue;
      reportedRequiredPaths.add(error.instancePath);
      issues.push({
        path: pathFromInstancePath(error.instancePath),
        message: `缺少必填字段 ${(missingFields.get(error.instancePath) ?? []).join('、')}`,
        source,
      });
      continue;
    }
    issues.push(schemaIssueOf(error, source));
  }
  return issues;
}

/** 项目级能写什么，除了 schema 之外还有一条：不能新建厂商。 */
function checkProjectLayer(
  project: ProjectConfig,
  base: HarnessConfig,
  issues: ConfigIssue[],
): void {
  for (const name of Object.keys(project.providers ?? {})) {
    if (!Object.hasOwn(base.providers ?? {}, name)) {
      issues.push({
        path: `providers.${name}`,
        message: '项目级配置不能新建厂商；要加厂商请写在用户级配置里',
        source: 'project',
      });
    }
  }
}

/** 把项目层的厂商条目补全成完整的 ProviderConfig：kind 等字段取自它下面的层。 */
function completeProjectLayer(project: ProjectConfig, base: HarnessConfig): HarnessConfig {
  const { providers, models, tasks } = project;
  if (providers === undefined) {
    return {
      ...(models === undefined ? {} : { models }),
      ...(tasks === undefined ? {} : { tasks }),
    };
  }
  const completed: Record<string, ProviderConfig> = {};
  for (const [name, override] of Object.entries(providers)) {
    const existing = base.providers?.[name];
    completed[name] =
      existing === undefined
        ? { kind: 'openai-compatible', ...override }
        : { ...existing, ...override };
  }
  return {
    ...(models === undefined ? {} : { models }),
    ...(tasks === undefined ? {} : { tasks }),
    providers: completed,
  };
}

/** schema 管不了的规则：compat 只能用于兼容线路、需要 key 的厂商要有 apiKeyEnv、引用都能解析。 */
function checkReferences(
  issues: ConfigIssue[],
  layers: readonly ConfigLayer[],
  merged: MergedConfig,
): void {
  const userLayer = layers.find(layer => layer.source === 'user');

  for (const [name, provider] of Object.entries(userLayer?.config.providers ?? {})) {
    if (provider.compat !== undefined && provider.kind !== 'openai-compatible') {
      issues.push({
        path: `providers.${name}.compat`,
        message: 'compat 只能写在 openai-compatible 厂商上',
        source: 'user',
      });
    }
  }
  for (const [name, provider] of Object.entries(merged.config.providers ?? {})) {
    if (providerNeedsApiKey(provider) && provider.apiKeyEnv === undefined) {
      issues.push({
        path: `providers.${name}.apiKeyEnv`,
        message:
          '这个厂商需要 key，但没有配置 apiKeyEnv；不需要 key 的厂商请写 compat.auth = "none"',
        source: Object.hasOwn(userLayer?.config.providers ?? {}, name) ? 'user' : 'builtin',
      });
    }
  }

  const catalog = createModelCatalog(merged.config);
  for (const [task, reference] of Object.entries(merged.config.tasks ?? {})) {
    reportReference(
      catalog,
      reference,
      `tasks.${task}`,
      sourceOfEntry(layers, 'tasks', task),
      issues,
    );
  }
  for (const alias of Object.keys(merged.config.models ?? {})) {
    reportReference(
      catalog,
      alias,
      `models.${alias}`,
      sourceOfEntry(layers, 'models', alias),
      issues,
    );
  }
}

/** 把"这个引用解析不了"的配置错误转成一条问题，路径指向别名表或任务表的那一项。 */
function reportReference(
  catalog: ModelCatalog,
  reference: string,
  path: string,
  source: ConfigSource,
  issues: ConfigIssue[],
): void {
  try {
    catalog.aliasChain(reference);
  } catch (error) {
    if (!isConfigError(error)) throw error;
    const details = error.issues
      .map(issue =>
        issue.path === reference ? issue.message : `${issue.message}（${issue.path}）`,
      )
      .join('；');
    issues.push({ path, message: details, source });
  }
}

/** 这一项是哪一层定的：取优先级最高的那一层。 */
function sourceOfEntry(
  layers: readonly ConfigLayer[],
  table: 'tasks' | 'models',
  key: string,
): ConfigSource {
  for (const layer of [...layers].reverse()) {
    if (Object.hasOwn(layer.config[table] ?? {}, key)) return layer.source;
  }
  return layers.at(-1)?.source ?? 'builtin';
}

function schemaIssueOf(error: ErrorObject, source: ConfigSource): ConfigIssue {
  return { path: pathOf(error), message: describeValidationError(error), source };
}

/** 配置里的位置：ajv 的实例路径（/providers/x/models/0）转成点分路径，数组下标原样保留；多出来的字段名接在末尾。 */
function pathOf(error: ErrorObject): string {
  const base = pathFromInstancePath(error.instancePath);
  const extraProperty: unknown =
    error.keyword === 'additionalProperties' ? error.params['additionalProperty'] : undefined;
  return typeof extraProperty === 'string' ? `${base}.${extraProperty}` : base;
}

function pathFromInstancePath(instancePath: string): string {
  const segments = instancePath.split('/').filter(segment => segment.length > 0);
  return segments.length === 0 ? ROOT_PATH_LABEL : segments.join('.');
}

function describeValidationError(error: ErrorObject): string {
  const param = (name: string): string => {
    const value: unknown = error.params[name];
    return textOf(value);
  };
  const paramCount = Object.keys(error.params).length;
  const details = paramCount === 0 ? '' : `：${textOf(error.params)}`;
  switch (error.keyword) {
    case 'additionalProperties':
      return `不能出现这里没有定义的字段 ${param('additionalProperty')}`;
    case 'enum':
      return `只能是以下之一：${allowedValuesOf(error)}`;
    case 'const':
      return `必须是 ${param('allowedValue')}`;
    case 'type':
      return `类型应当是${typeLabelOf(param('type'))}`;
    case 'format':
      return '不是一个合法的 URL';
    case 'minLength':
      return '不能是空字符串';
    case 'minimum':
      return `不能小于 ${param('minimum')}`;
    case 'maximum':
      return `不能大于 ${param('maximum')}`;
    default:
      return `没有通过校验（${error.keyword}）${details}`;
  }
}

function allowedValuesOf(error: ErrorObject): string {
  const values: unknown = error.params['allowedValues'];
  return Array.isArray(values) ? values.map(value => textOf(value)).join(' | ') : textOf(values);
}

function typeLabelOf(type: string): string {
  const labels: Readonly<Record<string, string>> = {
    object: '对象',
    array: '数组',
    string: '字符串',
    number: '数字',
    integer: '整数',
    boolean: '布尔值',
    null: 'null',
  };
  return type
    .split(',')
    .map(name => labels[name.trim()] ?? name.trim())
    .join('或');
}

/** 把任意值转成可读文本；对象与数组用 JSON 表示。 */
function textOf(value: unknown): string {
  if (typeof value === 'string') return value;
  const serialized: unknown = JSON.stringify(value);
  return typeof serialized === 'string' ? serialized : String(value);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function proxyWarnings(env: Record<string, string | undefined>): string[] {
  const proxyIsSet = PROXY_VARIABLE_NAMES.some(name => (env[name] ?? '').length > 0);
  if (!proxyIsSet || env[PROXY_SWITCH_VARIABLE] === '1') return [];
  return [
    `检测到代理环境变量，但 ${PROXY_SWITCH_VARIABLE} 没有打开：这个开关只在进程启动时读取，CLI 无法替你打开；需要走代理时请设置 ${PROXY_SWITCH_VARIABLE}=1 后重新运行。`,
  ];
}
