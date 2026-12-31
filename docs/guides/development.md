# 开发与目录规范

从[源码开发](../../README.md#源码开发)安装依赖并启动应用。仓库根目录保留框架入口和工具自动识别的配置。新增业务文件先确定所属功能，再按职责放置。下文的路径均相对于仓库根目录。

## 桌面工作台

桌面从 `src/main.tsx` 启动。窗口、原生菜单、启动恢复与页面加载由 `src/chat/app/` 组织，业务代码放在 `src/chat/features/<功能名>/`。

| 任务 | 功能目录 |
| --- | --- |
| 智能体、会话、输入与消息展示 | `agents`、`chat`、`composer`、`transcript` |
| 自动化与编排 | `automations`、`orchestration` |
| 项目、侧栏、文件、编辑与预览 | `workspace`、`sidebar`、`files`、`editor`、`markdown` |
| 版本控制与协作 | `source-control`、`git-graph`、`github` |
| 终端、远程、资源与设置 | `terminal`、`remote`、`resources`、`settings` |

例如，Git 图谱的[分析视图](../../src/chat/features/git-graph/components/git-graph-analysis.tsx)和[计算逻辑](../../src/chat/features/git-graph/lib/git-graph-analysis.ts)属于同一功能。页面、组件和 JSX 渲染放在 `components/`，Hooks、类型、计算、数据处理和 Worker 放在 `lib/`。逻辑层不从组件导入工具函数。小型独立模块按需要建目录。

跨功能复用的组件和逻辑放进 `src/chat/shared/{components,lib}/`，单个功能专用代码留在原功能内。前端路径使用小写短横线，React 组件导出使用 PascalCase。优先直接引用文件；移动时同时检查动态导入、Worker、资源 URL、构建清单和测试夹具。保留框架、第三方与生成文件的命名。

## 入口与维护源

| 范围 | 约定 |
| --- | --- |
| 桌面状态与服务 | `src/chat/store.tsx` 维护状态。`@/mygo` 解析到 `src/chat/service.ts`；直接使用原生绑定的代码保留原有引用。用 `pnpm generate` 更新 `src/mygo.ts`。 |
| 插件宿主 | `src/chat/plugins/` 保留 `client.ts`、`model.ts`、`center.tsx`、`panel.tsx`、`runtime.tsx`；实现按 `market`、`appearance`、`chat`、`panels`、`workspace` 归类。 |
| 手机网页 | `src/chat/mobile/` 保留独立 HTML、启动入口和工作台。实现按 `connection`、`chat`、`files`、`git`、`tasks`、`terminal`、`shared` 归类。共享源码使用手机构建可解析的相对路径。 |
| 公共 UI | 在 [packages/work-ui](../../packages/work-ui/README.md) 修改同源控件，运行 `pnpm ui:sync` 和 `pnpm ui:check`。`src/chat/ui/` 同时包含宿主手写控件和生成入口，勿手改生成文件。保留 SDK 的组件、离线资源与许可，按[插件指南](work-plugin.md)更新。 |
| Go 后端 | `internal/backend/` 保留同一包内的实现与测试，文件名用小写下划线，保留平台后缀及构建标签。嵌入数据、提示词、脚本分别放在 `assets/data/`、`assets/prompts/`、`assets/scripts/`。移动时检查 `go:embed` 和跨语言引用。 |
| 工程工具 | `scripts/{build,check,host,perf,release}/` 分别放构建、检查、主机安装、性能和发布工具。优先调用根 `package.json` 中的命令。 |

## 测试与本地产物

单测按功能放入 `tests/unit/<功能名>/*.test.mts` 或 `*.test.mjs`，浏览器用例放入 `tests/browser/<功能名>/*.test.mjs`。复用的浏览器辅助代码放在 `tests/browser/support/`，数据夹具放在 `tests/fixtures/`。辅助代码与夹具不作为独立用例执行。Go 集成测试放在 `tests/go/`。

```sh
pnpm typecheck
pnpm lint
pnpm ui:check
pnpm test:unit
pnpm plugin:pack
go test ./...

# 浏览器测试读取生产构建。首次运行需安装浏览器。
pnpm exec playwright install chromium webkit
pnpm build:web
pnpm build:mobile
pnpm build:homepage
pnpm test:browser

# 按目录列出用例，或按文件路径执行
pnpm test:unit --list git-graph
pnpm test:browser app/recovery.test.mjs

# 仅复查桌面页面加载失败时的局部重试
node --test --test-name-pattern '重试' tests/browser/app/recovery.test.mjs
```

构建和发布遵循 [work-release](../../.agents/skills/work-release/SKILL.md)。生产构建写入 `dist/` 或 `build/`，报告与采样写入 `reports/`，新 UI 截图写入 `reports/ui/`。历史完整截图只保存在迁移机器的 `reports/ui-audit/`；维护审计文档时，挑选必要样例放进 `docs/assets/ui/`。文档按[导航](../README.md)归类，新文档同步补上链接。

项目专用技能随仓库维护。需要 Apple Design 或 shadcn 技能时运行 `pnpm skills:restore`；已有本地修改保留。常规开发、构建和测试无需恢复外部技能。本地配置参考 `.env.example`，实际 `.env` 不提交。
