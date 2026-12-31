# 桌面端轻量操作 Popover 改造计划

## 目标与确认规则

将轻量输入、选择和局部可逆设置统一为锚定入口的非模态 Popover。危险确认、权限审批、复杂编辑、大型浏览和预览继续使用原有模态界面。

- 首轮覆盖桌面应用与桌面宿主提供的插件入口；移动端和插件 SDK 只登记。
- 点击外部、按 Esc、取消均直接关闭并丢弃未提交输入，不保留草稿、不追加放弃确认。
- 即时保存的开关继续即时生效，关闭不回滚已保存设置。
- 可取消的读取在关闭时取消；写入提交和原生目录选择器打开期间阻止重复提交与被动关闭。
- 业务失败保留当前输入供重试，成功后执行原有业务副作用。

## 扫描记录

扫描桌面组件、宿主插件、移动端的 Dialog、AlertDialog、Sheet、FormDialog，并检查手写模态层、原生 confirm 和懒加载失败兜底。

| 区域         | 业务文件 | 浮层容器声明 |
| ------------ | -------: | -----------: |
| 桌面组件     |       49 |           60 |
| 桌面宿主插件 |        8 |           10 |
| 移动端       |       10 |           14 |
| 合计         |       67 |           84 |

以上为改造前静态快照，排除 UI 基础封装；共用容器包含多个操作，不等于需要迁移的功能数。

## 迁移清单与实施顺序

| 阶段 | 场景 | 实现位置 | 分流边界 |
| --- | --- | --- | --- |
| 基线 | 新建工作树 | [worktree-popover.tsx](../../src/chat/features/workspace/components/worktree-popover.tsx) | 复用通用能力，保留工作树专用标记；删除仍为确认框 |
| P0 | 新建分组、重命名分组、工作区详情 | [sidebar-dialogs.tsx](../../src/chat/features/sidebar/components/sidebar-dialogs.tsx) | 名称和备注使用 Popover；删除项目与分组保留确认框 |
| P0 | 重命名话题 | Work Bot 插件（已迁出） | 从删除话题与助手的共用 Dialog 中拆出 |
| P0 | 更改基础引用 | [source-control-branch.tsx](../../src/chat/features/source-control/components/source-control-branch.tsx) | 沿用分支搜索和 changeBase |
| P0 | Markdown 模板选择 | [markdown-template-picker.tsx](../../src/chat/features/markdown/components/markdown-template-picker.tsx) | 无模板仍直接创建空白文档；创建失败留在原处重试 |
| P1 | 打开远程项目 | [add-project-menu.tsx](../../src/chat/features/workspace/components/add-project-menu.tsx) | 最近项目、主机绝对路径和错误重试使用 Popover |
| P1 | 项目接入 | [project-admission-dialog.tsx](../../src/chat/features/workspace/components/project-admission-dialog.tsx) | 创建、单普通目录确认、直接添加的进度与重试改 Popover；克隆与嵌套仓库批量选择保留 Dialog |
| P1 | 资源管理器添加项目/作为文件夹打开 | [explorer-menu.tsx](../../src/chat/features/files/components/explorer-menu.tsx) | 保留路径检查及明确提交按钮 |
| P1 | 非 Work 工作树可见性 | [worktree-visibility.tsx](../../src/chat/features/workspace/components/worktree-visibility.tsx) | 列表、开关及来源目录输入使用 Popover；即时保存语义不变 |
| P1 | 会话交接 | [session-handoff-dialog.tsx](../../src/chat/features/chat/components/session-handoff-dialog.tsx) | 显式开始会话，保留完整记录校验和取消读取 |
| P1 | 插件新文件路径 | [plugins/document.tsx](../../src/chat/plugins/workspace/document.tsx) | 仅路径输入迁移；创建审批、完整编辑器和放弃编辑确认保留 Dialog |

交付顺序：通用能力及错误兜底 → P0 → P1 → 非桌面登记与回归。

## 实施结果

以上基线、P0 与 P1 操作均已完成迁移。菜单和快捷键入口透传通用锚点，插件新文件从资源管理器所属行捕获位置；远程项目入口沿用原按钮触发语义。普通目录检查前后保持同一个 Popover，项目接入按创建/单目录与克隆/嵌套仓库分流。

共用浮层处理输入优先聚焦、重命名原值选中、外部点击保留新焦点、Esc/取消返回入口、忙碌保护和输入法按键保护。Markdown 创建失败保留选择器供重试，会话交接关闭时取消完整记录读取；即时保存的可见性设置继续生效。

模块加载失败沿用各操作的 Popover 或 Dialog；工作区看板错误留在原面板内部。新增 [action-popovers.test.mjs](../../tests/browser/shared/action-popovers.test.mjs)，并扩展恢复、工作区菜单、远程项目、Bots、会话交接及插件浏览器回归。

## 共用能力与接口

- [ActionPopover](../../src/chat/shared/components/action-popover.tsx) 组合现有 Popover，不增加依赖。非模态、无全屏遮罩；表单默认 360px，列表与备注默认 440px；视口边缘留 8px，自动翻转和内部滚动。
- [锚点工具](../../src/chat/shared/lib/action-popover.ts) 记录触发元素及 DOMRect。菜单使用所属行/按钮，快捷键使用当前窗格工具栏；在菜单卸载、原生目录选择和异步操作之前捕获，元素卸载后使用缓存位置。
- 打开优先聚焦输入，其次选择器/按钮；重命名选中原值。Esc、取消返回入口焦点；外部点击保留新焦点。中文输入法的 Enter/Esc 不触发业务提交或关闭。
- [retryableAction](../../src/chat/shared/components/retryable-lazy.tsx) 按操作选择 Popover 或 Dialog 错误壳。侧栏、工作树菜单、模板、项目接入、会话交接、插件文档均保持成功和失败时一致的交互形态。
- 工作区看板加载失败在原面板内提供关闭和重试；更新看板的外部点击判断以识别统一浮层标记。
- 仅调整前端内部锚点类型与状态传递，不修改 Go API、生成绑定、插件 SDK 协议或全局 Dialog 基础组件。

## 保留项与后续登记

| 分类 | 结论 |
| --- | --- |
| 危险确认 | 删除项目/分组/工作树/话题/助手/快捷命令/日志、丢弃 Git 变更、覆盖磁盘、停止运行、退出未保存编辑、聊天回溯保留模态确认 |
| 权限与安全 | 插件审批、关联项目目录权限、网页/桌面操作审阅、远程配对/授权/撤销/关闭共享、笔记本信任、外部链接确认保留 |
| 复杂编辑 | 自动化、编排、多步骤任务、协作卡片、定时跟进、快捷命令、插件完整编辑器保留 |
| 复杂 Git | 高级 Git 管理、批量分支/标签删除、合并 PR、AI 发送预览、提交修复、提交生成配置保留 |
| 大型浏览/预览 | 全局跳转、历史会话、PR 浏览、资源清理、草稿恢复、用量中心、文件/差异/媒体预览、二维码放大保留 |
| 桌面原生确认 | remote-settings.tsx 的设备控制授权使用 window.confirm，登记保留安全确认语义 |
| 移动端 | 10 个业务文件、14 处容器声明；Sheet 使用原生 dialog.showModal，首轮不修改 |
| 插件 SDK | dialog.tsx、sheet.tsx、popover.tsx 为基础组件，不计为待替换业务问题；宿主模型选择 Popover 作为已有参考 |

移动端原生确认登记：chat.tsx 2 处、commit.tsx 1 处、files.tsx 2 处、main.tsx 1 处、pair.tsx 1 处、runs.tsx 2 处、terminal.tsx 2 处、workbench.tsx 1 处，合计 8 个文件、12 处。

## 验收

- 每类迁移入口验证定位、保存、关闭和重新打开，使用 data-action-popover 与遮罩缺席判断，不能只检查 role=dialog。
- 覆盖鼠标、右键、快捷键、菜单卸载、异步读取后的定位及原入口卸载后的缓存位置。
- 验证外部点击/Esc/取消丢弃未提交输入，重新打开读取已保存值；外部点击不抢焦点。
- 验证输入法、嵌套选择器、原生目录选择、重复提交保护、失败重试、取消读取。
- 成对验证重命名与删除、新建路径与权限审批，避免混合容器误降级。
- 注入模块加载失败，检查菜单/Popover/面板不退回模态界面；覆盖窄/矮窗口、浅深主题及 WebKit/Chromium。
- 执行 pnpm typecheck、pnpm lint、pnpm build:web，以及对应浏览器回归。并行改动导致的失败单独记录。

## 实际验证记录

| 检查 | 结果 | 覆盖范围 |
| --- | --- | --- |
| pnpm typecheck | 通过 | 前端类型检查 |
| pnpm lint | 通过 | 无错误，仍有现有 React Compiler 等警告 |
| pnpm build:web | 通过 | 完整前端构建，仍有大分块提示 |
| WebKit 主回归 | 66 / 66 通过 | action-popovers、workspace-menus、recovery、source-control、git-settings、markdown-document、remote |
| WebKit 补充回归 | 6 / 6 通过 | 话题重命名/删除、插件新文件与完整编辑器、交接焦点/嵌套选择器/取消读取/加载失败重试 |
| Chromium 回归 | 20 / 20 通过 | 全部新增轻量操作用例，以及插件、Bots、远程入口、交接和关键加载失败场景 |
| 格式与差异检查 | 通过 | 本次相关文件的 Prettier 检查及 git diff --check |

回归基于已构建的 dist 和内存桌面服务，覆盖草稿丢弃、失败输入保留、焦点恢复、无模态遮罩、输入法按键、目录选择期间保护、窄/矮窗口及浅深主题。加载失败场景通过拦截模块资源注入。

原生目录选择器状态和输入法事件通过模拟覆盖；真实 MyGo 宿主中的系统目录选择器与中文输入法候选窗口仍需实机验收。
