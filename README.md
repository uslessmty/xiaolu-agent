# xiaolu-agent

通用 agent harness SDK：TypeScript 写的"模型外圈"——工具循环、上下文管理、权限与沙箱、可复现会话、子 agent 与团队。核心库不含场景假设，宿主注入自己的工具与策略即可落地到不同场景；coding 是第一个内置场景（自带的文件 / shell 工具与 CLI）。

> 状态：早期开发中，尚未发布到 npm，包均为 private。

## 包结构

| 包                                         | 职责                                                                         | 依赖方向                        |
| ------------------------------------------ | ---------------------------------------------------------------------------- | ------------------------------- |
| `@xiaolu-agent/core`                       | 类型、seam、`createHarness`、`ModelGateway`、事件日志、loop、权限引擎        | 零运行时依赖                    |
| `@xiaolu-agent/models`                     | OpenAI / Anthropic / Gemini 原生 + OpenAI 兼容线路（子路径导出）；内置注册表 | → core                          |
| `@xiaolu-agent/tools`                      | 内置七工具、跨平台封装、macOS seatbelt 沙箱                                  | → core                          |
| `@xiaolu-agent/cli`                        | Ink TUI + headless；命令 `xiaolu-agent`                                      | → tools → core；→ models → core |
| `@xiaolu-agent/mcp` / `@xiaolu-agent/otel` | 可选：MCP 工具源 / OTLP 导出                                                 | → core                          |
| `testing/fake-model`（私有）               | 测试用 OpenAI 兼容假模型服务器                                               | 不发布                          |

## 开发

前置：Node >= 24、pnpm（版本由根 `package.json` 的 `packageManager` 锁定）。

```bash
pnpm install --frozen-lockfile
pnpm check # build → typecheck → lint → format:check → test，唯一闸门
node packages/cli/dist/cli.js --version
```

架构约束摘要见 [AGENTS.md](AGENTS.md)。License: MIT。
