# Chat 与插件逻辑一致性审查及修复计划

日期：2026-12-29。范围为宿主 chat 与 `/Users/tu/Desktop/插件` 的当前未提交变更，重点覆盖公共聊天、消息插件、知识库和应用级 Worker。本文件记录已实施修复及验证，不把原有工作区改动视为本轮新增。宿主公共逻辑和 SDK 修复已完成；消息插件原入口的适配曾通过验证，但随后被并行 UI 重构替换，新入口仍需合并公共引用契约，详见收尾记录。

## 审查结论与修复状态

原生、声明式及 React 受控聊天已共用 `ChatPane / Composer / Transcript`。本次进一步统一外部聊天动作、引用及配置生命周期；消息业务、调度、迁移、幂等和任务重试仍由消息插件负责。

| 优先级 | 发现 | 已实施修复 | 主要文件 |
| --- | --- | --- | --- |
| P2 | 原生回复只保存目标，发送丢失引用；消息插件另有独立入口 | 公共引用及发送上下文已完成；消息原入口的 seq 映射与清理已验证，新入口待合并（见收尾记录） | `packages/plugin-sdk/src/sdk.ts`、`src/chat/plugins/chat/external-chat.ts`、插件 `消息/ui/messages.react.tsx` |
| P2 | 范围、模型、刷新直接接受响应，旧响应覆盖选择或清空历史 | 配置队列串行、合并待发控件、保留待写模型；仅当前页面最新代次提交，未就绪禁发，隐藏恢复重读 | `src/chat/plugins/chat/chat-configuration.ts`、`declarative-chat.tsx` |
| P2 | 应用 Worker 的 provider 和目录接口受启动窗口限制 | provider 使用 panelCall 实时连接，保留固定 provider、实例及取消校验；应用目录使用当前 Worker 身份及统一授权 | `internal/backend/plugin_host.go`、`plugin_project_links.go` |
| P2 | 用户消息未使用业务附加内容插槽 | 用户及助手消息各渲染一次公共附加内容 | `src/chat/features/transcript/components/transcript-content.tsx` |
| P2 | 无回调仍显示重新回答，点击无业务作用 | 重试、停止、引用按显式能力显示，再按状态和 canRetry 判断可用性 | `controlled-chat.tsx`、`chat-extension.tsx`、`composer-actions.tsx` |

## 第一阶段：公共动作契约（宿主已完成，消息新入口待合并）

- 声明式及受控聊天共用 `useExternalChat`，集中维护状态基线、查找、引用、发送与动作映射，避免借用原生会话的修改动作。
- `WorkChatProps` 增加可选 `onRetry / canRetry`、受控 `reply: { target, onChange }`。缺少回调时不显示入口；停止按钮和 Escape 使用相同能力判断。
- `WorkChatReplyTarget` 为 `{ messageId, author, excerpt, agentLabel? }`，`onSend(value, context?)` 通过 `context.replyTo` 提供引用。受控聊天保留输入正文，插件负责业务身份映射。
- 消息插件原入口已删除自有引用按钮和预览，并验证成功清理、失败保留及旧会话完成隔离；此入口后被并行重构替换，新入口待合并。任务重试仍使用业务规则。
- 声明式 provider 保留文本协议，通过 `chatReplyText` 把最多 1600 字符的引用转成 Markdown 引文。配置修订变化或清空对话时同时清理引用。
- 用户和助手均调用附加内容插槽，每条消息只调用一次。

## 第二阶段：异步与应用服务上下文（已完成）

- 配置请求串行，未发送的控件意图合并为最新值；刷新不丢弃待写模型。代次和页面队列共同校验，旧状态、旧错误及旧修订不能提交。
- 范围、模型选择、本地模型和关闭设置刷新共用协调入口。新配置意图也使尚在加载的旧模型选择失效。
- 配置未稳定或失败时禁止按钮和键盘发送。隐藏使旧操作失效，取消读取，已接受写入先完成；恢复重新读取。卸载、切项目或替换实例释放旧队列。
- provider 使用 `panelCall` 注入已验证窗口连接，保留固定 provider、页面实例及取消上下文。普通 Worker 仍校验原窗口作用域。
- 应用 Worker 前台和后台目录读取不依赖启动窗口，仍检查 Worker 身份、版本和统一授权；独立后台自动化动作仍仅开放 `project.roots`。
- 项目移除、撤权、替换插件的失效逻辑，以及排空期间读取、答复、审批和停止已有任务的能力均保留。

## 第三阶段：契约、版本与文档（已完成）

- 宿主 `packages/plugin-sdk/src/sdk.ts` 是公共声明来源，同步插件仓库 `work-plugin/src/sdk.ts` 与 `消息/src/sdk.ts`。
- 新增 `pnpm plugin:check-contracts`，支持 `--plugin-repo`、`WORK_PLUGIN_REPO` 和 `--write`；后者从宿主同步声明。
- 插件接口提升为 **1.13.0**；消息清单和运行时校验要求 `>=1.13.0`。两仓库公共 SDK 包作兼容次版本升级到 **1.12.0**，接口和包版本独立编号。
- 示例插件只使用原能力，最低接口保留 `>=1.5.0`。知识库没有应用级服务，也未使用新增受控 Chat 属性，最低接口保留 `>=1.12.0`。
- 更新宿主插件文档、两份 SDK README，以及消息 README、RELEASE_NOTES 和 VALIDATION；UI 与 Worker 资源由源码构建生成。

## 回归设计

配置队列单测覆盖串行和合并、模型与范围交错刷新、旧错误、隐藏/卸载迟到回复、隐藏中写入完成后再读，以及文本引用格式。浏览器覆盖动作能力及回调次数、两种消息附加内容、真实消息引用成功/失败/取消/切会话、范围快速切换、关闭设置刷新及迟到模型列表。

增量夹具先使用有效递增 `sequence` 验证正常更新，再分别测试错误实例、错误请求、重复序号，以及停止后的正确身份迟到事件，避免负例被缺失序号提前拦截。

真实临时 Node Worker 测试覆盖两窗口、实时窗口与实例上下文、关闭页面取消、关闭启动窗口、切项目、崩溃重启、目录撤权和项目移除。消息服务测试使用隔离数据库和模拟宿主，不访问用户实际安装。

Shadow DOM 编辑器回归使用点击和键盘输入；WebKit 的 Playwright fill 未触发此编辑器更新，不能以此判定业务输入失败。

## 验证记录

下表为本次实际执行的检查，最终新增检查结果见收尾记录。

| 命令或范围 | 结果 |
| --- | --- |
| 宿主 `pnpm typecheck`、`pnpm plugin:typecheck` | 通过 |
| `pnpm plugin:check-contracts` | 三份公共声明一致 |
| 宿主聊天、配置、插件、面板及 SDK Node 单测 | 44 项通过，含新增配置 6 项和 SDK 14 项 |
| 相关后端应用服务、provider 与目录 Go 回归 | 通过 |
| 两仓库公共 SDK 构建；外部 SDK 的 UI、类型和测试 | 通过；外部 SDK 14 项 |
| 消息插件 UI、类型、Go、构建及 Node 测试 | 早期通过，Node 14 项；当前新 UI 的检查和重新构建受并行重构影响，见收尾记录 |
| 知识库 UI、类型和 Node 测试 | 通过；40 项 |
| WebKit / Chromium 聊天、消息和模型选择 | 最终各 13 项通过，无跳过（消息 7、声明式聊天 4、模型选择 2） |
| 宿主前端构建 | 通过；常规构建有现有大 chunk 提示 |
| 完整 `CGO_ENABLED=0 go test ./internal/backend ./internal/plugins` | internal/plugins 通过；backend 的 TestCLIInventoryAndUpdate 失败：本机 /opt/homebrew/bin/dsh 增加一次 release 查询，期望 3 次、实际 4 次；未修改无关 CLI 逻辑 |

## 边界与实机待办

- 不提交、推送或发布，不替换实际安装，不执行真实消息迁移，不调用真实模型或账号。
- 不改动无关智能体安装、ACP 或工作区改造；不手动编辑生成的 `src/mygo.ts`。
- 原生桌面 WebView、真实模型、TAPD／钉钉账号和真实旧数据迁移尚未验证。跨平台编译不能代表各操作系统实机通过。
- 发布前在原生桌面验证两窗口、关闭启动窗口后的服务、真实审批和排空恢复，并单独记录；CLI 全包测试的本机探测隔离问题另行处理。

## 收尾记录

- 最终聊天与 SDK Node 回归 44 项通过；WebKit 和 Chromium 各 13 项通过。宿主类型、SDK 检查、声明一致性与前端构建再次通过，消息 Go 再次通过。
- 早期消息 UI、类型、完整构建和 14 项 Node 测试通过。收尾时出现本次范围以外的并行变更：消息 ui/work、work-chat.css、work-shell.css 及基础控件正在新增或改写。最新 UI 检查报原生 confirm、交互 div 及硬编码样式；类型检查报缺失 work/runtime 等模块。未改写这些文件，也未在正式检查中排除它们；最新消息包完整重建尚未完成。
- 已运行 pnpm generate，当时并行新增的 usage_scan.go 引用尚未完成的 readUsageDatabase / readOpenCodeUsageProjects，导致生成失败。一次整体 Go 检查也碰到 stopUsageScan 尚未落盘；未手改生成绑定。随后运行 WORK_MESSAGES_PACKAGE 指向本次早期产物、CGO_ENABLED=0 go test ./internal/backend ./internal/plugins ./packages/plugin-sdk -skip '^TestCLIInventoryAndUpdate$' -count=1，三个包通过，包含新增多窗口/provider/目录测试。生成绑定尚未重跑。
- 两仓库 git diff --check 通过。临时调试日志已从源码移除；没有提交、推送或发布。
- 待并行改动完成后，在消息插件重跑 pnpm check:ui、pnpm typecheck、pnpm build、pnpm test；在宿主重跑 pnpm generate 和完整 Go 测试。此前通过数不代表这些后来加入的工作区文件通过。

### 消息 UI 并行重构衔接点

用户已确认另有任务并行修改，要求保留并记录冲突。检查时，消息 ui/messages.react.tsx 已从原 MessagesWorkspace 实现替换为 MessagesRuntime / MessagesPage 包装。原入口的 ui.Chat 引用绑定不再位于该文件，不能把旧入口的通过结果当作新入口已接入。

- 新 ui/work/thread.tsx 仍有 replyTo 状态和独立输入/预览，需要将该业务状态接到 ui.Chat 的受控 reply，发送以 context.replyTo.messageId 映射当前会话 seq；成功清除、失败保留，切会话与取消清理。不得让旧请求完成清掉新会话引用。
- 新 ui/work/workspace-chat.tsx 调用了 ui.WorkspaceChat；检查时公共 WorkUI 只声明 Chat，因此此新增接口及对应宿主实现由并行重构任务完成，本次不擅自扩大公共契约。
- 新入口使用 data-work-messages，原构建及浏览器 fixture 使用 data-messages-plugin。重新构建后需要迁移浏览器定位，同时保留新增的动作/引用语义断言，不能仅以旧 bundle 的通过结果验收新源码。
- 本次没有覆盖新页面、回滚并行修改或在正式检查中添加排除项。当前三份 sdk.ts 仍一致。合并后重建消息 src/dist 并重跑两浏览器回归，再将第一阶段标记为全部完成。
