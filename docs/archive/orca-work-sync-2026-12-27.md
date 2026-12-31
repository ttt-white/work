# Orca 一周提交与 Work 代码对比（2026-12-27）

[Orca 近一周提交总结](./orca-weekly-2026-12-27.md) · [5,476 条提交索引](./orca-commits-2026-12-27.md) · [Work 编排迁移记录](../reviews/orca-orchestration-migration.md)

**建议在下次发布前先修 3 项。** 桌面端丢弃暂存改动可能覆盖后续编辑，普通 Git 提交可能包含未确认的内容，复用智能体终端时可能连同用户草稿一起发出任务。三者都能在隔离环境中触发。

**修复前的临时措施**　对 Git 未显示的编辑，先另存副本再丢弃暂存更改。提交期间避免其他客户端改动暂存区或切换分支。派发任务前先处理终端中未发送的文字。

本次筛出 **9 项修复（P0 3 项、P1 5 项、P2 1 项）和 2 项性能优化**。优先级按潜在损失和操作可逆性划分。P1 建议排入下一轮，P2 随模块迭代。若有余力新增功能，优先在手机聊天里展示文件差异，可复用桌面和后端已有的数据结构。

**对照范围**　Orca 取北京时间 2026-12-20 04:37:21 至 2026-12-27 04:37:21 的主线提交。Work 取 2026-12-27 05:43 的本地工作树，含未提交改动。下表 01–09 是本文编号，带 # 的链接指向 Orca 对应提交。

| 编号 | 优先级 | Work 中可观察到的结果 | 证据 | Orca 对照 |
| --- | --- | --- | --- | --- |
| 01 | P0 | 丢弃暂存版本时，Git 隐藏的后续编辑被覆盖 | 临时 Git 仓库，3 种条件及普通文件对照 | [#84635] |
| 02 | P0 | 普通提交写入了确认页未列出的文件，或提交到了新分支 | Go 接口、手机 WebKit 与 Chromium 模拟并发写入 | [#77191] |
| 03 | P0 | 复用的智能体输入框里已有草稿，后台仍粘贴并提交 | xterm 模拟 3 种输入界面 | [#80558] [#82598] [#81315] |
| 04 | P1 | 差异显示 A，暂存得到 B。桌面主按钮还可能多暂存后来出现的路径 | Git 实验、手机 WebKit 与 Chromium | [#77191] |
| 05 | P1 | 同一工作区的两个聊天各有草稿，刷新桌面页面只恢复最后一份 | WebKit、存储函数测试 | [#79914] [#79195] |
| 06 | P1 | 本地终端队列满时漏掉退出前的最后一段输出 | Go 订阅与远端读取对照 | [#84037] [#84249] |
| 07 | P1 | 手机未收到发送回执，手动再发后相同内容创建两个任务 | 手机 WebKit 与 Chromium 模拟丢回执 | [#84184] [#85110] |
| 08 | P1 | 富文本只改一项，保存后两个 Markdown 列表合成一个 | 解析、编辑、序列化、重读 | [#85081] |
| 09 | P2 | 新可执行文件预览显示普通文件模式，实际暂存为可执行 | 临时 Git 仓库 | [#64302] |

## P0　先保护用户的文件和输入

### 01　丢弃暂存更改时保留 Git 未显示的编辑

**复现**　在临时仓库里，先提交内容 `base`，再暂存 `staged-A`，最后在磁盘写入 `newer-B`。只对已暂存条目执行审阅和丢弃。桌面端对应“已暂存”分组的[全部丢弃](../../src/chat/features/source-control/components/source-control-actions.tsx)，[确认框](../../src/chat/features/source-control/components/git-change-dialog.tsx)承诺保留未暂存编辑。手机的[全部丢弃](../../src/chat/mobile/git/git.tsx)只选择未暂存组，不受这条路径影响。

| 文件状态                      | Git 报告       | 丢弃后暂存区 | 丢弃后磁盘          |
| ----------------------------- | -------------- | ------------ | ------------------- |
| 普通文件                      | `MM`           | `base`       | `newer-B`，符合预期 |
| `assume-unchanged`            | 只有已暂存修改 | `base`       | `base`，B 丢失      |
| `skip-worktree`               | 只有已暂存修改 | `base`       | `base`，B 丢失      |
| `core.ignoreStat=true` 后暂存 | 只有已暂存修改 | `base`       | `base`，B 丢失      |

**原因与修复**　[丢弃计划](../../internal/backend/source_control_actions.go)只用状态列表判断同一路径是否还有未暂存改动。B 在弹窗打开前就已存在，所以两次内容校验一致，[执行阶段](../../internal/backend/source_control_actions.go)仍会先取消暂存再还原磁盘。按 [#84635] 的做法，在改变索引前读取所选路径的 `git ls-files -v -z` 标记，纳入审阅版本。对标记为跳过检查的路径只取消暂存，保留文件并列明原因。无法确认时中止操作。

**验收**　[现有用例](../../tests/go/source_control_actions_test.go)能拦截审阅后才发生的修改。补测上表四组在审阅前就已存在的修改，四组都应保留 B。再测混合多选、重命名和弹窗打开后标记变化，过期确认不能写入任何路径。

### 02　将普通提交绑定到用户审阅的分支和暂存区

**复现**　暂存并查看 A，另一进程重新暂存 B 后调用普通提交，`HEAD` 中得到 B。另一组仅从 `main` 切到指向同一提交的 `other`，`indexVersion` 不变，提交落到 `other`。手机场景中，确认页显示 1 个文件，在主机处理提交前额外暂存 `late.txt`，WebKit 和 Chromium 均提交了 2 个文件。

**原因与修复**　[桌面提交入口](../../src/chat/store.tsx)虽然记录了 `indexVersion`，但只把路径和提交说明传给 [CommitChanges](../../internal/backend/projects.go)。[手机确认页](../../src/chat/mobile/git/commit.tsx)会检查分支、索引和文件清单，但检查和[提交写入](../../src/chat/mobile/git/commit.tsx)分属两次调用。已有的冲突、仓库根目录及进行中操作检查应保留。

- 打开审阅界面时固定工作树、分支、分离 HEAD 状态和 `indexVersion`。复用 [StagedMessageVersion](../../internal/backend/source_control_commit.go)，它覆盖 HEAD 与暂存条目，仍须单独比对分支身份。
- 参考 [提交并推送](../../internal/backend/source_control_remote.go)及 [失败恢复检查](../../internal/backend/source_control_recovery.go)，在主机写入前再次校验。过期就保留说明、刷新差异，交由用户重新确认。禁止静默换成最新版本再提交。
- 项目锁只能协调 Work 内部操作。对其他 Git 客户端并发写入，应让提交实际使用已核对的索引快照，并核对分支引用更新的前提。保留 Git 钩子和签名流程。

**验收**　[手机现有用例](../../tests/browser/mobile/mobile.test.mjs)能识别生成提交说明期间的索引变化。再把变化安排在最后一次检查通过后、主机写入前，覆盖同文件换内容、增加暂存文件、只改执行位、同 HEAD 换分支、分离 HEAD 切换及手机断线恢复。过期操作不得产生提交。没有并发变化时，普通提交、快捷键和复合提交仍可用，提交说明只在成功后清空。

### 03　终端已有草稿时暂停自动派发

**复现**　使用实际 xterm 解析器、[后台监听逻辑](../../src/chat/features/automations/lib/use-automation-terminals.ts)和模拟输入回显，分别给 Codex、Pi、Claude 放入“用户未发送文本”。三者均触发 `paste → submit`。另一组在粘贴后 25 毫秒插入用户输入，三者也都继续提交。对照组显示 `Allow once?` 时，交互式派发均暂停。Claude 在单独的交接函数中返回 `draft`，随后由后台监听器补交。测试替换了 MyGo 写入端，未向真实智能体发消息。

**原因与修复**　[复用上次空闲终端](../../internal/backend/orchestration_terminal.go)和[附加终端并指定注入](../../internal/backend/orchestration_attach.go)都可能走自动输入。[交互式派发](../../src/chat/features/automations/lib/use-automation-terminals.ts)已能识别部分授权对话框，[后端](../../internal/backend/automation_terminal.go)会阻止对等待本人操作的终端继续发送。但[输入识别](../../src/chat/features/terminal/lib/terminal-handoff.ts)检查的是输入框是否出现，[粘贴与回车](../../src/chat/features/terminal/lib/terminal-handoff.ts)仍可能在已有文字时继续。

复用[终端画面校验](../../internal/backend/orchestration_interaction.go)，区分空输入、用户草稿、等待答复、运行中和无法识别。不要把光标后的建议文本当成已输入内容。粘贴前检查当前派发、终端归属和输入区，回车前再查只出现了本次粘贴。发现额外输入、无法解释的光标变化或待答问题时暂停，向协调者显示阻塞原因。超时可提示手动接管，不能把等待时间当成允许发送的依据。

**验收**　[现有交接测试](../../tests/unit/terminal/terminal-handoff.test.mts)主动调用 `interrupt()`，[前台终端](../../src/chat/features/terminal/components/terminal-pane.tsx)也有按键监听。给[编排终端](../../tests/go/orchestration_terminal_test.go)补一组只改变回显、不调用中断函数的用例。已有草稿、粘贴后又输入、待授权、取消派发、终端已换进程时均不误发。清空草稿后只投递一次。

## P1　修复操作前后不一致和恢复不完整

### 04　按用户看到的差异和文件清单暂存

- **证据**　手机差异页打开 A 后，主机把同一路径改成 B。点击“暂存文件”实际写入 B。[手机单文件操作](../../src/chat/mobile/git/git.tsx)和[桌面多选操作](../../src/chat/features/source-control/components/right-sidebar-source-control.tsx)只传路径及方向。另测[桌面主按钮](../../src/chat/features/source-control/components/source-control-commit-actions.tsx)对应的 `StageAllChanges`，预览后新建的第二个文件也被纳入。手机批量操作和桌面分组按钮已限定路径，仍需处理同路径内容变化。
- **建议**　[ReadWorkspaceDiff](../../internal/backend/source_control_diff.go)返回与所展示差异对应的版本，覆盖工作树身份、HEAD、旧新路径、索引、磁盘内容和模式。[stageChanges](../../internal/backend/projects.go)写入前整组校验，复用[丢弃操作的版本校验思路](../../internal/backend/source_control_actions.go)。明确区分“按已展示清单暂存”和“重新扫描全部”。如果采用后者，先展示新增范围。
- **验收**　预览后改同名文件、仅改权限、重命名、批量中一个文件失效均要求重看差异。取消暂存也要保护后来写入的索引。未确认的新增文件不进入已审阅清单。

### 05　按会话恢复桌面聊天草稿

- **证据**　同一项目的 A、B 标签分别输入“第一份草稿”“第二份草稿”。切回 A 时内存仍显示第一份，刷新后只有一个标签，内容来自 B。单独调用存储函数清空 B 后，持久化记录为空。[主机键](../../src/chat/shared/lib/remote-window.ts)已隔离本地和远端，[草稿存储](../../src/chat/store.tsx)和[恢复逻辑](../../src/chat/store.tsx)只区分工作区路径。[延迟写入](../../src/chat/features/chat/lib/draft-buffer.ts)减少了写存储的次数，但没有增加会话维度。这里借鉴 [#79914] 的跨会话撤销隔离和 [#79195] 的中断后草稿找回。
- **建议**　保留主机维度，按工作树和可恢复的会话标识分别保存。未发送过的新会话也要有稳定标识。只清除本次成功发送的那一版草稿。旧版每个工作区的一份草稿只迁移一次，无法确定归属时提供找回列表。保留容量限制，不自动发送恢复内容。
- **验收**　两个窗口、两个同工作区标签及另一台主机上的同路径项目各写不同文字，清空一个再重载，其余可各自找回。手机沿用[仅在当前页面保留项目内容](../../src/chat/mobile/connection/storage.ts)的策略。

### 06　本地终端退出前为慢订阅者补齐输出

- **证据**　当前实现已有[环形缓冲与批量发送](../../internal/backend/terminal_scrollback.go)和[退出刷新](../../internal/backend/terminal.go)。暂停读取，连续写入 128 批、每批 32 KiB，再写 `END` 和换行后退出。本地只收到 4,194,304 字节，缺最后 4 字节。远端读取接口从同一偏移读到这 4 字节且 `Done=true`。另一次超出缓存的实验分 6 页读完 256 KiB，仅首批报告缺口，末尾完整。
- **建议**　[发送队列已满时](../../internal/backend/terminal_scrollback.go)会跳过本次发送，[本地读取循环](../../internal/backend/terminal.go)无法知道漏了哪些字节。借用[远端游标读取](../../internal/backend/remote_tasks.go)的做法，让每个订阅者记录已送达偏移。先补发缓存中未读部分，再通知退出。超过保留范围则明确提示截断。避免慢窗口阻塞 PTY 或其他订阅者。
- **验收**　同时挂接快、慢读者，覆盖输出刚好满队列、跨 UTF-8 字符分块、超出缓存、退出前取消订阅和重挂。末行仅出现一次，缺口有提示，无重复输出。保留[现有回环与订阅边界测试](../../internal/backend/terminal_scrollback_test.go)。

### 07　手机发送结果未知时，先按原任务标识核对

- **证据**　在“新对话”中发起请求，测试主机受理后模拟丢失成功回执，返回 `ErrUnknown`。页面已警告用户，2.6 秒后仅有 1 次受理，草稿仍可发送。手动再点一次后任务列表出现两条相同请求。[提交函数](../../src/chat/mobile/chat/chat.tsx)每次都创建新 ID，失败时[只刷新列表](../../src/chat/mobile/chat/chat.tsx)，[主机](../../internal/backend/remote_tasks.go)仅拒绝已存在的 ID。这里借鉴 [#84184]、[#85110] 对创建操作回执丢失的处理。
- **建议**　把“主机、工作区、原任务 ID、草稿版本”暂存在页面内存。结果未知时先标为待核对，像[桌面远程聊天](../../internal/backend/remote_service.go)一样跟踪原 ID。匹配到任务就接回输出，仍不确定时保留草稿和明确提示。任务列表有保留上限，不能仅凭查不到就自动重发。
- **验收**　覆盖未送出、已受理但丢回执、重连、切换主机、任务已过期。确认前不能无提示地新建第二次执行，迟到结果不能清空后续编辑。修复后允许用户主动发起另一条相同内容的新请求。

### 08　富文本保存时保留相邻 Markdown 列表的边界

[解析器](../../src/chat/features/markdown/lib/markdown-document.ts)把以下两行识别为两个列表。仅修改第一项的文字后，[写回函数](../../src/chat/features/markdown/lib/markdown-document.ts)把改动块的标记统一为 `-`，重读后只剩一个列表。

```text
* a
- b
```

写回结果如下。

```text
- edit
- b
```

有序列表 `1. a` 紧接 `2) b` 时，修改第二项会把 `2)` 改为 `2.`，同样合并成一个列表。参考 [#85081]，优先保留原块及列表项的标记、起始数字和缩进。对受影响的相邻块重新解析，比较编辑前后的预期结构。无法保真时提示改用源码编辑。

**验收**　在 [Markdown 测试](../../tests/unit/markdown/markdown-document.test.mts)加入 `* / - / +`、`. / )`、重复文本、嵌套项及 CRLF。编辑、插入、删除后再打开，未触及的文本保持原样，列表数量与层级符合编辑意图。

## P2　修正 Git 预览细节

### 09　新文件预览应呈现真实的执行位

设置 `core.fileMode=true` 后，新建权限为 `0755` 的 `task.sh`，[未跟踪文件预览](../../internal/backend/source_control_diff.go)固定显示 `100644`，暂存后的 Git 差异和索引均为 `100755`。已跟踪文件只改执行位时，Work 的暂存差异已能显示旧、新模式。与 [#64302] 相比，补齐未跟踪文件这一条路径即可。建议按平台、文件类型及仓库设置判断模式，无法确认时省略推断。用普通文件、可执行文件和 `core.fileMode=false` 三组对照 Git 实际暂存结果。

## 两项性能优化

下表列出各组耗时中位数。两组均为 Apple M1 Max 上的合成压力测试，耗时受机器负载影响，适合比较同一行随数据量变化的趋势。

| 测量对象                     | 100 条／段 | 1,000 条／段 | 5,000 条／段 | Orca 对照 |
| ---------------------------- | ---------: | -----------: | -----------: | --------- |
| 编排收件箱查询，按历史问题数 |   0.018 ms |      1.45 ms |     35.89 ms | [#79396]  |
| Markdown 解析，按段落数      |    22.0 ms |      46.5 ms |     129.6 ms | [#83947]  |

**编排收件箱**　一个工作者，只有最后一问待答，`limit=50`，每组只返回一条。对 [checkMail](../../internal/backend/orchestration_mail.go) 设置 `-cpu=1`，每组运行五轮，不含进程间通信。历史从 1,000 条增至 5,000 条时，耗时约为原来的 25 倍。[逐条查找问题](../../internal/backend/orchestration_mail.go)会反复遍历问答记录，筛选和排序也在[编排锁](../../internal/backend/orchestration_cli.go)内完成。建议先按问题 ID 建索引，再让只读查询在锁外处理不可变快照。复测同一数据集及并发答复延迟，核对分页顺序、已读状态和投递确认。

**Markdown 富文本**　保持输入为 100,000 字节，增加短段落数量，三组都进入富文本模式。Node.js 24.2.0 预热后测五次，只计 [parseMarkdownSource](../../src/chat/features/markdown/components/markdown-document.tsx) 解析，不含 WebView 排版和卸载。保留[现有阈值](../../src/chat/features/markdown/lib/markdown-source.ts)和[源码回退](../../src/chat/features/editor/components/workspace-editor-surface.tsx)，超过 600 KiB 默认源码并允许手动打开，超过 1 MiB 固定源码。建议把密集短段落加入基准，测量打开、切走和重开的主线程停顿，再决定是否按块数提示或将解析移出主线程。现有数据无法证明 Work 也有 Orca 的 CSS 性能问题。

## 已覆盖的能力与可选功能

### 已有实现，保留并补回归测试

| Orca 变化 | Work 对照结果 | 后续处理 |
| --- | --- | --- |
| 待答问题 [#80386] | [问题状态](../../internal/backend/orchestration_mail.go)和[待答筛选](../../internal/backend/orchestration_mail.go)依据回复与完成状态判断。实测已读仍待答，空答复无效，收到有效回复后从列表消失 | 保留 `inbox --pending-questions`。复用此条件计算待答数量，跨主机汇总单独评估 |
| 重启后关闭已答审批 [#81968] | [答复先保存再投递](../../internal/backend/orchestration_approval.go)，[面板](../../src/chat/features/orchestration/components/dock.tsx)只显示等待且未答的问题。模拟保存答复后、任务完成前重启，答复仍在，待答数为 0，新增调用为 0 | 保留[恢复策略](../../internal/backend/orchestration_store.go)。已接收报告可[恢复结果](../../tests/go/orchestration_scheduler_test.go)。未确认的任务标记失败，工作者为 `cancelled`、原因为 `lost`，由用户决定是否重试 |
| 决策未完成时阻止启动、隔离迟到报告 [#76152] [#82748] | [启动和重试](../../internal/backend/orchestration_cli_tasks.go)会重算就绪状态，[调度器](../../internal/backend/orchestration_scheduler.go)检查依赖和待决事项。[异步完成](../../internal/backend/orchestration_scheduler.go)和[报告接收](../../internal/backend/orchestration_mail.go)校验派发身份 | 补“重试已失败后旧报告到达”的顺序测试，断言新一次结果不变 |
| 工具、模型和工作者进度 [#80368] | [活动订阅](../../src/chat/features/orchestration/lib/use-worker-feed.ts)按派发 ID 更新，[工作者列表](../../src/chat/features/orchestration/components/roster.tsx)展示工具、配置模型、耗时和状态。[桌面用例](../../tests/browser/orchestration/orchestration.test.mjs)已覆盖工具活动、依赖与暂停恢复 | 保留现有面板。对模型自动选择或降级场景，区分配置值和实际返回值 |
| 编辑器未保存内容 [#81667] [#84250] | 已有[关闭确认](../../src/chat/store.tsx)、[磁盘冲突检测](../../internal/backend/projects.go)和[原子保存](../../internal/backend/projects.go)。[跨窗移动](../../src/chat/store.tsx)会拦截文件、终端和带草稿的聊天 | 这一限制避免了对应的跨窗丢失路径。若将来开放，等目标窗口确认接收后再移除源标签，中途失败可恢复 |

### 可按使用价值补齐的功能

1. **优先补手机聊天的文件差异卡片** [#76506] [#76535]。手机已有[独立 Git 差异页](../../src/chat/mobile/git/git.tsx)和[操作审批](../../src/chat/mobile/chat/chat.tsx)，但[聊天事件合并](../../src/chat/mobile/chat/chat.tsx)仅从工具事件提取标签。[后端事件](../../internal/backend/turns.go)已经允许携带差异，[桌面聊天](../../src/chat/features/transcript/components/transcript.tsx)已有文件展开视图。建议按任务、工具调用和路径合并重复更新，先显示本次修改的文件及增删行数，点开查看或复制差异。事件没有差异、被截断或重连时给出明确说明，避免将工作区后续变化误记为本轮修改。沿用手机的权限及存储边界。
2. **连续重开已关闭的聊天** [#78885]。已有 [Cmd/Ctrl + Shift + T](../../src/chat/shared/lib/workbench-shortcuts.ts)，当前只记[最近一个标签](../../src/chat/store.tsx)，[重开](../../src/chat/store.tsx)时取消置顶并放在当前组末尾。完成 05 后再做每个工作区的有界历史，尽量还原原组、位置和置顶状态，组已关闭时回落到当前组。
3. **跨标签移动终端分栏和历史隔离** [#77087] [#79012]。已有[终端分栏操作](../../src/chat/store.tsx)与[工作台快捷键](../../src/chat/shared/lib/workbench-shortcuts.ts)。可先在同窗口、同工作区移动单个分栏，保持 PTY、滚动位置、焦点和订阅连续。另在 [Shell 启动路径](../../internal/backend/terminal.go)核实各平台的历史文件设置，分工作区隔离应尊重用户已有 Shell 配置。尚未实测休眠后历史串用。
4. **Claude 工作流明细** [#80399] [#83714]。Work 已能[进入子编排](../../src/chat/features/orchestration/components/controls.tsx)。如需展示 Claude 原生工作流的阶段和只读子会话，先确认提供方返回的阶段、父子 ID 和可读记录，避免把普通工具调用推断成子会话。
5. **繁体中文听写验收** [#73666]。已有 [zh-TW 和 zh-HK](../../src/chat/features/composer/lib/dictation.ts)及 [macOS 系统识别](../../internal/dictation/swift/Sources/Dictation/Dictation.swift)。先用台湾、香港用词和中英混读样本验证最终字形。是否另加简繁转换取决于实测，本次未录音。

### 暂不直接同步

- **依赖产品范围的功能**。GitHub PR 审查与转交 Bot [#79805] [#82635]、Bot 置顶和问答 [#81647] [#79391]、跨主机派发与飞书话题 [#77401] [#79347]、额度到顶后切换账号续聊 [#76833] [#76848]、Muse Code [#48076]、模拟器控制 [#80647] [#80707] 均需先明确对应的产品入口和运行条件，不计入本次缺陷。
- **架构与发布差异**。Work 使用 Go、MyGo 和系统 WebView。Orca 的 WSL 自动迁移、Bun AOT 和 Electron 进程拆分不能原样应用。周报截止时 Orca 正式构建仍未开放手机账号登录 [#76588] [#81849]，Work 现有设备配对继续独立验收。
- **已回退或高风险改动**。Orca 的终端批量输出优化 [#83546] 已由 [#84554] 回退。06 只处理已证实的本地漏输出。保留 Work 的恢复、并发和往返测试，不跟随上游集中删测 [#81904]。

## 建议实施顺序

| 批次 | 工作项 | 完成条件 |
| --- | --- | --- |
| 1 | 01、02、03。Git 与终端可分开实施。02 同时定义 04 要复用的审阅版本字段 | 隐藏编辑保留，过期提交被拒，终端有未发送输入时不自动派发 |
| 2 | 04、05、06、07。09 可随 04 一起修 | 审阅范围与实际暂存一致，多会话草稿可恢复，慢订阅者可补齐输出，未知发送结果可按原任务核对 |
| 3 | 08 和两项性能优化。先固定对照样本，再变更实现 | 编辑前后列表边界稳定。记录同一数据集的耗时分布与内存变化，验证分页顺序、输入响应和保存内容 |
| 4 | 手机差异卡片优先，其余增量按需求选取 | 只展示该次任务实际返回的变化，弱网重连后不重复计数，原有 Git 和审批功能仍可用 |

改动 Go 服务签名时，同时核对[远端路由](../../internal/backend/remote_router.go)、[手机 WASM 方法清单](../../cmd/work-mobile-wasm/main_js.go)、[手机客户端](../../src/chat/mobile/connection/client.ts)及桌面调用方。运行 `pnpm generate` 更新 `src/mygo.ts`，不要手改生成文件。旧主机无法校验新版审阅参数时，应明确提示升级或重新核对，避免退回无版本校验的写入路径。

## 核对方法与验证边界

- **Orca**　[主线快照](https://github.com/stablyai/orca/tree/2590e400bb659fceff585bdc95d2f163f3668ac0)的第一父链从 `74bc35c45f9` 之后到 `2590e400bb6`，共 5,476 条。按周报主题筛选与 Work 相交的改动，核对代表提交、当前代码和关键行为，未逐条审查全部补丁。02 和 04 借鉴任务仓库的审阅校验，05 和 07 借鉴相近场景的隔离与重试策略，06 和 09 对应的差异分别在本地订阅、未跟踪文件预览中复现。
- **Work**　取北京时间 2026-12-27 05:43:03 的工作树副本，基于 `ca20e126704ffac48259b333a85f60aa4ba38f51`。工作区有并行开发中的改动，仅检出该提交无法还原完整快照。代码链接指向本地文件，后续行号可能变化，可按函数名定位。
- **验证环境**　macOS arm64、Go 1.27.5、Node.js 24.2.0。现有测试与额外复现实验分别在两份隔离副本运行。Git 实验使用临时仓库，手机实验用本机测试主机和模拟模型，桌面实验使用 WebKit 与模拟 MyGo，终端实验使用 xterm 和模拟回显。没有向真实智能体发送任务，未覆盖真机、正式发布包或全部操作系统。

| 项目 | 结果 |
| --- | --- |
| `go test -count=1 -json ./...` | 297 个顶层测试通过，4 个跳过，0 个失败。跳过项为在线插件目录、插件样本快照、本机 Notebook 内核及需浏览器驱动的手机测试。手机测试已另行运行 |
| `pnpm test:unit` | 217 个通过 |
| 桌面浏览器的[编排](../../tests/browser/orchestration/orchestration.test.mjs)和[工作区输入框](../../tests/browser/composer/workspace-composer.test.mjs) | 17 个通过，仅覆盖这两个测试文件 |
| [手机浏览器测试](../../tests/browser/mobile/mobile.test.mjs) | 11 个通过，包含 WebKit 和 Chromium 用例 |
| `pnpm typecheck`、`pnpm build:web`、`pnpm build:mobile` | 均通过。两次构建均有压缩后分块超过 500 kB 的提示 |

表中只统计项目现有用例。01–09 的额外实验用于确认当前行为，未合入测试套件。快照后终端新增了对 Codex 长文本粘贴提示的识别，单独复跑交接测试 3 项均通过，03 的两种草稿场景仍可复现。本文记录建议与验收条件，未修改业务代码。

[#84635]: https://github.com/stablyai/orca/commit/a030c137fcce57deaf82aa624c5f098eaa581de7
[#77191]: https://github.com/stablyai/orca/commit/b75eaeea1f472f1b1687e04b53a4de4c694914a0
[#80558]: https://github.com/stablyai/orca/commit/2855c9cc617f18dd6ae2b7e847a055b7d1d24098
[#82598]: https://github.com/stablyai/orca/commit/a602fbe1e823688b30b4b2826f7cf1411d989364
[#81315]: https://github.com/stablyai/orca/commit/83714eb9eafb9873f3c872a2630b54eb76b50f30
[#79914]: https://github.com/stablyai/orca/commit/c4a3d183930b3400863813f9c0a5f779602a1580
[#79195]: https://github.com/stablyai/orca/commit/5c0b2c9f6565756c024e0673ac598c3134be6255
[#84037]: https://github.com/stablyai/orca/commit/703806de7252b76173a69a41317035b28d97962a
[#84249]: https://github.com/stablyai/orca/commit/f3ceff820fc8bc3ad94dd21eb8c009780908a146
[#84184]: https://github.com/stablyai/orca/commit/61a76776ddda077dcd0bcb2a4a60c0c603e8d859
[#85110]: https://github.com/stablyai/orca/commit/15251f36aef259b0935e7611d32b37e17f2329de
[#85081]: https://github.com/stablyai/orca/commit/2590e400bb659fceff585bdc95d2f163f3668ac0
[#64302]: https://github.com/stablyai/orca/commit/24f1545b853ba8facad1a014fd75de55aaeb5d48
[#79396]: https://github.com/stablyai/orca/commit/a1b55247b2354b2d712b147fe704207aa40ac293
[#83947]: https://github.com/stablyai/orca/commit/264f7e9fc772a2bd61a17dd752738562a82fabd9
[#80386]: https://github.com/stablyai/orca/commit/6fbee8c9887186349d035cc68f6e78513e2fac18
[#81968]: https://github.com/stablyai/orca/commit/18d935ccd3500f1d701e2412464583c7673465ef
[#76152]: https://github.com/stablyai/orca/commit/01f87f3907490dfdff244b02d5389688e7420997
[#82748]: https://github.com/stablyai/orca/commit/be7b0276188ff90f823eb45add2bf8e0c4e12b50
[#80368]: https://github.com/stablyai/orca/commit/d73b848a6642f8ec024e85145c7b79697130b615
[#81667]: https://github.com/stablyai/orca/commit/f49a1a171b0d4f5bcce0e836fd7efa6ad9ec47db
[#84250]: https://github.com/stablyai/orca/commit/cbf849b0eecd84f28940672ae3adcad7e0586dc4
[#76506]: https://github.com/stablyai/orca/commit/ed4396fb2fc3b0b26759468ecbdff33759de1bd8
[#76535]: https://github.com/stablyai/orca/commit/5bc4d666fe21a700f846fbe47e7ec2374832bcec
[#78885]: https://github.com/stablyai/orca/commit/3416d6a4b965e20114bf9774aea9776fc7b94378
[#77087]: https://github.com/stablyai/orca/commit/098ecbdea7110e7197e72c19b7079d805c1f172c
[#79012]: https://github.com/stablyai/orca/commit/e8a070526172878490a409a504b54513d9087bcd
[#80399]: https://github.com/stablyai/orca/commit/dc2457802edde150460a9535aaa5ec9239641900
[#83714]: https://github.com/stablyai/orca/commit/1f9a60fe0fe439e72f27c4bcd96761e3ff07fa7b
[#73666]: https://github.com/stablyai/orca/commit/67be605f8c2c44fe2a9c8d5f2764b6d3beae311a
[#79805]: https://github.com/stablyai/orca/commit/20dca08c15754b4b28a3f19476f702edf72a41c6
[#82635]: https://github.com/stablyai/orca/commit/acb9e884c573e41f1d1c111817a4db89025fd5ec
[#81647]: https://github.com/stablyai/orca/commit/33b4253f5537f63e6e12c4051eff37f1aa520d06
[#79391]: https://github.com/stablyai/orca/commit/1ae0ccb07a19352abe468b8e77bc79e2185e9376
[#77401]: https://github.com/stablyai/orca/commit/5fe2f7d74de9e41b8abf3593dfde1d2ed6b6b776
[#79347]: https://github.com/stablyai/orca/commit/ba346afa24e47d72d0a4538d7c701905144ff222
[#76833]: https://github.com/stablyai/orca/commit/008ab050bb644a595c5daccd8e93e4e3a3dcbd8a
[#76848]: https://github.com/stablyai/orca/commit/ea75e6d52a7f9ca7e4a0e4cdd629572178e408eb
[#48076]: https://github.com/stablyai/orca/commit/8f8845164fb4fc3572af0d6e731af819f51acfe1
[#80647]: https://github.com/stablyai/orca/commit/68cbed3e6ac54010744e405d0b2dbd11b56fa18a
[#80707]: https://github.com/stablyai/orca/commit/aa1bebe175e7b4c24108420eea3b44c5342d1134
[#76588]: https://github.com/stablyai/orca/commit/ed2262c7fdcb809a3a66eb1025a87547c2d2bf80
[#81849]: https://github.com/stablyai/orca/commit/fdc6038fd37c126ced8f3cf91ae8bcbf7f4a105c
[#83546]: https://github.com/stablyai/orca/commit/642ae18f2bd250c5efd5325e741a3c824e72f371
[#84554]: https://github.com/stablyai/orca/commit/7cdd9e657085a3a3b9efe5be38bbd913bc7f6a3e
[#81904]: https://github.com/stablyai/orca/commit/7263935c610aae5d8934ab42fd03c0514269a1a7
