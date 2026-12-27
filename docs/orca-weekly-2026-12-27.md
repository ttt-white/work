# Orca 近一周提交总结

**2026 年 12 月 20 日 04:37 至 12 月 27 日 04:37**（北京时间） · [stablyai/orca 主线快照](https://github.com/stablyai/orca/tree/2590e400bb659fceff585bdc95d2f163f3668ac0) · [完整提交索引](./orca-commits-2026-12-27.md)

本周 `main` 分支有 **5,476 条提交**，比前 7 天增加 **84.8%**。修复与性能优化合计 **4,550 条，占 83.1%**。从提交内容看，团队集中处理了三类问题。

- **任务中断后如何继续？** 协调者重启后能找回待答问题，聊天切换账号时保留已分配任务，旧任务迟到的报告也不会覆盖重试结果。
- **手机、桌面和 Bot 如何交接？** 手机上可以看文件差异、直接回答 Bot 提问。桌面上可以提交 GitHub PR 审查，也能把 Issue 或 PR 交给 Bot 处理。
- **切换工作环境时能保留什么？** 跨窗口移动时保留草稿，WSL 迁移后可找回标签页，远程终端退出前会补发末尾输出。

## 本周与前 7 天对比

| 提交类型        |  本周 | 占本周 | 前 7 天 |   增减 |
| --------------- | ----: | -----: | ------: | -----: |
| 修复 `fix`      | 3,982 |  72.7% |   2,059 | +1,923 |
| 性能优化 `perf` |   568 |  10.4% |     315 |   +253 |
| 新增功能 `feat` |   238 |   4.3% |     151 |    +87 |
| 重构 `refactor` |   170 |   3.1% |       9 |   +161 |
| 其他            |   518 |   9.5% |     430 |    +88 |
| **合计**        | 5,476 | 100.0% |   2,964 | +2,512 |

修复类提交比前 7 天多 **1,923 条，占总增量的 76.6%**。12 月 24 日至 26 日合计 3,548 条，占全周 64.8%。12 月 26 日最活跃，当天 1,275 条提交中有 1,033 条标为 `fix`。

按标题中的模块名统计，提交最多的五个模块是 `mobile`（402）、`i18n`（371）、`bots`（292）、`terminal`（227）和 `native-chat`（217）。其中 `i18n` 有 370 条标为修复，包含大量翻译和术语校正。**修复提交数不能直接当作独立缺陷数。**

## 主要改动

### 多智能体编排与会话恢复

`orchestration` 模块有 134 条提交，其中 116 条是修复。几项改动直接影响任务能否正确接续。

- 用 `orca orchestration inbox --pending-questions` 可列出**待答问题**，包括已读但未回复的问题和配对主机上智能体的提问。重启时，系统也会根据已记录的答复关闭残留审批卡片。[#80386] [#81968]
- 任务**仍在等待决策时，重试不能启动**。远程启动超时后，客户端向原配对主机核实状态。旧任务迟到的报告不会覆盖后续重试已记录的失败。[#76152] [#74813] [#82748]
- 终端里还有**未发送的草稿**时，编排消息会继续等待。聊天达到用量限制后，可以换账号继续，已分配的任务随会话保留。[#82598] [#76833] [#76848]
- 桌面聊天会显示智能体**正在使用的工具和模型**。展开 Claude 工作流可以查看阶段、参与者及子智能体的只读会话。[#80368] [#80399] [#83714]

### 移动端、Bot 与外部消息

- 手机聊天新增可折叠的**文件变更卡片**，点开编辑步骤即可查看或复制差异。回复 Bot 提问时，问题答案和普通聊天各自保留草稿。[#76506] [#76535] [#79391]
- 桌面侧栏和手机首页都可**置顶 Bot、群聊及文件夹**，置顶顺序保存在各自设备上。桌面侧栏还会标出等待用户决定的数量。[#81647] [#81648] [#81922]
- 手机**跨主机提及 Bot** 的首版于 12 月 22 日回退，次日改用共享数据和并发限制重新实现。飞书／Lark 私聊里的每个话题也有了独立会话。[#76222] [#76447] [#77401] [#79347]

### Git、终端与编辑器

- 可以**直接在 PR 页面提交审查**，选择评论、批准或要求修改。审查绑定页面加载时的提交。任务仓库在提交和推送前会复核分支、HEAD 和暂存内容。用户还可以将 GitHub Issue 或 PR 发给可用的 Bot，开启新会话。[#79805] [#77191] [#82635]
- 在同一窗口的标签间**拖动运行中的终端分栏**时，聊天和草稿随之移动。`Cmd/Ctrl + Shift + T` 可以重开刚关闭的聊天。休眠后恢复的终端继续使用工作区自己的命令历史。[#77087] [#78885] [#79012]
- 远程终端退出前先处理排队的输出，并**补发缓冲区溢出时遗漏的末尾内容**。[#84037] [#84249]
- 跨窗口移动标签或另一台桌面关闭共享标签时，编辑器会**保留未保存文本**。长 Markdown 文件打开和退出时的卡顿也得到处理。[#81667] [#84250] [#83947]

### WSL 项目迁移与运行时

- 12 月 25 日，因未保存的编辑可能丢失，Orca **暂停了 WSL 项目自动迁移，并于当天恢复**。后续增加旧迁移遗留草稿的找回入口，并恢复未随项目迁走的工作区标签页。[#81182] [#78106] [#81756] [#82893]
- 截至统计结束，WSL 项目自动迁移的默认比例为 **100%**，旧桥接方式转离线为 **50%**，迁移后清理本地留存记录为 **0%**。实际启用还受策略限制。[查看 WSL 配置](https://github.com/stablyai/orca/blob/2590e400bb659fceff585bdc95d2f163f3668ac0/src/shared/wsl-move/wsl-move-rollout-stage.ts)
- **Bun AOT v2** 的稳定策略中，macOS、Linux 和 Windows 的比例均设为 100%，终端守护进程等辅助程序另有开关。Linux 主机服务异常时可以退回 Node，WSL 2 也保留 Node 后备路径。[主策略](https://github.com/stablyai/orca/blob/2590e400bb659fceff585bdc95d2f163f3668ac0/config/bun-aot-policy/v2/stable.json) · [辅助进程策略](https://github.com/stablyai/orca/blob/2590e400bb659fceff585bdc95d2f163f3668ac0/config/bun-aot-policy/staged-helpers/stable.json) · [#78999] [#84630]

### 其他值得关注的变化

| 领域 | 变化 | 代表提交 |
| --- | --- | --- |
| 智能体接入 | 通过 ACP 接入 Muse Code 原生聊天和 Bot。提示词建议需要主动开启 | [#48076] [#79255] |
| 模拟器 | 支持在 iOS 模拟器安装和启动应用，Android 面板补齐系统按键。CLI 可按标签点击元素或等待元素出现 | [#80647] [#80707] [#80714] |
| 中文体验 | 补齐简体中文聊天、终端和手机界面文案，听写支持繁体中文输出 | [#81528] [#78288] [#73666] |
| 性能 | 手机减少加载 Bot 列表所需的网络往返，编排收件箱移到后台线程读取，打开远程终端时减少慢请求造成的等待 | [#82050] [#79396] [#80241] |
| 工程结构 | 拆分运行时服务和编排数据库，将界面状态逻辑移出组件。xterm 源码纳入仓库直接构建 | [#83161] [#82729] [#82956] [#83046] |

## 未开放、已回退的变化与测试清理

- 登录页面和账号下的电脑列表已合入，**手机账号登录仍未向正式构建开放**。生产构建中两个服务地址均为 `null`。[#76588] [#81849] · [查看开关](https://github.com/stablyai/orca/blob/2590e400bb659fceff585bdc95d2f163f3668ac0/mobile/src/account/sign-in-service-url.ts)
- **终端批量输出优化于 12 月 26 日当天回退**，原因是 macOS 终端窗口在输出结束后仍会持续占用额外内存。[#83546] [#84554]
- 12 月 25 日**一次测试清理就删除了 1,147,848 行**。本周还进行了多次大规模文件重组，全周删行量无法直接反映产品功能的变化。[#81904] [#81804] [#82956]

## 每日提交

点击日期可查看当天的原始提交标题、时间和 SHA。首尾两天只覆盖统计时段内的部分时间。

| 日期 | 合计 | 修复 | 性能 | 新功能 | 重构 | 其他 | 当日代表改动 |
| --- | --: | --: | --: | --: | --: | --: | --- |
| [12/20](./orca-commits-2026-12-27.md#2026-12-20) | 320 | 151 | 102 | 15 | 3 | 49 | 终端链接悬浮预览、CI 并行构建 |
| [12/21](./orca-commits-2026-12-27.md#2026-12-21) | 419 | 302 | 64 | 14 | 1 | 38 | Bot 事项搜索、飞书聊天命令行 |
| [12/22](./orca-commits-2026-12-27.md#2026-12-22) | 423 | 248 | 47 | 40 | 2 | 86 | 手机文件变更卡片、智能体 CLI 自动更新 |
| [12/23](./orca-commits-2026-12-27.md#2026-12-23) | 558 | 371 | 72 | 36 | 1 | 78 | 跨标签拖动终端、重开已关闭的聊天 |
| [12/24](./orca-commits-2026-12-27.md#2026-12-24) | 1,107 | 866 | 62 | 55 | 49 | 75 | 提交 PR 审查、手机直接答复 Bot |
| [12/25](./orca-commits-2026-12-27.md#2026-12-25) | 1,166 | 828 | 136 | 47 | 57 | 98 | 工作流进度、模拟器控制、集中清理测试 |
| [12/26](./orca-commits-2026-12-27.md#2026-12-26) | 1,275 | 1,033 | 79 | 27 | 50 | 86 | WSL 草稿找回、换账号续聊、终端退出补发输出 |
| [12/27](./orca-commits-2026-12-27.md#2026-12-27) | 208 | 183 | 6 | 4 | 7 | 8 | 将 GitHub Issue 或 PR 交给 Bot |

## 数据来源与口径

- 取自 [stablyai/orca](https://github.com/stablyai/orca) 默认分支 `main` 的第一父链，以 Git 提交时间（committer date）为准。北京时间 2026-12-20 04:37:21 至 2026-12-27 04:37:21 共 168 小时。对比区间从 12 月 13 日同一时刻开始。
- 起点前最后一个提交为 [`74bc35c45f9`](https://github.com/stablyai/orca/commit/74bc35c45f967c69b4ed06d87caddb7aaa4a4428)，区间内最后一个为 [`2590e400bb6`](https://github.com/stablyai/orca/commit/2590e400bb659fceff585bdc95d2f163f3668ac0)。共 5,476 个不同提交，合并提交为 0。保留回退记录，仅统计已进入 Orca 主线的提交。
- 类型和模块按提交标题中的 `类型(模块)` 统计，每条只计一次。其他类型和无标准前缀的标题归入“其他”。正文中的编号链接指向对应提交，功能状态以截止时的源码和配置为准，未验证线上部署情况。

在 Orca 仓库中可用以下命令复核本周与前一周的总数。

```sh
git rev-list --first-parent --count 74bc35c45f9..2590e400bb6
git rev-list --first-parent --count cebc616ece1..74bc35c45f9
```

[#80386]: https://github.com/stablyai/orca/commit/6fbee8c9887186349d035cc68f6e78513e2fac18
[#81968]: https://github.com/stablyai/orca/commit/18d935ccd3500f1d701e2412464583c7673465ef
[#76152]: https://github.com/stablyai/orca/commit/01f87f3907490dfdff244b02d5389688e7420997
[#74813]: https://github.com/stablyai/orca/commit/43c6dff0dca968d82a369f040edd014b1c42fc10
[#82748]: https://github.com/stablyai/orca/commit/be7b0276188ff90f823eb45add2bf8e0c4e12b50
[#82598]: https://github.com/stablyai/orca/commit/a602fbe1e823688b30b4b2826f7cf1411d989364
[#76833]: https://github.com/stablyai/orca/commit/008ab050bb644a595c5daccd8e93e4e3a3dcbd8a
[#76848]: https://github.com/stablyai/orca/commit/ea75e6d52a7f9ca7e4a0e4cdd629572178e408eb
[#80368]: https://github.com/stablyai/orca/commit/d73b848a6642f8ec024e85145c7b79697130b615
[#80399]: https://github.com/stablyai/orca/commit/dc2457802edde150460a9535aaa5ec9239641900
[#83714]: https://github.com/stablyai/orca/commit/1f9a60fe0fe439e72f27c4bcd96761e3ff07fa7b
[#76506]: https://github.com/stablyai/orca/commit/ed4396fb2fc3b0b26759468ecbdff33759de1bd8
[#76535]: https://github.com/stablyai/orca/commit/5bc4d666fe21a700f846fbe47e7ec2374832bcec
[#79391]: https://github.com/stablyai/orca/commit/1ae0ccb07a19352abe468b8e77bc79e2185e9376
[#81647]: https://github.com/stablyai/orca/commit/33b4253f5537f63e6e12c4051eff37f1aa520d06
[#81648]: https://github.com/stablyai/orca/commit/e463efd55e4c047fea925d0b9a4d61caf65a65d3
[#81922]: https://github.com/stablyai/orca/commit/598394843c6afe8d1c7a50f59019875d380aad35
[#76222]: https://github.com/stablyai/orca/commit/804f04ca731c7aa2d270492ad0e9e693e6a98ce6
[#76447]: https://github.com/stablyai/orca/commit/ea1f67c62a6a2dc7299a541094ebd1b4e3507353
[#77401]: https://github.com/stablyai/orca/commit/5fe2f7d74de9e41b8abf3593dfde1d2ed6b6b776
[#79347]: https://github.com/stablyai/orca/commit/ba346afa24e47d72d0a4538d7c701905144ff222
[#79805]: https://github.com/stablyai/orca/commit/20dca08c15754b4b28a3f19476f702edf72a41c6
[#77191]: https://github.com/stablyai/orca/commit/b75eaeea1f472f1b1687e04b53a4de4c694914a0
[#82635]: https://github.com/stablyai/orca/commit/acb9e884c573e41f1d1c111817a4db89025fd5ec
[#77087]: https://github.com/stablyai/orca/commit/098ecbdea7110e7197e72c19b7079d805c1f172c
[#78885]: https://github.com/stablyai/orca/commit/3416d6a4b965e20114bf9774aea9776fc7b94378
[#79012]: https://github.com/stablyai/orca/commit/e8a070526172878490a409a504b54513d9087bcd
[#84037]: https://github.com/stablyai/orca/commit/703806de7252b76173a69a41317035b28d97962a
[#84249]: https://github.com/stablyai/orca/commit/f3ceff820fc8bc3ad94dd21eb8c009780908a146
[#81667]: https://github.com/stablyai/orca/commit/f49a1a171b0d4f5bcce0e836fd7efa6ad9ec47db
[#84250]: https://github.com/stablyai/orca/commit/cbf849b0eecd84f28940672ae3adcad7e0586dc4
[#83947]: https://github.com/stablyai/orca/commit/264f7e9fc772a2bd61a17dd752738562a82fabd9
[#81182]: https://github.com/stablyai/orca/commit/2abee9d932a2d9bc341b5e8f0002513f1f1376ff
[#78106]: https://github.com/stablyai/orca/commit/7b49e680e70ed315dfd8ee348625b373c10c0e67
[#81756]: https://github.com/stablyai/orca/commit/bec80fa345cd0583058aeacfdb4402df2bd70f9d
[#82893]: https://github.com/stablyai/orca/commit/08d14d6ca62cfc119d3025392b0d6cfbe9942473
[#78999]: https://github.com/stablyai/orca/commit/02f048c91857e7fb1b9b9745745de5db6cab877c
[#84630]: https://github.com/stablyai/orca/commit/43950d711519be0056a9ccb6c1c42ee57c5bcc2c
[#48076]: https://github.com/stablyai/orca/commit/8f8845164fb4fc3572af0d6e731af819f51acfe1
[#79255]: https://github.com/stablyai/orca/commit/f4c57f14e6579883e647b5dba7524ced81b8093a
[#80647]: https://github.com/stablyai/orca/commit/68cbed3e6ac54010744e405d0b2dbd11b56fa18a
[#80707]: https://github.com/stablyai/orca/commit/aa1bebe175e7b4c24108420eea3b44c5342d1134
[#80714]: https://github.com/stablyai/orca/commit/fd3d54d4220bda6000e361731f37f8d5692ec575
[#81528]: https://github.com/stablyai/orca/commit/ac94cfd90bbacbfe80c941861ea736af75384035
[#78288]: https://github.com/stablyai/orca/commit/1e8fd926669ae233c0fbb4a587301509832e3e30
[#73666]: https://github.com/stablyai/orca/commit/67be605f8c2c44fe2a9c8d5f2764b6d3beae311a
[#82050]: https://github.com/stablyai/orca/commit/cf462d3ca0082234848e045cecdefea08c78b370
[#79396]: https://github.com/stablyai/orca/commit/a1b55247b2354b2d712b147fe704207aa40ac293
[#80241]: https://github.com/stablyai/orca/commit/10bcef93858c43b131846f90a04f4e8eba90ad10
[#83161]: https://github.com/stablyai/orca/commit/afdefd8bdd29af0aa6b7be1329f979147355c0ec
[#82729]: https://github.com/stablyai/orca/commit/f8f0ab803611f5d430f5a5ece3f74242c90e44d6
[#82956]: https://github.com/stablyai/orca/commit/87531bbc89de2ce1189246c01962c6c5c2f660c3
[#83046]: https://github.com/stablyai/orca/commit/8f54476a269d40047e77f445e91fb80011b87d6f
[#76588]: https://github.com/stablyai/orca/commit/ed2262c7fdcb809a3a66eb1025a87547c2d2bf80
[#81849]: https://github.com/stablyai/orca/commit/fdc6038fd37c126ced8f3cf91ae8bcbf7f4a105c
[#83546]: https://github.com/stablyai/orca/commit/642ae18f2bd250c5efd5325e741a3c824e72f371
[#84554]: https://github.com/stablyai/orca/commit/7cdd9e657085a3a3b9efe5be38bbd913bc7f6a3e
[#81904]: https://github.com/stablyai/orca/commit/7263935c610aae5d8934ab42fd03c0514269a1a7
[#81804]: https://github.com/stablyai/orca/commit/3717cac37e05f36a605307f14255a66ef11d4989
