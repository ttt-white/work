# 全量 UI 统一与交互优化计划

日期：2026-12-30（Asia/Shanghai）。状态：已完成首轮公共 UI 实施、插件接入和隔离浏览器回归；全页面视觉收敛与原生实机验收仍按下列阶段推进。视觉方向沿用现有 Work 桌面风格。

目标是让主应用、插件及移动端采用一致的视觉语言、控件状态和操作反馈，并形成能持续同步的公共组件来源。各业务页面保留适合其任务的布局，触控端保留触控尺寸。

## 扫描范围与证据口径

宿主仓库为 /Users/tu/Desktop/应用/chat，扫描时 HEAD 为 afdbe847e6e149ed15e9612f4e889964c7049b50；插件仓库由现有 scripts/check/check-plugin-sdk.mjs 定位到 /Users/tu/Desktop/插件，HEAD 为 322734188126cc38db7d7de0dfdcee8f47f9ce3d。两个工作区均有已有未提交修改，因此本计划依据当前工作树，而非仅依据 HEAD。实施前须重新核对差异。

对下表 953 个 TS、TSX、CSS 文件进行了文件清单、静态模式和组件文件指纹扫描，合计 168,384 行，包含重复组件和辅助逻辑。另读取了配置、插件清单、规范、既有计划、关键 UI 源码及测试入口。这不是逐行人工审阅或全量运行验收。

| 范围                                 | 文件数 |   行数 | 主要入口                                     |
| ------------------------------------ | -----: | -----: | -------------------------------------------- |
| 桌面组件、基础 UI、全局样式          |    256 | 69,105 | src/chat 下的 app、features、shared、ui 和 src/styles |
| 宿主插件界面与桥接                   |     81 | 13,241 | src/chat/plugins                             |
| 独立移动端                           |     37 |  6,748 | src/chat/mobile                              |
| 官网 TS/CSS                          |      3 |  2,280 | homepage；另登记 index.html 入口             |
| 宿主内置插件 SDK UI                  |     30 |  2,197 | packages/plugin-sdk/ui                       |
| 外部 10 个业务插件与 SDK／随手记示例 |    546 | 74,813 | /Users/tu/Desktop/插件 下各 ui 目录          |

插件范围为钉钉助手、TAPD、工作日历、构建中心、知识库、Work Bot、接口测试、网页自动化测试、AI 测试助手、本机应用测试，以及 work-plugin 公共包／随手记示例。主题插件的清单和宿主应用链路也纳入范围；internal/plugins/official 是旧目录格式的离线测试夹具，不作为实际业务插件迁移。

另核对了 Go 侧 [窗口与原生菜单](../../internal/backend/app.go)、远程窗口入口，以及 [插件独立编辑窗口](../../internal/pluginwindow/protocol.go) 和 [断开后的草稿恢复界面](../../internal/pluginwindow/recovery.go)。这些 Go 文件不计入上述 TS／TSX／CSS 数量。原生标题栏、系统菜单、文件选择与恢复提示也要登记实机验收。

本次遵循项目 shadcn 技能、packages/plugin-sdk/AGENTS.md 及其 work-plugin-ui 技能；外部 Work Bot 另读取 work-messages 维护规范。没有访问真实业务账号、发送消息、调用模型、替换已安装插件或执行发布。

## 扫描阶段发现的问题与待实测项

下表保留实施前证据；当前处理状态见“首轮实施进度”，不能将原始失败当作当前结果。

文件指纹差异只用于定位分叉，不能直接当作功能缺陷数量；同名组件也可能含合理的宿主或沙箱适配。

| 编号／优先级 | 当前证据 | 影响及处理方向 |
| --- | --- | --- |
| UI-01／P0 | [index.css](../../src/styles/index.css) 第 13–20 行在 Tailwind 构建阶段排除多类 focus 样式，第 134 行清除全局 focus-visible outline；移动端 [mobile.css](../../src/chat/mobile/mobile.css) 也清除全局 outline | 高风险键盘可见性问题。先建立统一的键盘焦点表现，再核对每类控件的计算样式；已有背景变化和拖动手柄焦点提示需要保留，不能仅删排除规则就算完成 |
| UI-02／P0 | 主应用、内置 SDK、外部 SDK 及 10 个插件中，Button 有 13 份／6 种文件指纹，Input 为 12／5，Textarea 为 13／5，Select 为 13／4，Dialog 为 13／3，Popover 为 12／3 | 需建立唯一维护源与受控适配层。已读到的实际差异包括 Button 自动 Tooltip、outline 阴影、icon-xs 图标尺寸、输入密度、弹层容器和焦点处理 |
| UI-03／P0 | 主应用 [index.css](../../src/styles/index.css) 的 md/xl 圆角系数为 0.75／1.25，SDK [theme.css](../../packages/plugin-sdk/ui/theme.css) 为 0.8／1.4；浮层阴影也不同 | 同一基础圆角值仍产生不同外观。统一衍生比例、阴影、边框和表面规则，验证所有现有主题 |
| UI-04／P1 | [designTokens](../../src/chat/plugins/panels/panel-host.ts) 同步颜色与基础圆角；SDK 字号、阴影和衍生尺寸有自身默认值，宿主聊天字号则使用局部 appearanceStyle | 明确哪些设置属于全局 UI、哪些仅属于聊天；为需要跨边界同步的尺寸、字号和动效提供显式契约。iframe 与 Shadow DOM 分别验证，避免把局部聊天设置扩散为全局 |
| UI-05／P1 | 根 [components.json](../../components.json) 为 base-nova，ui 别名指向不存在的 src/components/ui；实际主组件位于 src/chat/ui，主体使用 Radix。根 utils.ts 与 class-names.ts 也导出不同来源的 cn | 修正脚手架配置、别名与 cn 入口，防止后续添加组件生成到另一套目录；当前不需要为配置名称迁移全部组件底层 |
| UI-06／P1 | 桌面已有 PageHeader、SettingsCard／SettingsRow；插件继续维护各自页头、按钮包装、提示和导航；主应用缺少 SDK 已有的 Field、Empty、Alert 等同级封装 | 统一页面和反馈组合组件，减少业务层重复样式。日历、代码编辑器、对话、表格保留各自合理的信息组织 |
| UI-07／P1 | [宿主 ActionPopover](../../src/chat/shared/components/action-popover.tsx) 与 插件 ActionPopover（外部插件仓库 `tapd/ui/components/ui/action-popover.tsx`） 的接口、宽度和触控分流不同；后者在 7 个业务插件中逐字节相同，内置 SDK 尚缺该组件 | 归并轻量操作行为契约，保留锚点缓存、Safari 触发器捕获、IME、防重复提交及触控回退。不能用简单文件覆盖丢掉适配 |
| UI-08／P1 | Work Bot 真实入口为 messages.react.tsx（外部插件仓库 `消息/ui/messages.react.tsx`），ui/theme.css 达 3,402 行，ui/work/shared 与 ui/components 维护较多宿主风格副本；工作区话题已调用 ui.WorkspaceChat，但 thread 仍有自己的 MessageInput、引用条和业务消息显示 | 分别审查原生工作区话题和 Bot 会话。共用显示与输入能力保留业务插槽、提及和任务卡，不将 Bot 规则或消息状态所有权搬到宿主 |
| UI-09／P1 | 移动端独立使用 ink/sub/surface 等令牌、原生 dialog Sheet 与 12 处 confirm，分布在 8 个业务文件 | 将产品内确认、状态和表单收敛到移动适配组件，保留停止、审批、丢弃草稿的确认语义；不能把桌面 28／32px 密度搬到手机 |
| UI-10／P1 | plugin:check-contracts 当前失败；逐份 diff 显示宿主 SDK 与外部 work-plugin、消息的差异仅为 WorkWorkspaceChatInput 换行排版 | 是声明文件同步门禁问题，目前未发现此处 API 语义差异。规范格式后同步三份声明并重跑检查；不要以此推导需要升级协议 |
| UI-11／P2 | 设置、编排等业务源码仍有独立颜色类、间距串和直接 Primitive 引用；钉钉保留两份大块业务 CSS，多个插件有局部 UI 包装 | 逐条判断并收敛状态色、间距、标题和反馈。图表、Git diff、语法高亮、品牌图标和动态定位需要单独分类，不能批量替换所有色值、style 属性或原生底层元素 |

需要运行确认的事项包括：所有主题的实际对比度与焦点可见性、长标题溢出、嵌套浮层命中与关闭层级、缓存页恢复、滚动位置、移动键盘遮挡和真实 MyGo WebView 表现。目前没有将这些候选问题计为已复现缺陷。

原生兜底界面另有一项明确差异：插件断开后的恢复页使用宿主生成的简单 HTML，未沿用应用主题。将其纳入 P2 的可读性与文案统一，保留独立、无插件脚本的恢复能力；系统级另存和消息对话框遵循操作系统外观。窗口 36pt 标题栏、交通灯位置、拖动区域及关闭快捷键与前端外壳一并实测。

## 统一规范与实现决定

采用现有中性、紧凑的 Work 桌面风格，沿用 Tailwind v4、Radix 主体和 Lucide。现有主题可继续调整基础圆角与颜色。下表是实施目标，需在公共组件样板页中核验后固定。

| 项目 | 桌面目标 | 触控／移动目标 |
| --- | --- | --- |
| 按钮与输入密度 | toolbar／sm 按钮 28px，默认／表单按钮与普通输入 32px，compact 输入 28px；用 variant／size 表达 | 普通交互热区至少 44px，主要操作与表单默认 48px；可通过外层热区保留紧凑图标 |
| 字体层级 | 表单 13px，说明 12px，常规内容 14px；聊天、代码遵循现有用户字号设置 | 表单默认 16px，内容层级与桌面同义；验证浏览器缩放和系统大字体 |
| 页头与留白 | 工作台标题栏沿用 36px，普通页头 44px；基础间距 4／8／12／16／24px，表单 gap 12px | 常规页头至少 56px，并计入安全区；按可用宽度切换布局 |
| 圆角与阴影 | 由现有基础 radius 和同一套衍生比例生成，统一浮层／面板阴影 | 使用同一语义令牌，Sheet 等容器允许有明确的触控变体 |
| 颜色与状态 | background／card／popover／muted／accent／destructive，以及 success／warning／info；状态同时有文字或图标 | 使用相同语义映射；远程手机可保留自身主题选择，不依赖桌面 DOM |
| 图标与提示 | 通用图标由组件控制尺寸；图标按钮具备中文可访问名称；统一 Tooltip 与快捷键提示 | 常用操作具有直接可见入口，不能依赖 hover 才能发现 |
| 焦点 | 键盘 focus-visible 有清晰可见提示，鼠标点击不强制显示键盘焦点环 | 外接键盘同样可见；输入法候选期间 Enter／Esc 不提交、不关闭 |
| 动效 | hover／按压采用 80–120ms 的颜色或透明度反馈；普通 Menu／Select／Popover 保持立即可操作、无出入场动画和背景模糊 | Sheet／大型视图可用不阻断操作的短动效；减少动态效果设置下去掉装饰运动 |

公共实现建议落在 packages/work-ui，先只迁移无业务依赖的基础控件、样式规则和交互工具。保留 src/chat/ui 作为兼容导出及宿主适配层，避免一次改写所有业务 import。SDK 独有但通用的 Field、Alert、Empty 等一并归入公共来源。

宿主继续从现有 src/styles/index.css、chat.css、shell.css 及主题逻辑应用全局样式；插件继续从现有 ui/theme.css 消费宿主语义变量。增加明确的令牌映射表和可校验的公共尺寸／比例定义，避免再复制一套无关联的全局主题。

插件采用构建时同步的独立源码快照，随安装包交付，不在运行时导入宿主路径或其他插件。同步脚本包含源版本、文件清单、内容校验及差异预览；公共文件有生成标记，业务扩展放在适配文件。内置 SDK 及外部 work-plugin 模板都从同一来源生成，离线构建仍需可用。

Portal／焦点环境作为明确适配点：桌面宿主、iframe、React ShadowRoot、移动端分别提供容器。保留现有 useFloatingLayer、IME、Button Tooltip、ActionPopover 锚点和业务能力检测；在证明兼容前不批量覆盖组件。

聊天继续复用已有 ChatPane／Composer／Transcript、ui.Chat 和 ui.WorkspaceChat。知识库当前由 chat.json 声明宿主聊天，不应再改造未在清单中使用的旧 workspace.tsx 来代替真实入口。Bot 会话独有的提及、计划和业务消息通过组合与插槽对齐。

## 分期实施与完成条件

每一阶段单独形成可审查的差异、运行对应检查并更新本文件状态。已有行为回归必须在进入下一批迁移前解决。

| 阶段 | 具体工作与涉及位置 | 完成条件 |
| --- | --- | --- |
| P0-A：基线与规范 | 固定当前工作树；登记宿主、各插件 panel／page／inbox／tools 与主题入口；用隔离 fixture 建立组件样板和代表页面截图；处理 UI-05／UI-10；记录待测环境和既有失败 | 有可复跑的场景清单、浅深主题截图和组件状态矩阵；三份公共声明检查通过；脚手架能解析真实组件位置 |
| P0-B：令牌与公共控件 | 建立 packages/work-ui 来源；先迁移 Button、Input、Textarea、Select、Switch、Checkbox、Badge；整理 cn；随后迁移 Tooltip、Menu、Popover、Dialog／AlertDialog、Sheet 与 ActionPopover；对齐主题令牌及键盘焦点 | 宿主与 SDK 样板在同密度下的尺寸、圆角、阴影、状态一致；环境差异由显式适配解释；IME、嵌套浮层及无模态锁残留回归通过 |
| P1-A：桌面全页面 | 从 page-layout／settings-layout 和 PageState／Field 等组合组件入手，按下方宿主批次逐页迁移，统一页头、工具栏、列表、表单、空态／加载／错误和保存反馈 | 每个入口有正常、空、加载、失败恢复状态；长内容与窄窗通过；异步成功不清空其他页面草稿；旧页面与快捷键功能无退化 |
| P1-B：全部插件 | 先升级内置 SDK 和外部 work-plugin 模板，再选 TAPD 与工作日历作列表／表单和编辑样板；随后迁移其余插件；Work Bot 按真实 React 入口单独完成；每个插件重建独立安装目录 | 10 个业务插件和示例的所有清单入口逐项验收，见下表；公共文件不再无记录分叉；独立包不依赖宿主源码；源码与构建指纹一致 |
| P2-A：移动端与官网 | mobile/ui.tsx 建立移动基础控件和确认组件，映射统一语义色与反馈；逐页替换分散样式和 confirm；官网对齐字体层级、品牌色与按钮语义，保留展示用途布局 | 手机纵横屏、软键盘、安全区、返回手势和大字体通过；官网桌面与手机展示通过；真实授权和破坏性操作仍有清晰确认 |
| P2-B：交互与持续校验 | 扫清重复 CSS、页面层手工覆盖和焦点缺失；建立组件快照漂移检查与 UI 禁止项增量检查；运行相关浏览器／性能回归 | 下方统一验收矩阵无遗漏；新增 UI 只能从公共来源或已登记适配层进入；性能与包体积相比同条件基线无无解释退化 |

宿主页面迁移批次如下，主路径先于低频设置，但共享控件问题在 P0 解决。

| 批次 | 必须覆盖的页面／界面 | 优先关注的交互 |
| --- | --- | --- |
| D1 工作台外壳 | app-shell、app-rail、workspace-sidebar、workspace-bar、workbench、workspace-board、左右活动栏、状态栏 | 导航选中、折叠、拖动排序、分屏缩放、键盘切换、长标题、空工作区 |
| D2 对话 | chat-pane、composer、模型／强度选择、transcript、审批卡、引用、附件、搜索和 Markdown 展示 | 发送／停止／重试能力、流式跟随、返回最新、历史加载、中文输入、失败保留草稿 |
| D3 文件与版本控制 | explorer、全局搜索、Monaco、文档／表格／Notebook／PDF／媒体预览、Git changes／graph／PR／diff／commit | 选择与多选、右键、打开／保存／关闭、未保存确认、加载取消、错误后重试、虚拟列表与定位 |
| D4 自动化与编排 | automations、orchestration、活动／审批、执行记录、终端、资源管理与端口 | 状态含义、进度、任务详情、长日志、停止确认、审批等待与失败恢复 |
| D5 设置与插件宿主 | 全部设置、智能体／模型／MCP、快捷命令、远程配对、更新、恢复中心、插件市场／详情／授权／项目选择 | 表单校验、保存状态、禁用原因、权限拒绝、版本／来源信息、页内定位与返回焦点 |

## 插件逐项迁移清单

入口以本次读取的 src/work-plugin.json 为准。全部条目已接入公共控件快照并重建；下表列出各业务入口继续逐页核验的重点，基础组件接入不等同于全部业务页面完成视觉验收。

| 插件 | 渲染方式与入口 | 具体统一任务／验收重点 |
| --- | --- | --- |
| work-plugin／随手记 | iframe panel.html、page.html；保留 React／声明式示例构建能力 | 同步组件、主题、密度、ActionPopover 和技能模板；新生成插件可独立离线构建；侧栏／整页共享保存值且各自草稿不串写 |
| TAPD | iframe panel.html、page.html | 工单列表、迭代筛选、图片／评论、编辑和属性浮层；选中态、长标题、返回焦点、提交失败保留输入 |
| 工作日历 | iframe panel.html、page.html | 月历键盘导航、日志／总结双栏、保存与冲突状态、空白日期聚焦、模型选择；日期切换与触控不误弹键盘 |
| 构建中心 | iframe panel.html；整页继承该入口 | 流水线／历史／离线页导航、连接表单、运行配置、确认与日志状态；衔接现有 connection／settings 改动，保留提交与任务身份 |
| 钉钉助手 | iframe panel.html、page.html、inbox.html | 列表、收件箱、人员、规则、表格、账号与设置统一；收敛 style.css／panel.css 中重复控件样式；账号切换不串数据 |
| 知识库 | declarative chat.json；iframe tools.html | 以宿主完整聊天为主入口统一范围、模型、引用、资料管理与原文预览；权限／缺模型／无资料／服务离线有准确恢复入口；旧独立页先核对用途再决定处理 |
| Work Bot／消息 | React messages.react.js，整页继承 | 助手、话题、收件箱、提及输入、引用、计划／待办、派发／审批／交付、设置；收敛宿主 UI 副本，分别回归 ui.WorkspaceChat 和 Bot 自有消息；隐藏／恢复与排空期间的审批能力保留 |
| 接口测试 | iframe panel.html、page.html | 请求／数据／套件／报告／资产页头、导航、密集字段、代码区、校验、运行确认；项目切换与未保存保护 |
| 网页自动化测试 | iframe panel.html、page.html | 树、脚本编辑器、录制、数据集、回放／报告／设置；保留工作区菜单锚点、页面离开清理和录制状态 |
| AI 测试助手 | iframe panel.html、page.html | 用例库、任务编排、试跑确认、结果／回放／脚本；明确编辑、生成、待确认、执行和失败状态 |
| 本机应用测试 | iframe panel.html、page.html | 窗口目标、步骤编辑、运行确认、执行历史、截图与回放；能力缺失／系统权限拒绝状态清楚且保持确认边界 |

## 统一交互契约

- 轻量命名、筛选和局部设置使用锚定 ActionPopover；桌面外部点击／Esc／取消丢弃未提交输入，重新打开读已保存值。失败保留输入，写入中阻止重复提交和被动关闭。即时保存的开关不因关闭回滚。
- 删除、执行、审批、放弃已有编辑及复杂多字段操作使用 Dialog／AlertDialog／Sheet。不能为追求外观统一取消必要确认。移动端由触控适配组件展示同一操作语义。
- Esc 只关闭最上层；输入法组合时不触发业务键；取消返回原入口焦点，外部点击保留新焦点。原入口卸载时使用明确后备位置。
- 初次加载、局部刷新、空数据、无搜索结果、权限不足、服务不可用和业务失败分别显示。耗时操作即时给出忙碌反馈，完成后不抢夺其他窗格焦点。
- 局部请求失败在局部提供重试；保存状态可识别为未保存／保存中／已保存／失败；错误不因 Toast 消失而失去恢复入口。状态通过文字或图标表达。
- 切换页面、项目、账号和插件版本后，迟到响应不能覆盖新页面；隐藏页停止交互读取，恢复时重读必要状态，保留有效草稿和滚动。取消 UI 等待与停止真实任务必须有不同文案。
- 普通菜单保持即时响应；复用现有虚拟列表、流式调度、Monaco／xterm 集成，避免全局 transition-all、布局动画及不必要整页重渲染。

## 验收矩阵与执行命令

先用共享组件 fixture 覆盖组合矩阵，再为每个页面与插件入口验收业务关键路径。截图只负责外观，行为必须有真实输入、焦点、状态和数据断言。

| 维度 | 必测内容 |
| --- | --- |
| 外观 | 浅色／深色；现有 technology／rose 等主题；第三方主题启用与还原；默认与用户调整字号；状态不只靠颜色；普通文本对比度目标 4.5:1 |
| 尺寸 | 桌面 1440×900、1024×768、800×600；插件侧栏 280／360／480px；手机 390×844、320×568 及横屏；长中文、长路径、无空格字符串、浏览器 200% 缩放 |
| 输入 | 鼠标／触控板、触控、Tab／Shift+Tab、Enter／Space、方向键、Esc、中文输入法、快捷键；外接键盘 |
| 异步 | 加载、空、慢请求、失败重试、权限拒绝、服务断开、快速连续选择、切页面迟到返回、双击提交、隐藏恢复、双窗口 |
| 浮层 | 根页面／Dialog 内／iframe／ShadowRoot；嵌套 Select／Menu；边缘翻转、内部滚动、焦点恢复、无残留 pointer-events／滚动锁 |
| 数据 | 草稿成功清理／失败保留／切会话隔离；保存与取消符合文案；项目与账号切换不覆盖其他作用域；审批／停止对应正确任务 |
| 动效与性能 | prefers-reduced-motion；普通浮层无动画及背景模糊；保持现有 popup-primitives 中小于 120ms 的受控夹具断言；实际业务交互另记录样本分布与冷／热加载 |
| 运行环境 | Chromium 与 WebKit；macOS 实际 MyGo WebView；Windows WebView2／Linux 目标环境各记录实测结果；未实测项不能标记通过 |

宿主执行 pnpm typecheck、pnpm lint、pnpm build:web、pnpm build:mobile、pnpm build:homepage，以及 pnpm plugin:typecheck、pnpm plugin:check-contracts、pnpm plugin:test。改动宿主 SDK 分发时重建 SDK 并运行归档相关测试；只有 Go 绑定签名变化时才重新生成 src/mygo.ts，禁止手工改生成文件。

优先复用 tests/browser 下 popup-primitives、tooltips、action-popovers、theme-settings、sidebar-layout、workspace-menus、plugin-chat、messages-plugin、plugin-model-picker、mobile 等已有回归，并按 D1–D5 增补必要的业务断言。实际运行前先读各测试的构建前置与环境变量，确保使用当前源码产物及隔离 fixture。两引擎通过分别记录。

每个改动的外部插件按照自身 package.json 执行 check:ui、typecheck、build、test，以及已提供的 test:ui／test:preview。Work Bot 还执行 test:go。不把带真实账号或实际执行能力的集成测试当成默认离线回归。

性能复用现有 scripts/perf 和 popup 审计工具，在同机器、同浏览器、同数据量下比较前后；组件样式导入仍需遵循按入口打包，避免把聊天、Monaco 或 xterm 带入所有轻量插件。

## 首轮实施进度

| 阶段 | 当前状态 | 已交付与剩余事项 |
| --- | --- | --- |
| P0-A | 基础完成 | 新增真实宿主／独立 iframe／移动端样板与浅深截图；修正 components.json 和 cn；三份 SDK 声明一致。逐页截图随 P1 推进 |
| P0-B | 已实施并通过定向回归 | packages/work-ui 成为基础控件、圆角、字号、阴影、IME 与浮层工具的维护源；保留宿主／Work Bot 提示适配和插件离线快照 |
| P1-A | 部分实施 | 现有基础控件调用自动采用同源实现；retryable-lazy、linked-folder-list、usage-center、automations/runs 接入 PageState。D1–D5 页头、业务表单和状态仍需逐页登记 |
| P1-B | 公共层完成，业务层继续 | 内置 SDK、外部 work-plugin 和 10 个业务插件全部同步、独立构建与静态／单元校验；保留渲染边界。Work Bot 大块业务 CSS 和各插件专属布局仍待收敛 |
| P2-A | 部分实施 | 12 处移动端原生 confirm 改为应用内异步确认，默认取消、48px 操作、作用域失效取消与焦点返回；保留 beforeunload。移动端和官网复用焦点与 reduced-motion 规则 |
| P2-B | 持续校验已建立 | 新增 ui:sync、ui:check、快照指纹、独立验证器和 SDK 归档白名单测试；真实性能及包体积的同条件前后对照仍待执行 |

详细检查结果、截图和未覆盖项见 [首轮验收记录](../reviews/ui-audit/README.md)。所有插件生成资源均由构建命令生成。

本轮修复了过期浏览器夹具：知识库模拟当前项目读取授权；导航折叠在实际需要折叠的窗口高度下验证；终端主题通过当前窗格菜单的选中项验证；手机草稿用例明确操作应用内确认。保留原有权限、取消、草稿与恢复断言。

已有 [Popover 计划](popover-interaction-plan.md)、[浮层性能审计](../reviews/popup-performance-audit.md)、[聊天与插件一致性计划](../reviews/chat-plugin-consistency-review-plan.md)、[移动端升级计划](mobile-upgrade-plan.md)，以及插件仓库的 桌面 UI 记录（外部插件仓库 `docs/desktop-plugin-ui.md`）、宿主与插件优化计划（外部插件仓库 `docs/work-plugin-host-optimization.md`） 都应作为衔接材料。其历史通过数量不代表当前工作树通过，已完成能力以当前源码与重新运行结果为准。

当前重叠修改包括宿主 app-shell、popover、插件 frame／pages／model-picker／declarative-chat／生命周期、移动端会话／草稿恢复；外部仓库包括 test-web 工作区切换、构建中心连接设置与构建产物、知识库资料可用性。实施时保留已有修改，在这些入口稳定后基于当前版本接续，不能用统一组件覆盖回旧行为。

全量完成的判定是：D1–D5、10 个业务插件与示例、移动端及官网均逐项登记结果；公共样式与组件有明确来源和自动漂移校验；统一验收矩阵无未说明遗漏。浏览器夹具、原生宿主和未实测平台分别记录，失败不通过删除断言或扩大忽略范围处理。

下一轮按 D1 → D5 推进逐页视觉验收，为全部业务插件及示例登记清单入口、正常／空／加载／错误状态、窄窗和返回焦点。优先处理 Work Bot 业务 CSS 与输入组合、钉钉重复控件样式，以及原生插件恢复页主题。macOS MyGo、Windows WebView2、Linux、大字体、200% 缩放、全主题对比度与实测性能尚未完成，均不标记通过。

本轮已实施公共 UI、同步并重建插件；未手工修改生成的 src/mygo.ts，未替换已安装插件、提交或发布。
