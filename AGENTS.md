# AGENTS.md

本文件写给在本仓库工作的编码代理与人。它自包含：读完即可开始改代码。

## 1. 定位与包结构

xiaolu-agent 是通用 agent harness SDK：TypeScript 写的"模型外圈"——工具循环、上下文管理、权限与沙箱、可复现会话、子 agent 与团队。核心库不含场景假设：宿主注入自己的工具与策略即可落地到不同场景；coding 是第一个内置场景（`tools` 包的文件 / shell 工具与自带的 CLI）。一个场景 = 一段装配代码（`createHarness({...})`）+ 一份数据配置；配置只填数据，不决定结构。

| 包                           | 职责                                                                         | 依赖方向                        |
| ---------------------------- | ---------------------------------------------------------------------------- | ------------------------------- |
| `@xiaolu-agent/core`         | 类型、seam、`createHarness`、`ModelGateway`、事件日志、loop、权限引擎        | 零运行时依赖                    |
| `@xiaolu-agent/models`       | OpenAI / Anthropic / Gemini 原生 + OpenAI 兼容线路（子路径导出）；内置注册表 | → core                          |
| `@xiaolu-agent/tools`        | 内置七工具、跨平台封装、macOS seatbelt 沙箱                                  | → core                          |
| `@xiaolu-agent/cli`          | Ink TUI + headless；命令 `xiaolu-agent`                                      | → tools → core；→ models → core |
| `@xiaolu-agent/mcp` / `otel` | 可选：MCP 工具源 / OTLP 导出                                                 | → core                          |
| `testing/fake-model`（私有） | 测试用 OpenAI 兼容假模型服务器                                               | 不发布                          |

依赖方向只能向下：`core` 不依赖任何兄弟包；接入方最小集合 = `core + models`。
产品 token 一个用到底：scope `@xiaolu-agent`、命令 `xiaolu-agent`、目录 `~/.xiaolu-agent/` 与 `.xiaolu-agent/`、环境变量 `XIAOLU_AGENT_HOME`；品类名词 harness 与 API 名（`createHarness` 等）不受命名影响。

## 2. 铁律（违反即返工）

1. **显式组合**：`createHarness({...})` 装配即代码；不做容器、不做 YAML patch 树、不承诺插件 API 兼容。
2. **模型可见即已记录**：每个进入模型请求的输入都来自会话事件；截断 / 回收 / 压缩全是落盘事件，原始事件永不改写。
3. **信任根在用户级**：项目级配置不得携带密钥字面量、不得改 `baseUrl` / `apiKeyEnv`、未经信任闸门不得生效权限规则或 MCP server；永不自动加载项目目录 `.env`。
4. **权限只收紧**：子 agent 定义只能减少权限；`ask` 不能被降为 `allow`；`system` 级永远 ask；项目级规则不能放松用户级的 `deny`。
5. **后台不打断**：只有前台链（lead + 同步子 agent）可弹审批；后台 agent 遇 ask 即 deny 并回报。
6. **三平台一等公民**：任何涉及路径、进程、终端、凭证的改动必须同时考虑 Windows / macOS / Linux。
7. **核心零依赖、零场景假设**：`core` 只依赖 Node 内置，且不含任何"这个 agent 是干嘛的"的假设——路径、进程、cwd、AGENTS.md 等一律属于 `tools`、CLI 或宿主；配置文件的 JSONC 解析与 JSON Schema 校验在 `cli` 层完成；MCP / OTel 等重依赖只在可选包。
8. **合规**：不搬运任何职务作品的代码、提示词、文档；参考项目只借思路，代码全部自写。
9. **开源协议 MIT**。

## 3. 代码约定

- TypeScript 开到最严（`tsconfig.base.json`）：`nodenext` 下相对导入必须带 `.js` 扩展名；类型只用 `import type`；不用 enum / namespace / 参数属性，联合一律用字符串字面量与 `as const` 对象。
- `exactOptionalPropertyTypes`：可选字段只在有值时赋值（构造时用条件展开或 `declare` 字段），"字段缺失"与"显式 undefined"是两回事。
- 类型字段一律 `readonly`；改写返回新对象，不原地修改。
- 边界处（`JSON.parse`、厂商载荷、用户配置）的类型是 `unknown`，必须用类型守卫显式收窄，不用 `as any`，也不对 `unknown` 做断言。
- 规范化错误按 `kind` 字符串判别（`isHarnessError` / `isAvailabilityError`），不按 `instanceof` 分流。
- 命名自解释：名字说明它是什么、做什么，不靠注释补足含义。
- 注释中立：只说明代码此刻是什么、约束是什么；不写计划或路线图。
- import 顺序由 `pnpm lint --fix` 自动整理，不手工排序。

## 4. 模型接入与命令行

- **适配器不认厂商**：代码只读模型的能力位与 `compat`，不按厂商 id 分支；厂商差异写进内置注册表（模型能力位 + 厂商级 `compat`）。`compat.reasoningRequest` 是封闭枚举（`none` / `openai-effort` / `thinking-type` / `qwen-enable-thinking`），加一个值就要同时加它的策略实现与 fixture。
- **fixture 是厂商事实的依据**：`packages/models/test/fixtures/<provider>--<model>--<场景>/` 三件套（`request.json` / `stream.sse` / `expected.json`），`expected.json` 的 `recorded.reviewed` 必须为 `true`（有人对照过原始流）才会被回放测试接受；录制器只在 `XIAOLU_AGENT_RECORD=1` 时运行，录出来的是 `false`。fixture 与测试里只放占位凭证，不放任何真实 key 与请求头。
- **命令实现不碰 `process`**：输出、环境变量、凭证存储、时钟、Ctrl-C、标准输入、等待都经 `CliDependencies` 注入，`packages/cli/src/cli.ts` 是唯一的进程边界；退出码经 `CommandContext.exit(code)` 设置。除 `config check`（自己打印报告）外，遇到配置问题统一"逐条报到标准错误 + 退出 2"。
- **cli 的运行时依赖是白名单**：commander、@clack/prompts、jsonc-parser、ajv（以及后续的 Ink）；新增之前先在本节登记。`core` 零运行时依赖，`models`、`tools` 只依赖 `core`。

## 5. 验证

- `pnpm check` 是唯一闸门：`build → typecheck → lint → format:check → test`。声称完成之前必须跑绿。
- 只验单个包：`pnpm exec vitest run --project <包名>`（各包没有 `test` 脚本，`pnpm --filter <包> test` 会静默空跑并返回 0）。
- 单独跑 `pnpm test` 之前先 `pnpm build`：类型与测试都跑在真实产物（`dist/`）上。
- 环境：Node >= 24（`.nvmrc`），pnpm 版本由根 `package.json` 的 `packageManager` 锁定。

## 6. 三平台注意

- 脚本里不用 `rm -rf`、`cp`、`ENV=x cmd` 这类 POSIX 专属写法；清理交给工具（如 tsup 的 `clean`）。
- 路径分隔、行尾、进程树击杀、凭证存储的改动都要同时顾及 Windows、macOS、Linux；输出路径统一正斜杠。
- 子进程测试用 `process.execPath` 启动，不依赖 shebang 与可执行位。

## 7. 文档

- 本地 `docs/ARCHITECTURE.md` 是项目的宪法（不入库）；与本文冲突时以它为准，并把修正回写本文。

## 8. 提交约定

`type(scope): 摘要`——type 与 scope 用英文（`chore` `feat` `fix` `ci` `docs` `test` `refactor`），摘要可中文；例：`feat(core): 配置合并与分层规则`。每个任务一个 commit，commit 前 `pnpm check` 绿。
