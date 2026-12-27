# Orca 智能体编排迁移与验收

迁移基准为本机 Orca `e9a28d42649` 与 Work `abaf770`。本文记录单机编排的实现范围和验收证据。参考实现的许可保存在 `resources/licenses/orca.txt`。

**交付状态**　桌面端和随包 CLI 共享本机运行记录。两个入口的命令清单已与基准逐项核对，共 32 个命令，含兼容别名。macOS 已运行桌面应用和发布包，Windows 与 Linux 已交叉构建。详情见[验证记录](#验证记录)。

## 首期交付

在一台 macOS、Windows 或 Linux 主机上，用户通过 Work 桌面端或 `work orchestration` 管理同一组工作。首期适配 Pi、Claude、Codex 与 Antigravity。旧的 Cursor、OpenCode 记录可读，普通聊天、定时自动化与远程主机功能保持原有范围。跨主机派发、Bot、移动端和云端留给后续阶段。远程执行请求必须明确报错，不得回退到本地。

在聊天中输入 `/orchestration` 或 `/编排`，候选项为 `/orchestration [目标]`，说明为“编排多智能体任务，确认计划后自动执行”。同名个人技能和智能体实时返回的命令不会覆盖内置说明。个人技能文件保留原样，Pi 和 Codex 仍可使用显式的 `/skill:orchestration` 和 `$orchestration` 访问各自的技能。

单独选择命令可以手动填写目标。输入 `/orchestration 目标` 后，协调者先生成可编辑的任务图。确认前只允许规划。用户审阅目标、交接上下文、项目、工作树、智能体与权限后，协调者开始运行。协调者可以在已确认范围内增加任务、修改待办依赖、请求助手、分配工作、处理问题和追踪结果。扩大范围必须重新确认，其他独立任务继续。最终报告回到来源聊天，不能覆盖草稿或自动发送用户消息。

示例验收流程为接口分析完成后同时执行后端与界面修改，再由明确的集成任务收集两个工作树的成果，最后验证和审查。不得默认合并、推送、删除工作树或创建 PR。

## 实施与验收清单

| 阶段 | 编号及能力 | 验收依据 | 状态 |
| --- | --- | --- | --- |
| M0 | 对照版本、目标、范围和验收清单 | 本文档 | 已验收 |
| M1 | O01 运行、O02 任务、O03 派发、O41 历史 | 事务保存任务、尝试、回执、事件，旧 JSON 只读导入 | 已实现并测试 |
| M2 | O39 本地 CLI、O40 技能覆盖 | 独立可执行文件，桌面和 CLI 共享状态与授权，冲突不覆盖 | 已实现并测试 |
| M3 | O04 依赖、O08 完成协议、O09 重试、O10 熔断 | 业务失败不解锁下游，迟到结果无效，启动连续失败三次后暂停 | 已实现并测试 |
| M4 | O13 收件箱、O14 私信、O15 群组、O16 问答、O17 唤醒、O18 干预、O19 进度、O20 决策、O21 审批 | 按优先级选取、按到达顺序投递，问题和审批分别处理，首个有效决定生效 | 已实现并测试 |
| M5 | O22 聊天、O23 终端、O24 复用、O25 工作树、O26 初始化、O29 接管、O30 归档、O31 跨本地项目 | 四个适配器及会话标识，区分新建与恢复，校验路径、分支和脚本 | 已实现，部分实机验证 |
| M6 | O05 计划、O06 自主协调、O07 嵌套 | 可编辑计划，动态调整、子任务、深度限制与扩大范围审批 | 已实现并测试 |
| M7 | O33 编辑器、O34 聊天面板、O35 任务树、O36 审批卡片、O37 侧栏状态、O38 终端联动、O42 增量事件 | 从来源聊天查看任务、进度、输出和异常，多窗口一致 | 已实现并测试 |
| M8 | O11 级联取消、O12 恢复、O27 自动关闭、O28 保持打开 | 仅停止已确认归属的资源，状态未知时不重复执行 | 已实现并测试 |
| M9 | 构建、跨平台与真实联调 | macOS 桌面与发布包实测，Windows 和 Linux 交叉构建 | 已验证，限制见下文 |
| M10 | O32 跨主机编排 | 对接远程主机协议，独立验收 | 后续阶段 |

## 架构与约束

React 19 与 Tailwind v4 继续使用本项目组件和样式变量。MyGo 暴露类型安全的 Go 方法和事件。编排服务拥有执行权和数据库，命令行是有身份的本机客户端。由 Go 接入现有模型、终端、工作树和会话能力。独立生命周期保证关闭弹窗不会停止运行。MyGo 客户端只经 `pnpm generate` 生成。

- Run 持有目标、协调者、来源聊天和授权。Task 保存稳定 ID、依赖、结果，Dispatch 记录每次尝试。执行状态与会话资源状态分开。默认并发 4，嵌套 4 层，单次最多 16 个工作者。
- 依赖均成功且无未决关卡时才可启动。完成信号 `worker_done` 必须属于有效派发并明确给出 `succeeded` 或 `failed`。正文、超时、终端静默都不能单独证明成功。人工取消不自动重跑。重试沿用任务身份，新建派发，保存原记录。失败报告与启动故障分别计数。
- 消息先持久化再投递，支持运行、派发、空闲、智能体和工作树寻址。被动进度不唤醒。任务问题、授权申请和决策关卡有独立记录。协调者审批默认关闭，开启也需任务授权。用户和协调者仅能答复有效请求。
- 优先复用空闲会话，然后校验并恢复原生线程。无法恢复时明确标记上下文新建。仅释放自己创建且确认闲置的资源，默认闲置两分钟，保持打开或用户接管后禁止自动关闭。保留归档与工作树。
- 配置目录下 `orchestration/orchestration.db` 由 Go 通过 MyGo SQLite 管理。单主进程、事务、请求去重、事件序号、重启核对。旧版 `runs/*.json` 保留原文件、逐条校验、幂等导入。损坏记录独立报告。不得读取 Orca 用户数据库。

## 命令对照

以 Orca `src/cli/specs/orchestration*.ts`、`src/cli/orchestration` 和 `docs/site/content/docs/cli/orchestration.mdx` 为准。32 个入口的名称与基准一致，参数按单机场景适配。支持本地文本和 JSON 回执、文件和标准输入、分页、等待、超时以及原请求重放。

| 分组 | 命令 |
| --- | --- |
| 运行 | run-create、run-use、run-current、run-list、run-show |
| 任务 | task-create、task-list、task-update |
| 派发 | dispatch、dispatch-show、brief |
| 工作者 | worker-start、worker-show、worker-read、worker-list、worker-stop、worker-release、worker-keep-open、worker-retain、worker-abandon |
| 通信 | send、check、inbox、ask、reply |
| 决策 | gate-create、gate-resolve、gate-list、approve、deny |
| 恢复 | request-show、reset |

参考运行时 `src/main/runtime/orchestration` 的 db、mailbox、workers 与 coordinator，技能参考 `src/cli/skills/guides/orchestration.md`。界面参考 Orca `src/renderer/src/components` 下的 native-chat/tools/tasks/dock、native-chat/worker-approvals、settings/orchestration。

## 本机使用

先启动 Work，打开要操作的项目，确认所需的智能体 CLI 与模型可用。在 macOS 上，从 Work 源码根目录执行下面的 `export`，再切换到要操作的项目目录运行其余命令。Linux 和 Windows 使用发布目录中的 `bin/work` 和 `bin/work.exe`。

```sh
export PATH="$PWD/build/orchestration/darwin-arm64/Work.app/Contents/Resources/bin:$PATH"
work orchestration --help
work orchestration run-create --objective '核对说明文档'
work orchestration worker-start --agent pi --surface chat --worktree current --spec '检查说明文档并概述结论'
work orchestration task-list --brief --json
work orchestration check --peek --wait --types worker_done,question --timeout-ms 60000 --json
```

上述命令会发起真实模型请求。`run-create` 绑定当前调用者的运行，`worker-start` 是显式派发操作，省略 `--surface` 时默认启动终端。CLI 创建的运行可以继续添加任务，查看单项结果时应检查派发状态。桌面端从聊天发起的计划需要用户确认才会启动。

| 操作 | 命令或规则 |
| --- | --- |
| 查看运行详情 | `work orchestration run-show --id <run_id> --full --json` |
| 查看指定运行中的任务 | `work orchestration task-list --run <run_id> --brief --json` |
| 查找并答复工作者 | `work orchestration inbox --pending-questions --json`，然后执行 `work orchestration reply --id <message_id> --body '按当前版本核对'` |
| 读取回执或终端归档 | `work orchestration worker-read --dispatch <dispatch_id> --source transcript --json`，查看终端时将来源改为 `terminal`。翻页时原样传回 `nextCursor` |
| 重试失败任务 | `work orchestration worker-start --task <task_id> --retry-of <dispatch_id>`。明确解除启动失败暂停时加 `--reset-breaker` |
| 核实丢失的响应 | `work orchestration request-show --request <request_id>`。需要重放时在原命令上加 `--retry-request <request_id>`，保持请求参数不变 |

默认 `check` 消费一批未读消息。`--peek` 供观察者查看，不会标记已读。多个等待者可以共享同一批已提交消息。消费模式的 `--types` 是等待唤醒条件，返回整批消息。`--peek` 与 `--all` 可按类型筛选。`--for` 将补充派发或消息关联到问题，仍需单独答复原问题。

### 首期限制

- 桌面端负责调度和写入数据库，命令行通过本机套接字或 Windows 命名管道连接。退出桌面端后无法继续派发。用户接管的终端不再由调度器自动关闭。
- 工作区必须已在本机注册。编辑权限支持 Pi 和 Claude，Codex 与 Antigravity 的编排任务限只读。运行中的终端不能直接升级编辑权限。协调者审批默认关闭，启用后仍需任务级授权。
- 远程窗口、跨主机选项、Bot 和移动端编排不在首期范围内。`--on` 等远程选项会返回错误。CLI 参数与返回字段以随包版本为准。使用 `work orchestration <命令> --help` 查询具体选项。
- 旧 Work 记录只读导入。安装或更新编排指南时保留其他来源的同名文件，设置中会标明冲突。聊天使用内置中文说明，工作者会话标题不包含技能元数据。

## 回归场景

| 用例    | 验证目标                                                             |
| ------- | -------------------------------------------------------------------- |
| T01–T03 | 规划不执行、编辑图拒绝循环、并发任务受限                             |
| T04–T08 | 上游业务失败、普通正文待核实、原位重试、迟到结果、连续启动失败熔断   |
| T09–T13 | 提问唤醒、追加指令、关卡阻塞、审批竞争与扩大权限确认                 |
| T14–T17 | 父子取消、原会话继续、接管与保留、异常退出不重复派发                 |
| T18–T22 | 请求去重、多窗口一致、工作区替换保护、旧数据导入、CLI 与桌面交叉控制 |
| T23–T24 | 四种智能体联合工作，拒绝远程执行并禁止本地回退                       |

## 验证记录

本次测试使用隔离的配置目录和临时 Git 仓库。桌面窗口通过 MyGo 官方自动化插件操作，插件只加入临时测试副本。发布包单独启动后，通过其自带的 CLI 检查持久化记录，再发起聊天与终端任务。模型服务在本机返回固定测试响应，验证的是客户端协议、会话恢复、调度和界面交互。未评估线上模型效果、登录状态或服务配额。

| 验证对象 | 实测结果与依据 |
| --- | --- |
| macOS arm64 桌面 | 在存在同名英文技能的环境中，输入 `/orchestration`、`/编排` 只出现一条内置中文候选。编辑计划前后对照运行数，确认后才创建运行。CLI 答复界面问题，重复答复被拒绝。两个依赖任务完成，原聊天只收到一次报告，草稿保留 |
| 聊天客户端 | Pi 1.11.0、Claude Code 2.1.358、Codex CLI 0.180.0 同时提问，各自收到答复，三条记录均为 `sessionMode=resumed` 和 `succeeded`。覆盖 macOS 临时目录别名与 Codex 配置目录别名 |
| 终端 | 真实 Pi PTY 与三个聊天工作者并行运行，提问后收到 CLI 答复。再次派发记录为 `reused`，释放后仍可读取终端归档。旧问题、提示词示例和仅有正文的回复不会作为完成凭据 |
| 四种适配器 | `tests/go/orchestration_adapters_test.go` 使用协议替身验证四方并行和原生会话续接。本机未安装 `agy`，Antigravity 仅通过 ACP 协议替身测试。Claude、Codex 的交互式终端未做实机验收 |
| 存储、调度与通信 | `internal/orchestration/store_test.go`、`internal/backend/orchestration_mail_test.go`、`tests/go/orchestration*_test.go` 覆盖事务回滚、请求重放、状态恢复、权限边界、依赖、工作树、邮箱、终端和竞态。关闭 CGO 的完整测试与竞态检测均通过 |
| 前端 | 生成绑定、类型检查、Web 构建通过。Node 测试 215 项通过，WebKit 编排测试 5 项通过。`pnpm lint` 退出码为 0，项目仍有 17 条警告。Vite 提示部分产物较大 |
| 发布包 | macOS arm64 应用通过本机临时签名校验与 DMG 完整性校验，未做公证。主程序与独立 CLI 各提供 32 个命令。发布包重启可读之前的 5 条派发，新增的聊天和终端派发均成功。Linux amd64 与 Windows amd64 已交叉构建，检查了独立 CLI、SQLite 动态库和许可证，未在目标系统启动 |

本地截图和脱敏的实测摘要保存在 `build/orchestration/verification/`，包括 `command-detail.png`、`plan.png`、`ask.png`、`report.png` 与 `client-results.json`。该目录是本机验证产物，不随应用打包。

### 复验命令

在项目根目录执行。浏览器测试依赖 Playwright 和对应的 WebKit，本机使用相邻参考项目已经安装的依赖。其他环境可改为本机已有的模块路径。

```sh
pnpm generate
pnpm typecheck
pnpm lint
pnpm build:web
node --experimental-strip-types --test tests/*.test.mts
NODE_PATH="$PWD/../orca/node_modules" node --test tests/browser/orchestration.mjs
CGO_ENABLED=0 go test -count=1 ./...
go test -race -count=1 ./...
pnpm build -o build/orchestration
./node_modules/.bin/mygo build -platform linux/amd64,windows/amd64 -skip-build-command -skip-installer -o build/orchestration
codesign --verify --deep --strict build/orchestration/darwin-arm64/Work.app
hdiutil verify build/orchestration/darwin-arm64/work-0.1.0-arm64.dmg
```
