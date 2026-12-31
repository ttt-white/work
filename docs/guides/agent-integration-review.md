# 智能体接入与安装说明

更新日期：2026-12-29。已按批次完成代码接入，当前共 19 个智能体入口。参考本地 Orca 的启动注册表、ACP 方言和品牌资源；不修改或启动 Orca。

## 接入范围

- 保留 Pi、Claude、Codex、Antigravity。新增下表中的 CLI 与可用的 ACP 聊天入口。
- 排除 Claude Desktop、WorkBuddy 及各产品的桌面窗口控制。CodeBuddy 作为独立 CLI 接入。
- 复用各 CLI 已有的登录与原生配置，按实际格式读取 Skills、MCP；没有实现 CC Switch 数据库、供应商或密钥的一键导入。
- DeepSeek 对应 DeepSeek Harness（dsh），不是为其他智能体新增一个 DeepSeek 模型供应商。

## 分批能力表

| 批次 | 智能体             | CLI 启动            | Work 聊天           | 聊天最低版本 |
| ---- | ------------------ | ------------------- | ------------------- | ------------ |
| 已有 | Pi                 | `pi`                | 原有适配            | —            |
| 已有 | Claude             | `claude`            | 原有适配            | —            |
| 已有 | Codex              | `codex`             | 原有适配            | —            |
| 已有 | Antigravity        | `agy`               | 原有适配            | —            |
| P1   | DeepSeek Harness   | `dsh --profile web` | ACP，会话内发现模型 | 0.2.0        |
| P1   | Hermes             | `hermes --tui`      | ACP，会话内发现模型 | 0.23.0       |
| P1   | Gemini CLI         | `gemini`            | ACP，会话内发现模型 | 0.68.0       |
| P1   | OpenCode           | `opencode`          | ACP，会话内发现模型 | —            |
| P2   | Kimi Code          | `kimi`              | ACP，会话内发现模型 | 2.5.0        |
| P2   | GitHub Copilot CLI | `copilot`           | ACP，会话内发现模型 | 1.0.88       |
| P2   | Oh My Pi           | `omp`               | ACP，会话内发现模型 | 17.0.5       |
| P2   | Grok Build         | `grok`              | ACP，会话内发现模型 | —            |
| P2   | CodeBuddy CLI      | `codebuddy`         | ACP，会话内发现模型 | 2.121.0      |
| P3   | Qoder CLI          | `qodercli`          | 仅 CLI              | —            |
| P2   | Qoder CLI 国内版   | `qoderclicn`        | ACP，会话内发现模型 | —            |
| P3   | MiniMax Code       | `mcode`             | 仅 CLI              | —            |
| P3   | ZCode              | `zcode`             | 仅 CLI              | —            |
| P3   | Step Code          | `step`              | 仅 CLI              | —            |
| P3   | OpenClaw           | `openclaw tui`      | 仅 CLI              | —            |

## 安装与更新

DeepSeek Harness 的 npm 包 `0.4.0-rc.2` 只注册 `dsh`，不再提供 `dsh-tui` / `dst`。安装检测使用 `dsh --version`，Work 聊天使用 `dsh --profile acp`；独立入口启动 Web 界面，Web 不接受旧 TUI 的 `.` 和 `--resume` 参数。Work 内的聊天恢复继续使用 ACP `session/resume`。

DSH 的模型刷新使用真实 ACP profile 的供应商与凭据配置，临时会话及缓存写入隔离目录，结束后删除。CC Switch 同步至 ACP 的模型可在首次聊天前显示；刷新成功后也会替换空闲对话中旧的模型列表。Web 默认模型和 ACP 默认模型可能不同，Work 使用对话中明确选择的模型。

安装注册表位于 [agent_installations.json](../../internal/backend/assets/data/agent_installations.json)，前后端共用。下表为本次收录的官方渠道；不补写未经官方支持的 brew、npm 或 Windows 脚本。

| 智能体 / 官方文档 | macOS | Windows | Linux |
| --- | --- | --- | --- |
| [Pi](https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent) | Homebrew、npm | npm | npm |
| [Claude](https://code.claude.com/docs/en/setup) | Homebrew、curl、npm | curl · PowerShell、npm | curl、npm |
| [Codex](https://developers.openai.com/codex/cli) | Homebrew、curl、npm | curl · PowerShell、npm | curl、npm |
| [Antigravity](https://antigravity.google/cli) | curl | curl · PowerShell | curl |
| [DeepSeek Harness](https://deepseek-harness.github.io/deepseek-harness/) | npm | npm | npm |
| [Hermes](https://hermesagent.com/docs/getting-started/installation) | curl | curl · PowerShell | curl |
| [Gemini CLI](https://geminicli.com/docs/get-started/installation/) | Homebrew、npm | npm | npm |
| [OpenCode](https://opencode.ai/docs/) | Homebrew、curl、npm | npm | curl、npm |
| [Kimi Code](https://www.kimi.com/code/docs/en/kimi-code-cli/guides/getting-started) | Homebrew、curl、npm | npm | curl、npm |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/install-copilot-cli) | Homebrew、curl、npm | npm | curl、npm |
| [Oh My Pi](https://github.com/can1357/oh-my-pi#installation) | Homebrew、curl、Bun | curl · PowerShell、Bun | curl、Bun |
| [Grok Build](https://x.ai/cli) | Homebrew、curl | curl · PowerShell、WinGet | curl |
| [CodeBuddy CLI](https://www.codebuddy.ai/docs/cli/installation) | Homebrew、curl、npm | curl · PowerShell、npm | curl、npm |
| [Qoder CLI](https://docs.qoder.com/cli/quick-start) | curl、npm | curl · PowerShell、npm | curl、npm |
| [Qoder CLI 国内版](https://docs.qoder.com/cli/quick-start) | curl | curl · PowerShell | curl |
| [MiniMax Code](https://code.minimax.io/docs/cli/quick-start) | curl、npm | curl · PowerShell、npm | curl、npm |
| [ZCode](https://github.com/zai-org/zcode#zcode-cli-distribution) | 见官方 CLI 文档 | 见官方 CLI 文档 | 见官方 CLI 文档 |
| [Step Code](https://github.com/stepfun-ai/Step-Code#installation) | curl | curl · PowerShell | curl |
| [OpenClaw](https://docs.openclaw.ai/install) | curl、npm | curl · PowerShell、npm | curl、npm |

- macOS 有 Homebrew 渠道时优先展示；可切换其他安装方式。Windows 脚本使用 curl.exe 下载 PowerShell 脚本，并明确标注执行环境；支持 npm 的产品同时提供 npm 选项。
- 安装方式选择保存在当前主机的本地偏好中。点击安装会在应用内终端直接执行所选渠道的命令，显示准备、执行、检测阶段及实时安装日志，可输入安装器要求的确认或密码。收起后继续安装，可以重新打开日志；支持停止和失败重试。安装期间其他智能体安装按钮禁用，后端跨窗口串行执行安装与更新。安装进程成功退出且检测到可运行的 CLI 后才显示安装成功。任一渠道被检测到即可归为已安装，无需安装其他渠道。
- 安装在用户目录执行，不需要打开工作区。直接安装仅用于本地主机与本机系统，远程窗口和其他系统的预览提供复制命令与文档；复制和切换渠道不会执行安装或伪造安装状态。没有官方安装命令的产品保留文档入口。
- 更新以当前解析到的可执行文件为准：Homebrew keg 使用 brew，npm/Bun/pnpm/Yarn/Volta 包沿用各自管理器，原生脚本安装使用原生更新器或原脚本。查看其他方式不会切换已安装版本的更新渠道。
- 无法确认包管理器的自定义安装不猜测 npm 软件包。未接版本源的原生渠道提供手动更新命令，不错误显示“已是最新”。
- Homebrew 公式检查本机 brew 的版本、锁定与停用状态；npm 查询相同软件包和渠道。需要终端交互的更新提供复制命令。
- Hermes 更新可能重启它的网关，所以保留终端手动更新。Hermes 已停用的 brew 安装方式不作为新安装选项。
- ZCode 本次只提供官方 CLI distribution 构建文档，不安装 Desktop。上游源码有独立 zcode TUI；本次未收录独立的一键 CLI 安装脚本。

## 会话、权限与配置

- 新增 ACP 智能体在真实聊天会话内发现模型、推理选项和斜杠命令，空模型使用 CLI 会话默认值；DSH 另外支持在隔离的临时会话中刷新模型列表。
- 所有聊天智能体共用模型缓存刷新规则：成功读到新目录后，替换空闲对话中的旧菜单，并按完整模型 ID 校验选择，避免同名模型误用其他供应商。探测失败或原生会话尚未返回模型时，不用空结果覆盖有效菜单。真实会话报告模型变化时，已移除的选择跟随实际当前模型更新；运行中的任务及用户为下一轮选择的有效模型保留。
- 恢复引用绑定智能体、工作区和配置 profile。支持原生恢复时继续原生会话，避免重复发送旧上下文；不支持恢复的 ACP 仍使用可见历史。最近活动聊天分组的原生会话引用随本地会话缓存恢复。
- 切换智能体、压缩或回退上下文时清除不再适用的原生引用。Hermes 固定启动时的 profile；OMP 尊重 profile 规则与原生 MCP 禁用设置。
- ACP 的权限模式按各产品提供的模式映射；只读任务要求原生 plan/read-only 模式或明确拒绝，DSH 使用进程级权限插件。
- 新增 CLI 终端使用各智能体自己的权限设置和自定义启动参数；自动拼接权限标志目前只覆盖原有 Claude、Codex、Antigravity，不能将聊天权限设置视为全部终端的权限设置。
- OMP 原生 MCP 透传有版本保护，低于 18.12.6 时不启用，以避免旧版本任一 MCP 启动失败导致整个会话失败。DSH 插件式 MCP 配置没有伪装成普通 JSON server 列表。
- Hermes 的基础工具输出与会话恢复已适配；复杂表单 / 多选 elicitation 尚未实现，不声称与 Orca 全功能一致。

## 打开方式与品牌

工作区首次打开、切换、新建和分栏遵循全局或单个智能体的聊天 / CLI 偏好。CLI 已安装但未登录或未发现聊天模型时仍可打开。已存在的聊天记录和草稿保留。

19 个智能体均有本地品牌资源；Qoder 国内与国际版共用其品牌。浅色、深色下检查图片解码与 SVG 渲染，不依赖外部 favicon。资源来源与许可见 [icons/README.md](../../src/chat/icons/README.md)。

## 验证范围

自动验证包括安装渠道识别与更新命令、ACP stdio 假服务的模型 / 恢复 / 权限行为、偏好与工作区默认打开方式、安装面板交互、品牌图标解码，以及 TypeScript、前端生产构建和 Windows / Linux 后端交叉编译。

本次验证结果：

- TypeScript 类型检查、前端生产构建、任务相关 oxlint 检查通过。
- 22 项浏览器回归、7 项偏好 / 安装注册表单元测试通过。直接安装使用假安装器与 PTY 验证进度、并发互斥、交互输入、日志保留、失败重试、停止和自动检测，不执行真实产品安装。
- Go 后端与 tests/go 全部测试通过；Windows / Linux amd64 后端交叉编译通过。
- 全量 CGO_ENABLED=0 go test ./... 中，packages/plugin-sdk 的 TestPluginSDKStandaloneBuild 未通过，报错“面板源码有改动，请先运行 pnpm install，再运行 pnpm build”。本次未修改这项插件 SDK 构建工作。

上述批量接入检查不等于所有智能体的真实账号兼容性验收。DSH 专项补充验证使用本机 `0.4.0-rc.2`，已通过版本检测、首次聊天前的模型发现、ACP 初始化及恢复、本地模拟服务的消息流，以及刷新旧会话模型菜单后发送正确供应商模型 ID 的浏览器回归。使用现有 CC Switch 配置选择 `MiniMax-M3.1-Flash`，在空临时工作区实际请求并收到固定校验回复；凭据未复制或修改，校验会话及缓存结束后清理。真实服务检查必须显式启用 `WORK_TEST_DSH_PROVIDER=1` 并指定 `WORK_TEST_DSH_MODEL`。各 CLI 上游发生协议变化时仍需使用相应真实版本验证。

模型刷新通用回归覆盖全部 14 个聊天智能体：28 项单元测试与 14 项浏览器参数化用例验证旧缓存替换、失败及延迟发现的保留规则、完整供应商 ID、失效模型与推理强度更新；另有原生会话重试及运行中切换下一轮模型的浏览器用例。通用回归使用模拟协议，不代表逐个真实账号验证。
