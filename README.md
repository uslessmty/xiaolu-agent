# xiaolu-agent

通用 agent harness SDK：TypeScript 写的"模型外圈"——工具循环、上下文管理、权限与沙箱、可复现会话、子 agent 与团队。核心库不含场景假设，宿主注入自己的工具与策略即可落地到不同场景；coding 是第一个内置场景（自带的文件 / shell 工具与 CLI）。

> 状态：早期开发中，尚未发布到 npm，包均为 private。现在能用的是命令行里的模型接入：配置厂商与模型、保存 key、向模型发一次请求（文本、图片、视频、音频、PDF）；工具循环、会话与终端界面还在开发中。

## 包结构

| 包                                         | 职责                                                                         | 依赖方向                        |
| ------------------------------------------ | ---------------------------------------------------------------------------- | ------------------------------- |
| `@xiaolu-agent/core`                       | 类型、seam、`createHarness`、`ModelGateway`、事件日志、loop、权限引擎        | 零运行时依赖                    |
| `@xiaolu-agent/models`                     | OpenAI / Anthropic / Gemini 原生 + OpenAI 兼容线路（子路径导出）；内置注册表 | → core                          |
| `@xiaolu-agent/tools`                      | 内置七工具、跨平台封装、macOS seatbelt 沙箱                                  | → core                          |
| `@xiaolu-agent/cli`                        | Ink TUI + headless；命令 `xiaolu-agent`                                      | → tools → core；→ models → core |
| `@xiaolu-agent/mcp` / `@xiaolu-agent/otel` | 可选：MCP 工具源 / OTLP 导出                                                 | → core                          |
| `testing/fake-model`（私有）               | 测试用 OpenAI 兼容假模型服务器                                               | 不发布                          |

## 使用

项目还没有发布到 npm，先从源码构建。下文把构建出来的命令行记作 `xiaolu-agent`（Windows 上把 `xiaolu-agent` 换成 `node packages\cli\dist\cli.js`）：

```bash
# 前置：Node >= 24、pnpm
pnpm install --frozen-lockfile
pnpm build
alias xiaolu-agent="node $PWD/packages/cli/dist/cli.js"
xiaolu-agent --help
```

命令行自带一份厂商与模型清单，不需要任何配置就能查（`xiaolu-agent models list`）。其中只有智谱 Coding Plan 在真实端点上验证过；OpenAI、DeepSeek、阿里云百炼、Kimi、Ollama 是按各家官方文档接入的，还没有在真实端点上跑过。

### 保存 key

`auth login` 会列出全部厂商让你选，再让你粘贴 key（输入不回显），最后问要不要顺手设一个默认模型：

```bash
xiaolu-agent auth login
```

```text
要给哪个厂商存 key？
  zhipuai-coding-plan  智谱 Coding Plan（国内）  ZHIPU_API_KEY   未配置
  openai               OpenAI                   OPENAI_API_KEY  未配置
  …
粘贴 zhipuai-coding-plan 的 key
已把 ZHIPU_API_KEY 存进钥匙串。
要把 zhipuai-coding-plan 下的一个模型设为默认模型吗？
用哪个模型做默认模型？
已把默认模型设为 zhipuai-coding-plan/glm-5.4（别名 main，任务 loop）。
```

（上面是示意，实际是可以用方向键选择的界面。）脚本或非终端环境里不走交互，把 key 从标准输入喂进去：

```bash
printf '%s' "$ZHIPU_API_KEY" | xiaolu-agent auth login zhipuai-coding-plan --api-key-stdin
```

key 存在两处之一：

- macOS 上优先存进系统钥匙串（服务名 `xiaolu-agent`，账户名是环境变量名）。
- 存不进钥匙串时（其他系统、钥匙串不可用，或 key 里含有中文等非 ASCII 字符）退回 `~/.xiaolu-agent/.env`，权限固定为 `0600`。这个文件如果对同机的其他用户可读，会被拒绝加载，并提示修复命令。

发请求时按"进程环境里已有的值 → 钥匙串 → `.env`"的顺序找 key，环境变量里已有的不会被覆盖。

```bash
xiaolu-agent auth list                         # 每个厂商的 key 从哪里来；只显示来源，不显示值
xiaolu-agent auth logout zhipuai-coding-plan   # 删掉存过的 key（钥匙串与 .env 都清；环境变量里的不动）
```

`auth list` 的输出长这样（有删减）：

```text
厂商                 名称                      环境变量          key 来源
-------------------  ------------------------  ----------------  --------
zhipuai-coding-plan  智谱 Coding Plan（国内）  ZHIPU_API_KEY     环境变量
openai               OpenAI                    OPENAI_API_KEY    未配置
ollama               Ollama（本地）            -                 无需 key
my-relay             我的中转                  MY_RELAY_API_KEY  钥匙串
```

### 配置

用户级配置在 `~/.xiaolu-agent/config.json`，JSONC 格式，可以写注释和尾逗号。`auth login` 设默认模型时会替你写好这份文件；也可以自己编辑，要改什么就写什么：

```jsonc
{
  // 默认模型：run 不带 --model 时用它；主模型用不了时依次换 fallbacks 里的
  "models": {
    "main": { "use": "zhipuai-coding-plan/glm-5.4", "fallbacks": ["deepseek/deepseek-flash"] },
  },
  // 任务 → 模型引用；run 的 --task 缺省是 loop
  "tasks": { "loop": "main" },
}
```

模型引用写成 `厂商/模型`。只写模型 id 时，它必须在清单里唯一属于一家厂商；同名模型有好几家时（比如 `glm-5.4`）要写全。

项目也可以有一份 `.xiaolu-agent/config.json`，从当前目录向上取最近的一份。它可以提交进 git，但只能写别名、任务，或给已有的厂商补充模型声明；不能放密钥，也不能改请求发到哪里、用哪个 key（`baseUrl`、`apiKeyEnv`）。

用户级目录可以用环境变量 `XIAOLU_AGENT_HOME` 挪到别处，配置与 `.env` 都在 `$XIAOLU_AGENT_HOME/.xiaolu-agent/` 下。

### 自定义厂商

```bash
# 接 OpenAI 兼容接口的中转
xiaolu-agent provider add my-relay --base-url https://relay.example.com/v1 --api-key-env MY_RELAY_API_KEY
xiaolu-agent auth login my-relay

# 本地的 Ollama 不需要 key
xiaolu-agent provider add local-ollama --base-url http://127.0.0.1:11434/v1 --auth none
```

`--api-key-env` 是 key 所在的环境变量名，`auth login` 存 key 时用的也是它。`provider add` 只写入厂商本身；`provider list` 查看全部厂商，`provider remove <厂商id>` 删除。

新厂商如果不在配置里声明模型，任何模型 id 都能直接用（`run "你好" --model local-ollama/llama3`），但一律按最保守的能力对待：不看图、不读文件、不控制思考。要打开这些能力，在配置里声明模型：

```jsonc
{
  "providers": {
    "my-relay": {
      "kind": "openai-compatible",
      "baseUrl": "https://relay.example.com/v1",
      "apiKeyEnv": "MY_RELAY_API_KEY",
      "models": [
        {
          "id": "some-model",
          "supportsTools": true,
          "supportsParallelToolCalls": true,
          "reasoning": "effort", // none | onoff | effort | budget
          "structuredOutput": "none", // none | json_object | json_schema
          "supportsImageInput": true,
          "supportsVideoInput": false,
          "supportsAudioInput": false,
          "supportsFileInput": true,
          "promptCaching": "none", // none | automatic | explicit
          "contextWindow": 128000,
          "maxOutputTokens": 8192,
          "systemPrompt": "system", // system | developer | field
          "toolResult": "role", // role | user-blocks
          "cost": { "input": 1, "output": 2 }, // 可选：每 100 万 token 的美元单价
        },
      ],
    },
  },
}
```

厂商条目里还可以写 `name`（展示名）与 `compat`。思考控制在请求里的写法因厂商而异（`reasoning_effort`、`thinking.type`、`enable_thinking`），自定义厂商用 `compat.reasoningRequest` 指定（`openai-effort` / `thinking-type` / `qwen-enable-thinking`），不写就不发任何思考控制参数。

内置厂商也能这样补充或覆盖：给已有的厂商写 `providers.<厂商id>` 时同样要带 `kind`，`models` 会整体替换内置的清单。

### 运行

```bash
xiaolu-agent run "你好"                                       # 用任务 loop 绑定的模型
xiaolu-agent run "你好" --model zhipuai-coding-plan/glm-5.3
xiaolu-agent run "这份文档讲了什么" --file report.pdf
xiaolu-agent run "图里有什么" --image photo.png --system "用中文回答"
xiaolu-agent run "写一首诗" --effort low --max-tokens 500
```

回答一出来就写到标准输出；用量、耗时与费用的摘要写到标准错误，所以重定向标准输出拿到的只有回答。摘要依次是模型、厂商、耗时、输入与输出的 token 数（括号里是思考的 token 数）、费用：

```text
$ xiaolu-agent run "用一句话介绍你自己"
我是由Z.ai训练的GLM大语言模型，致力于通过自然语言对话方式为用户提供信息和帮助，解答各类问题并持续学习进步。
glm-5.4 via zhipuai-coding-plan · 3.2s · in 16 / out 136（reasoning 103）· $0
```

思考控制有两个互斥的选项，用错了会在发请求前报错并提示该用哪一个；都不带时不发任何思考控制参数，用厂商的默认档位：

- `--effort <级别>`：模型按"力度"控制思考时用，即 `models list` 里"推理"一列为 `effort` 的模型（如 `glm-5.4`）。级别有 `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`，各模型支持的档位不同。
- `--thinking on|off`：模型只有开关时用，即"推理"一列为 `onoff` 的模型（如 `glm-4.7`）。

媒体输入 `--image`、`--video`、`--audio`、`--file` 都可以写多次。本地路径会读成内联字节（单个文件上限 100 MB），`http(s)` 地址原样交给厂商去拉；`--audio`（wav / mp3）与 `--file`（PDF）只收本地文件。主模型不支持某种输入时，请求发出前就会拒绝。

限流、过载、网络错误、超时会自动重试，同一个模型最多 3 次；还不行就换 `fallbacks` 里的下一个模型。每一步都在标准错误写一行。已经输出了一部分回答之后才出错，就直接报错，不会重试。

- `--json`：结果作为一条 JSON 写到标准输出（回答、思考、用量、费用、实际回答的模型、结束原因、耗时、重试与回退的记录），过程信息不再写到标准错误。
- Ctrl-C：立即停止，已经写出的回答保留。
- `--debug`：出错时连堆栈一起打印。

| 退出码 | 含义                                                   |
| ------ | ------------------------------------------------------ |
| 0      | 成功                                                   |
| 1      | 命令用法有问题：参数不对、缺必填项，或非终端下需要交互 |
| 2      | 请求没有发出去：配置有问题、缺凭证、参数与模型不匹配   |
| 3      | 请求发出去了但失败：认证、限流、网络、厂商错误等       |
| 130    | 被 Ctrl-C 取消                                         |

### 查看与检查

```bash
xiaolu-agent models list                    # 全部模型
xiaolu-agent models list --provider openai  # 只看一个厂商
xiaolu-agent provider list                  # 全部厂商
xiaolu-agent config check                   # 逐层列配置、列问题、别名与任务、每个厂商的凭证情况
```

`auth list`、`provider list`、`models list` 加 `--json` 得到机器可读的输出。`models list` 的表格长这样（有删减）：

```text
厂商                 模型    上下文     最大输出  推理    输入 T I V A F  价格 美元/1M  来源
-------------------  ------  ---------  --------  ------  --------------  ------------  ----
zhipuai-coding-plan  glm-5.4  1,000,000  131,072   effort  T I V · F       0·0           内置
```

"输入"一列里 T 是文本、I 图片、V 视频、A 音频、F 文件，`·` 表示不支持；"价格"是每 100 万 token 的输入与输出单价（美元），显示 `unknown` 表示没有单价数据。

`config check` 逐层列出读到的配置文件，发现问题时逐条报出并返回 2；缺凭证这类不挡路的问题只给警告：

```text
$ xiaolu-agent config check
配置层：
  - 内置注册表（内置）
  - /home/me/.xiaolu-agent/config.json（用户）

配置问题：无

别名：
  - main → zhipuai-coding-plan/glm-5.4（回退：deepseek/deepseek-flash）
任务：
  - loop → main

凭证：
  别名 main
    主模型  zhipuai-coding-plan/glm-5.4  环境变量
    回退 1  deepseek/deepseek-flash  环境变量

警告：无
```

### 代理

代理用 Node 自带的开关，CLI 不会自动打开：

```bash
NODE_USE_ENV_PROXY=1 HTTP_PROXY=http://127.0.0.1:7890 HTTPS_PROXY=http://127.0.0.1:7890 \
NO_PROXY=127.0.0.1,localhost xiaolu-agent run "你好"
```

`NODE_USE_ENV_PROXY` 只在进程启动时读取；`http://` 的请求看 `HTTP_PROXY`，`https://` 的请求看 `HTTPS_PROXY`。访问本机服务（Ollama 等）要把地址加进 `NO_PROXY`。设了代理变量却没开开关时，`config check` 会提醒。

## 开发

前置：Node >= 24、pnpm（版本由根 `package.json` 的 `packageManager` 锁定）。

```bash
pnpm install --frozen-lockfile
pnpm check # build → typecheck → lint → format:check → test，唯一闸门
node packages/cli/dist/cli.js --version
```

架构约束摘要见 [AGENTS.md](AGENTS.md)。License: MIT。
