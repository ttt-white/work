# Work 项目目录统一与 Git 精简计划（深度扫描版）

目标是让同一功能的视图、逻辑和测试可以相互定位，同时让新检出只依赖源码、锁文件、必要资源和受控的生成快照。日常新增代码遵循[开发与目录规范](../guides/development.md)和 [Agents.md](../../Agents.md)。

## 迁移基线与范围

以原提交 `d756ecf` 和实施时的工作树为基线。原来 Git 跟踪 1,876 个文件，另有 70 个非忽略的新文件。按实际文件而非早期估算生成 873 条旧路径到新路径的映射，检查目标冲突及大小写冲突。映射包括转为本地报告的文件，不等于 Git 删除数量。

| 原位置 | 新位置 | 处理范围 |
| --- | --- | --- |
| `src/chat/components/`、`src/chat/lib/` | `src/chat/app/`、`features/`、`shared/` 和插件工作区 | 449 个，含新增文件、终端解析器和许可证 |
| `src/chat/plugins/` 根层 | `market/`、`appearance/`、`chat/`、`panels/`、`workspace/` | 迁移 75 个实现，保留 5 个入口，接收 `plugin-panes.ts` |
| `src/chat/mobile/` 根层 | `connection/`、`chat/`、`files/`、`git/`、`tasks/`、`terminal/`、`shared/` | 迁移 33 个实现，保留 6 个入口和配置 |
| `internal/backend/` 和 `tests/go/` | 保留原包，嵌入资源移至 `internal/backend/assets/{data,prompts,scripts}/` | 8 个 Go 文件、3 个图谱测试更名，11 个资源迁移 |
| `scripts/` 根层与 Go 工具 | `scripts/build/`、`scripts/check/` | 22 个文件，保留 `host/`、`perf/`、`release/` 独立职责 |
| `tests/`、`tests/browser/` 根层用例 | `tests/unit/<功能>/`、`tests/browser/<功能>/` | 87 个单测文件和 58 个浏览器测试文件；夹具与辅助模块不参与发现 |
| 文档与历史审计 | [文档导航](../README.md)下的指南、计划、复查、归档、示例图及本地报告 | 127 个文件，含 105 份原始审计材料 |

## 实施顺序与依赖边界

1. **建立基线。** 备份工作树、Git 清单与文件摘要，记录类型检查、Lint 和 428 个单测的结果。对照模块引用、动态导入、Worker 与 Vite 清单，保留 `@/mygo` 的服务适配语义和直接引用生成绑定的语义。
2. **整理工程与资源。** 先将测试所需对比度工具及 MIT 许可放入 `tests/browser/support/`，再独立验证外部技能恢复。同步嵌入声明、打包脚本、部署模板、性能采集、构建监听、CI 和文档引用。
3. **分批移动前端。** 每一批都执行类型检查和单测。功能内 JSX 放 `components/`，Hooks、计算、类型和数据处理放 `lib/`。入口和第三方结构例外见[开发指南](../guides/development.md)。
4. **迁移测试并验收。** 用 `pnpm test:unit --list`、`pnpm test:browser --list` 逐项核对文件，再验证测试、生产构建和安装包。临时索引导出拟提交的文件，在不带本地环境配置、外部技能或报告的目录中按锁文件安装依赖。

| 批次 | 内容 | 必须保留的行为 |
| --- | --- | --- |
| 1 | `app`、`shared` 和公共依赖 | 共享 `cachedModule` 只负责缓存和失败后重试；设置和插件中心加载实例由应用层创建 |
| 2 | `git-graph`、`github`、`source-control`、`resources` | 区分同名视图和逻辑；提示词从新的后端资源目录读取 |
| 3 | `files`、`editor`、`markdown`、`terminal` | 保留 PDF 字体、CMap、WASM、Worker 和整个 `terminal-links/` |
| 4 | `agents`、`automations`、`orchestration`、`settings`、`remote` | 统一 `agent-icon.tsx`，更换安装清单路径及编排的验收命令 |
| 5 | `workspace`、`sidebar`、`chat`、`composer`、`transcript` | 共享一个聊天扩展 Context；听写和编辑器从 `prompt-document.ts` 读取文本 |
| 6 | 插件宿主与手机网页 | 保留懒加载、手机独立 Vite 根目录、相对导入和 WASM 构建方式 |

## Git 取舍与恢复

- 原跟踪文件中 217 个改为仅本地保留，包含 183 个外部技能文件、1 份 `.env` 和 33 份未选入文档的审计材料。原有本地文件和 Git 历史保留。配置模板为 [环境示例](../../.env.example)。
- [恢复脚本](../../.agents/restore-skills.mjs)固定两个技能的清理前提交和 Git 树，逐文件校验内容。运行 `pnpm skills:restore` 只补缺失目录，已有目录保持原样。浅检出缺少提交时先按脚本提示获取快照。Apple 上游版本另见 [skills-lock.json](../../skills-lock.json)。安装、构建、CI 均不依赖可选技能。
- 保留项目规则、`mygo-skills`、`work-release` 和 SDK 内嵌的 `work-plugin-ui`，保留团队编辑器配置、锁文件、应用资源、许可证、部署模板、必要夹具、MyGo 绑定以及 SDK 离线界面和组件快照。
- 105 份历史审计材料完整备份到本机 `reports/ui-audit/`。文档保留 3 份审计正文和 34 张示例图，其中包括[交互索引](../reviews/ui-audit/interaction.md)的 12 张截图。新截图写入 `reports/ui/`。桌面 Web 中间产物写入 `dist/`，安装包、手机网页、官网和 SDK 写入 `build/`，不提交本地报告、缓存、日志或依赖。

## 验收与后续工作

对照更名映射检查 Go 编译清单与资源摘要，三个目标均与迁移前一致。Linux 仅检查兼容性。实际安装包按 [work-release](../../.agents/skills/work-release/SKILL.md) 验证，不发布。

| 目标 | 实现文件 | 测试文件 | 嵌入资源 |
| --- | ---: | ---: | ---: |
| macOS ARM64 | 222 | 70 | 11 |
| Windows x64 | 219 | 70 | 10 |
| Linux x64 | 223 | 68 | 10 |

### 迁移快照验收记录

- [x] 迁移前后按文件核对，没有目标重名和大小写冲突。解析 `src/` 和 `tests/` 中的项目内依赖，静态引用 3,219 处、类型引用 481 处、动态导入 101 处、资源 URL 9 处。没有未解析的本地引用或静态值导入环。差异集中在缓存、输入文本和测试支持模块。
- [x] `pnpm typecheck`、`pnpm lint`、`pnpm ui:check`、`pnpm plugin:check-contracts`、`pnpm plugin:typecheck`、`pnpm plugin:test`、`CGO_ENABLED=0 go test ./...` 和 428 个前端单测通过。Lint 仍有既有警告。SDK 离线快照用 `pnpm plugin:pack` 刷新后验证。
- [x] 分组执行 58 个浏览器测试文件，含重跑和 Chromium 补测，632 项通过。设置、插件、终端和文件编辑器加载失败后均能局部重试。3 项外部插件预览用例跳过：本地报告缺少当前 Work 的 DOCX、XLSX、PNG 编辑器插件。原有 Orca 版本不能替代。测试未向文档目录写入截图。
- [x] 验证两个外部技能的缺失恢复、校验失败处理和重跑保护；用无外部技能和 `.env` 的独立源码快照完成锁定安装、桌面 Web、手机网页、官网和默认两种安装包的构建。对照 Git 忽略策略及原文件摘要，217 份取消跟踪的文件均有本地副本。

| 0.3.7 本地审计文件 | 字节 | 较 0.3.6 正式版（字节） |
| --- | ---: | ---: |
| `work-0.3.7-arm64.dmg` | 17,877,504 | −93,184 |
| `work-setup-0.3.7-amd64.exe` | 15,384,423 | −3,633,639 |
| `work-0.3.7-darwin-arm64.tar.gz` | **21,675,637** | −60,959 |
| `work-0.3.7-windows-amd64.tar.gz` | **23,192,026** | +51,612 |

两份离线更新归档均超过 20,000,000 字节，主要占用是主程序、前端、CLI 和 SQLite。DMG 已挂载检查，Windows 安装程序已解包检查，两端核对前端 746 项文件和资源白名单。macOS 使用本地临时签名，未公证；Windows 未做真机安装。更新归档用于离线内容检查，未执行正式签名、发布或线上更新。

上述验证以目录迁移快照为准，不覆盖快照后并行开发的插件协议与后端变更。本机 `reports/repository-cleanup/` 保存逐文件映射、保留与取消跟踪清单、依赖核对及安装包审计结果。

### 后续独立重构

本次保留 `store.tsx` 的实现和接口，仅调整导入。后续按公共类型与常量、持久化与偏好、布局与标签、会话与草稿、终端与插件及编辑器状态、React Context 与订阅的顺序分拆。每一步先验证消费者接口和恢复行为。

Go 暂不跨包迁移。后续先评估 `internal/workspacefs/` 的文件身份、移动和恢复，再评估 `internal/schedule/` 的时间规则与调度计算。用跨平台文件测试和时间边界测试验证拆分，保持 MyGo 服务接收者和 RPC 接口稳定。
