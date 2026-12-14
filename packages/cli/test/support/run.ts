import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import type { ModelProfile, Pricing, ProviderConfig } from '@xiaolu-agent/core';
import type { FakeModelServer, FakeScript } from '@xiaolu-agent/fake-model';
import { startFakeModel } from '@xiaolu-agent/fake-model';

/** `run` 命令测试用的厂商配置里写的环境变量名；只用在一个不存在的名字上，不会碰到真实凭证。 */
export const FAKE_KEY_ENV = 'XIAOLU_RUN_TEST_KEY';

const CLI_PATH = fileURLToPath(new URL('../../dist/cli.js', import.meta.url));
/** 一次 spawn 的子进程最多给这么久。 */
const PROCESS_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 5;

const execFileAsync = promisify(execFile);
const openServers: FakeModelServer[] = [];

export async function startFakeModelFor(script: FakeScript): Promise<FakeModelServer> {
  const server = await startFakeModel(script);
  openServers.push(server);
  return server;
}

export async function closeFakeModels(): Promise<void> {
  await Promise.all(openServers.splice(0).map(server => server.close()));
}

/** 一份各项都写到的模型条目：按级别控制思考、能读图片与 PDF、单价 in 1 / out 2。测试按需覆盖。 */
export type ModelProfileOverrides = Omit<Partial<ModelProfile>, 'cost'> & {
  readonly cost?: Pricing | undefined;
};

const DEFAULT_COST: Pricing = { input: 1, output: 2 };

export function fakeModelProfile(overrides: ModelProfileOverrides = {}): ModelProfile {
  const { cost, ...capabilities } = overrides;
  const hasOwnCost = Object.hasOwn(overrides, 'cost');
  return {
    id: 'x',
    supportsTools: true,
    supportsParallelToolCalls: true,
    reasoning: 'effort',
    structuredOutput: 'none',
    supportsImageInput: true,
    supportsVideoInput: false,
    supportsAudioInput: false,
    supportsFileInput: true,
    promptCaching: 'none',
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    systemPrompt: 'system',
    toolResult: 'role',
    ...capabilities,
    ...(!hasOwnCost ? { cost: DEFAULT_COST } : cost === undefined ? {} : { cost }),
  };
}

/** 一个指向假模型的厂商：带模型表，思考控制与响应里的思考字段按智谱的写法。 */
export function fakeProvider(baseUrl: string, models: readonly ModelProfile[]): ProviderConfig {
  return {
    kind: 'openai-compatible',
    baseUrl,
    apiKeyEnv: FAKE_KEY_ENV,
    compat: { reasoningRequest: 'thinking-type', reasoningField: 'reasoning_content' },
    models,
  };
}

/** 假模型收到的第 index 个请求的请求体；不是对象时让测试失败。 */
export function requestBodyOf(server: FakeModelServer, index = 0): Record<string, unknown> {
  const body = server.requests[index]?.body;
  return recordOf(body, `第 ${String(index + 1)} 个请求的请求体`);
}

/** 把一个 unknown 收成一个可断言的对象；收不了时让测试失败。 */
export function recordOf(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} 不是一个对象`);
  }
  return value as Record<string, unknown>;
}

/** 轮询等到条件成立；超时就让测试失败。给"流到一半再做点什么"的用例用。 */
export async function waitUntil(
  condition: () => boolean,
  timeoutMs = 5000,
  what = '等待的条件',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`${what}：${String(timeoutMs)} 毫秒内没有发生`);
    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/** 子进程的环境变量从零构造：只给临时 home（加调用方要的几项），不继承开发机的配置与凭证。 */
export function isolatedProcessEnv(
  home: string,
  extra: Readonly<Record<string, string>> = {},
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { XIAOLU_AGENT_HOME: home, ...extra };
  // Windows 上子进程没有它会启动不了。
  const systemRoot = process.env['SystemRoot'];
  if (systemRoot !== undefined) env['SystemRoot'] = systemRoot;
  return env;
}

export interface CliProcessResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * 起一个真实的命令行进程跑完整个命令。异步等待：假模型跑在当前进程里，同步等待会把它卡住。
 */
export async function runCliProcess(
  args: readonly string[],
  options: { readonly cwd: string; readonly env: Record<string, string | undefined> },
): Promise<CliProcessResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_PATH, ...args], {
      cwd: options.cwd,
      env: options.env,
      timeout: PROCESS_TIMEOUT_MS,
    });
    return { status: 0, stdout, stderr };
  } catch (error) {
    return failureOf(error);
  }
}

/** execFile 在子进程以非 0 退出时抛出的东西：带退出码与两路输出。 */
interface ExecFileFailure {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function isExecFileFailure(error: unknown): error is ExecFileFailure {
  if (typeof error !== 'object' || error === null) return false;
  return (
    'code' in error &&
    typeof error.code === 'number' &&
    'stdout' in error &&
    typeof error.stdout === 'string' &&
    'stderr' in error &&
    typeof error.stderr === 'string'
  );
}

/** 不是"子进程以非 0 退出"（比如超时、起不来进程）就原样抛出。 */
function failureOf(error: unknown): CliProcessResult {
  if (!isExecFileFailure(error)) throw error;
  return { status: error.code, stdout: error.stdout, stderr: error.stderr };
}
