# 全局 UI 与交互复查

本轮接续 [Apple 设计实施](apple-design-ui.md)，检查主应用、公共控件与插件宿主、移动端和官网的视觉状态、焦点、刷新稳定性、异步隔离及输入开销。默认采用液态玻璃，保留已有外观偏好；主题选项维持名称、小色点和选中标记。

审计结合页面入口静态检查和隔离浏览器夹具。下列覆盖记录区分源码审阅、实际运行和未测环境，不代表对每个业务账户、每个页面状态逐一人工验收。没有访问真实业务账户、发送消息、调用真实模型或部署官网。

本轮依据已读取的 Apple 参考：`loading.md › Best practices`："Let people do other things"，以及 `focus-and-selection.md › Best practices`："Avoid changing focus without people’s interaction." 翻译到 React 的具体取舍是保留同身份内容与输入实例、就地显示刷新状态，并隔离不同项目或对象的数据；局部缓存与排序算法属于本项目的实现判断。

## 页面覆盖

| 页面族 | 源码检查与交互重点 | 运行覆盖 |
| --- | --- | --- |
| 工作台、侧栏、项目、分屏 | 项目选择请求顺序、取消、草稿归属，导航保留挂载，延迟模块不抢焦点 | 两引擎运行 rail-switch、pane-grid、workspace-composer、workspace-menus、sidebar-layout；包含九窗格、草稿、原生标题区边界与切换期间 rail 不卸载 |
| 聊天、输入、搜索与模型 | 长记录虚拟化与搜索 Worker，中文输入、候选计算、关闭后输入，居中搜索的窄窗与焦点 | 两引擎运行 performance、mention-composer、plugin-model-picker、tooltips；workspace-menus 验证居中、390px/200% 与矮窗独立滚动 |
| 文件、编辑器、预览与 Git | 目录订阅、缓存、刷新、迟到响应；编辑器基线刷新是否销毁实例；Git 作用域、分页与 diff 缓存 | 两引擎运行 explorer、explorer-watch、source-control、markdown-document、pdf-preview；新增基线刷新专项保留同一编辑器、焦点与撤销记录 |
| 自动化、编排、终端 | 轮询失败恢复、已有输出稳定、输入草稿与事件清理；PTY 创建、接管、取消与清理 | 两引擎运行完整 automations、orchestration；新增列表/输出、统计选择、编排草稿与自动恢复专项。终端生命周期作源码审阅，工作台与提示夹具覆盖其入口 |
| 设置、技能、MCP与远程 | 同作用域重新扫描、失败重试与写入权限，异步保存期间继续编辑 | 两引擎运行 remote、mcp、agent-usage；验证重扫稳定、迟到响应、双窗共享、保存期间编辑及刷新禁写 |
| 公共控件与材质 | 同源样式、浅深外观、键盘焦点、输入法、嵌套浮层、减少动态与透明度偏好 | apple-host-controls 自带两引擎运行；两引擎运行 apple-design、theme-settings、popup-primitives。WebKit 不支持的两项媒体仿真明确跳过，由 Chromium 覆盖 |
| 手机远程界面 | 主机/项目切换隔离；已访问页面保留挂载；目录/搜索取消；任务订阅只在前台工作；终端实例与输入队列清理；长列表动态测高 | 新建生产构建，Chromium/WebKit 共 39/39 通过：配对、文件/Git/AI/终端、横屏、弱网、任务中心、草稿、触控工具与 200% 文字 |
| 官网 | 导航、下载选择、键盘切换、关闭回焦、系统外观与字体、动效开关；无脚本内容可用 | 本地生产构建，Chromium/WebKit 11/11 通过 |

移动端检查涉及 `main.tsx`、`workbench.tsx`、`files.tsx`、`git.tsx`、`history.tsx`、`helpers.tsx`、`task-feed.ts`、`terminal.tsx`、`ui.tsx`、`swipe.ts` 和 `mobile-list.tsx`。已存在的请求取消、同步防重复提交、前台订阅与虚拟化继续保留；未以统一界面为由重复重写这些机制。

核对 `tests/browser` 的 58 个顶层脚本，除上表的主流程，还运行了以下页面与独立交互。额外的 `first-paint` 先阻塞生产 JS 验证首帧，再恢复加载验证最终配色；`liquid-glass` 检查指针光照、编辑焦点、透明开关和系统偏好。

| 补充覆盖 | 浏览器脚本 |
| --- | --- |
| 浮层、会话、草稿与生命周期 | action-popovers、chat-permissions、concurrent-chats、draft-recovery、recovery、sidebar-sessions、tool-failures、lifecycle |
| 模型、智能体与聊天插件 | agent-model-refresh、agent-settings、agent-workspace-surface、dsh-models、session-model-refresh、plugin-chat |
| 插件与业务页面 | plugins、messages-plugin、messages-plugin-media、md-bot、github、activity、git-graph |
| 其他设置与系统集成 | app-updates、awake、dev-server、git-settings、native-menu、shortcuts、window-close-settings、windows |
| 额外控件与移动连续性 | work-ui、mobile-continuations |

其中 `plugins.mjs` 覆盖安装与授权、React/iframe 生命周期、声明式表单等完整宿主流程；公共控件和模型菜单测试不替代这部分。`pnpm ui:check` 只检查共享 UI 源码同步，也不等于运行 `work-ui.mjs`。

## 本轮确认的问题

### 同项目刷新清空技能与 MCP

重新扫描将刷新版本当成数据身份，旧列表立即消失。40 条 MCP 的复现中，区域高度由 338px 变为 40px，滚动位置由 2261 归零，完成后也不恢复。技能重扫同样短暂移除了原有条目。

修复区分工作区/智能体身份与请求版本；同身份刷新保留最后成功数据，切换身份立即隔离旧数据。刷新、写入或错误恢复期间禁止使用过期配置切换 MCP；失败保留内容并显示错误和重新扫描入口。

### 矮窗和放大字号挤没设置列表

480×360 窗口中，智能体选项换行占满内容高度；650×680 配合 200% 根字号时，设置侧栏又从常规宽度膨胀至 384px，仅给内容保留约 184px，列表高度为 0，聚焦搜索还会使隐藏溢出的祖先发生滚动。

修复给设置侧栏增加 32% 宽度上限，保留现有导航文字与断点；通过命名容器减少窄内容区的空白，智能体组限制高度并单独滚动。名称截断保留完整可访问文本与 title，图标不收缩，避免邻项文字覆盖。双引擎、浅深外观下，650×680 / 200% 列表恢复为 80px，主内容的 scrollHeight 与 clientHeight 均为 530px；480×360 也保留列表。回归实际用方向键遍历全部 19 项、End/Home 跳转与反向返回，等待组件完成焦点更新，并检查每项被滚入可视区及内部无横向溢出。

缩窄侧栏后，原有搜索回归又捕获 560px / 200% 下输入宽度变为 0。紧凑设置搜索在字段或清空按钮聚焦时覆盖展开，最大宽度受视口限制，失焦收回，侧栏及内容宽度保持不变；保留原有输入正宽、清空回焦、独立焦点和边界断言，并增加键盘转到清空按钮期间保持展开的检查。WebKit 鼠标按下清空按钮默认不转移焦点，曾造成输入先失焦、搜索框收回并错过点击；按下阶段保留输入焦点，键盘仍可独立聚焦清空按钮。

搜索修复后，双引擎及浅深外观的字段边界均为 x=96–464px，输入宽度 242px，输入右边缘 403px 小于清空按钮左边缘 419px。截图复核又确认常规设置说明的 `text-xs` 会随根字号放大，但 `leading-[18px]` 固定不变，造成多行重叠；返回按钮在窄侧栏也会换行。两类共享说明现改用无单位行高 1.5，返回按钮在紧凑容器减少内边距与间距、固定图标并为文字提供单行截断保底；新增实际计算行高至少为字号 1.4 倍和返回文字单行的断言。两引擎浅深模式均通过排版和输入边界断言：搜索展开时不遮挡标题，说明行不重叠，返回文字保持单行。无结果时显示“无匹配设置”；非输入法组字期间，Esc 先清空查询，↓ 聚焦首项，Enter 打开首项。

### 大项目文件候选阻塞输入

30,000 个文件和 3,750 个目录的生产 Chromium 复现中，`@` 文件候选在输入事件中重新准备并排序全部候选，输入帧约 80–100ms、长任务约 69–89ms。按 Esc 关闭候选后继续输入，仍执行同样计算。

修复按不可变列表引用缓存预处理，按需建立 CamelCase 边界；全量排序改为最多保留 50 项的有界选择，继续输出 20 项。关闭同一候选 token 后停止排名，新 token 或重新输入触发符恢复候选。6 项单测包含旧版本生成的 16 组结果、独立自然数字/Unicode/重复项排序对照、列表替换、Unicode 冷热缓存一致性与已删除的历史路径。历史记录优先精确匹配，再用 NFC 等价路径，列表变化时重建索引；两种浏览器各 1 项真实输入回归通过。

生产 Chromium 的同规模后测使用 3 个全新 context，记录真实键盘输入至两次 rAF。修复前是单次基线，修复后为 3 次的中位数，不是 INP 或 p95：

| 操作           |  修复前 | 修复后 |
| -------------- | ------: | -----: |
| `@`            | 100.2ms | 49.3ms |
| `f`            |  79.8ms | 47.2ms |
| `e`            |  82.0ms | 31.9ms |
| Escape         |  31.2ms | 32.1ms |
| 关闭后输入 `a` |  83.2ms | 32.4ms |

后测 15 次操作未记录 ≥50ms 长任务，文本、候选数与关闭状态正确，无 pageerror。原始记录见 [mention-input.json](ui-audit/interaction/mention-input.json)。这里只将受控夹具中的主线程阻塞计为确认问题，不将所有页面延迟归因于 React 渲染，也不保证所有设备具有相同耗时。

### 保存期间新输入被清除

远程设置保存名称 A 时继续输入 B，保存成功后无条件清除草稿，使输入退回 A。现在按保存时的草稿快照清理未再次编辑的字段，保留保存期间的新文本与密钥。保存确认由配置成功之后启动、且最终仍有效的状态读取消费；即使后台读取抢占了保存自身的刷新，确认也不会丢失，旧请求返回不能恢复已清理草稿。卸载时清理挂起确认，迟到保存不会关闭后来打开的面板。

### 新建标签页重复对话框语义

广泛 Chromium 回归发现具名对话框匹配到内外两个元素。外层 Popover 已承担浮层角色与名称，内部 NewTabMenu 再声明同名 `dialog` 会重复播报。移除内部重复语义，并增加唯一具名对话框和无嵌套对话框断言；保留原有菜单键盘与几何断言。修复后 Chromium 完整 `rail-switch` 9/9 通过，包含浅深外观、停靠与自动隐藏导航的切换检查，观测未出现卸载、缺失、位置漂移或活动状态丢失。

### 单价与预算刷新销毁输入表单

新增延迟回归在旧生产构建中确认：点击刷新后单价输入被卸载，失去筛选、展开状态与未保存草稿。根因是没有稳定读取 scope，且用刷新版本作为 Dashboard 的 React key。修复保持同一 Dashboard 实例与本地表单，仅更新账本；同窗口读取失败保留最后成功数据和错误，刷新/失败期间禁止用旧版本保存。多窗口刷新逐字段合并：未修改的预算或单价跟随新值，同一字段发生冲突时保留草稿并暂停保存，允许采用新值或保留本地修改。测试模拟预算从 10 变为 20，验证另一窗口保存单价时提交的是 20，并检查普通提交与回车提交都不会绕过冲突。

### 自动化刷新移除列表与已读输出

旧生产构建的故障夹具确认，列表读取暂时失败会卸载已有任务行；运行详情遇到同类失败也会清空已经读取的输出。现在同一窗口保留最后成功列表，运行详情仅在 `run.id` 相同的情况下保留对应输出，同时就地显示错误和重试入口。切换运行后不会显示上一运行的内容。运行分析也保留同一自动化的最后成功统计，刷新及失败时不再卸载对比控件，保留用户选择，并通过 `aria-busy` 表示刷新。

保留显示未放宽写操作校验：运行、启停、保存和删除仍向后端提交任务 ID 与 revision，后端拒绝过期版本；重新运行还校验来源属于同一任务且已结束。详情的工作区导航核对当前页面与工作区，终端接管由后端重新校验运行及目标，文件链接仍按运行 ID 读取。没有修改共享读取 hook 的错误或权限语义。

### 编排轮询失败丢失答复草稿

旧生产构建确认，一次详情读取失败会卸载整个工作者详情，清除答复草稿与焦点；详情变成空值后也不再继续轮询。现在仅为当前选中的编排 ID 保留最后成功详情，错误就地显示，后续轮询继续恢复。定向夹具在持续失败期间检查原 DOM、答复文本和焦点，解除故障后确认自动重读且保留原详情。

### 更改基线刷新重建编辑器

旧实现将 Git 基线刷新视为初次加载，刷新期间卸载 Monaco 更改视图。现在读取身份使用项目路径和文件路径，刷新或短暂失败保留同一文件的最后成功基线，错误与编辑器同时显示。专项夹具在输入真实本地草稿后阻塞基线读取，检查原 Monaco 节点仍连接；返回相同基线后检查焦点，并执行撤销确认历史仍有效。

以上四项新增浏览器回归在隔离生产构建通过：Chromium 4/4、WebKit 4/4。可以在最终 `pnpm build:web` 后分别执行下列命令复跑；第二条切换浏览器引擎。

```sh
node --test --test-name-pattern '刷新|轮询暂时' tests/browser/automations.mjs tests/browser/orchestration.mjs tests/browser/source-control.mjs
WORK_PREVIEW_BROWSER=chromium node --test --test-name-pattern '刷新|轮询暂时' tests/browser/automations.mjs tests/browser/orchestration.mjs tests/browser/source-control.mjs
```

文件、Git 和终端的其他源码检查包括：磁盘 watcher 与请求身份/取消、编辑中草稿保护；Git 分页取消及上限、滚动记忆、diff 缓存和大文件限制；PTY 一次启动、挂载/接管/取消/清理、尺寸观察与焦点。未量测的事件风暴或潜在并发不记作已确认缺陷，也未据此泛加缓存或重写共享机制。上述夹具不访问真实磁盘、PTY 或调度器，不能替代相应 Go 集成测试及 Windows 10/11 实机验收。

### 窗口首帧与液态玻璃

未保存风格时默认使用液态玻璃，保留用户原有样式、外观模式与插件主题。依据 `liquid-glass.md › The two layers` 和 `materials.md › Liquid Glass`，把环境色与边缘反光用于导航、侧栏、标题栏、状态栏和浮层，聊天正文、长列表与编辑器使用实色。弹框透出经过模糊的下层内容，停靠栏透出窗口四周的环境色。React 插件的 Shadow DOM、iframe 和声明式面板同步外观与材质；切换主题时复用实例，通过可取消的微任务在绘制前读取宿主更新后的色值，避免第一帧使用旧外观。

按照 `motion.md › Providing feedback`，在指针悬停时跟随局部高光，按下控件时收拢投影。指针移动仅在当前控件上监听，不触发 React 状态更新；一帧内派发 120 个移动事件，两引擎实测只写一次样式，编辑焦点、草稿和目标边界保持稳定。触屏采用按压反馈。关闭透明、提高对比度、强制颜色时回退为实色；减少动态时关闭指针光照与图标位移。移除极短的颜色过渡以避免 WebKit 在深浅切换中逐层延迟继承颜色。

入口脚本在 React 加载前应用已有明暗偏好，避免先出现白底。首帧 9 个场景 × 2 个引擎均通过，包括本地、远程隔离、旧版偏好、跟随系统与无效数据。手机端同步了玻璃工具栏、底部导航与弹层，并验证 320px、200% 字号、发送按钮及 Git 分组操作。

### 首次加载和长对话

图标按需请求；Git、Markdown、用量、插件、搜索和设置等模块延迟加载，共用加载中的请求，失败后可以重试。慢加载时保留工作台和输入框，防止页面替换导致草稿与焦点丢失。

使用 WebKit、Vite 生产资源和模拟桌面桥，每个场景 3 次。300 文件的空会话启动 JS 从 1,855,488 降至 1,560,055 字节（−15.9%），千条消息从 2,187,059 降至 1,945,177 字节（−11.1%）；静态依赖从 1,674,569 降至 1,474,134 字节。初始与最终采样中，空会话可编辑时间中位数为 191 → 220ms，千消息为 185 → 212ms。资源量下降，但这组小样本未显示启动耗时改善。0 和 30,000 文件两组也通过脚本预算。

|  消息 | 搜索首次反馈 p95 | 搜索完成 p95 | 流式帧间隔 p95 | 最多挂载消息 | 连续输入 14 个字符后最多写入 |
| ----: | ---------------: | -----------: | -------------: | -----------: | ---------------------------: |
|   100 |             16ms |         29ms |           18ms |           14 |                            1 |
| 1,000 |             23ms |         76ms |           18ms |           14 |                            1 |
| 5,000 |             31ms |        262ms |           18ms |           14 |                            1 |

上述读数为夹具样本，三次搜索的 p95 为最大值。仅 1,000 条消息有项目规定的搜索与滚动预算。插件菜单另测 12 轮冷、热切换，从菜单点击到可编辑，Chromium 的 iframe、React、声明式面板热切换中位数依次为 15、14、15ms，WebKit 为 17、16、17.5ms。

## 验证与限制

58 个顶层浏览器脚本均有运行记录。下表合并广泛回归与修复后复跑，同一引擎和用例取最后结果。最终生产构建另对首帧、导航、搜索、材质、设置、浮层、模型刷新、长对话等 11 个脚本与用量复核：Chromium 87 通过，WebKit 84 通过、2 跳过，这些数字已包含在下表。

| 范围                                        | 通过 | 跳过 |
| ------------------------------------------- | ---: | ---: |
| 桌面 54 个脚本 · Chromium                   |  562 |    3 |
| 桌面 54 个脚本 · WebKit                     |  559 |    5 |
| 自带两种引擎的 apple-host-controls、work-ui |   20 |    0 |
| 手机生产页面 mobile                         |   39 |    0 |
| 官网 homepage                               |   11 |    0 |
| 按需开启的插件菜单计时                      |    6 |    0 |
| 合计                                        | 1197 |    8 |

两引擎各跳过 3 个依赖独立 Work 编辑器包的真实 docx、xlsx、png 预览；现有旧版插件样本不符合 Work 包标识。WebKit 另跳过 2 个需 Chromium CDP 的系统媒体仿真，Chromium 已验证，WebKit 手动透明偏好通过。官网包括 320px 手机、横屏、200% 文字、浅深外观、键盘操作、暂停动态与无脚本入口。正文最低对比度 13.76:1、次要文字 5.62:1、主按钮 5.78:1。

前端和移动构建、类型检查、共享 UI 同步、插件 SDK 类型检查、oxlint、变动文件格式与空白检查通过；Node 相关用例 46 项通过。oxlint 有仓库既有警告。额外 ESLint 受仓库 TypeScript 7.1.2 与 typescript-eslint 8.77 解析器兼容性影响，未记作通过。

复核关键路径：

```sh
pnpm build:web
pnpm perf:startup --samples=3 --files=0,300,30000
pnpm perf:chat --samples=3 --messages=100,1000,5000
WORK_PREVIEW_BROWSER=chromium node --test --test-concurrency=2 tests/browser/{apple-design,theme-settings,liquid-glass,first-paint,workspace-menus,mcp,action-popovers,rail-switch,session-model-refresh,mention-composer,performance,agent-usage}.mjs
WORK_PREVIEW_BROWSER=webkit node --test --test-concurrency=2 tests/browser/{apple-design,theme-settings,liquid-glass,first-paint,workspace-menus,mcp,action-popovers,rail-switch,session-model-refresh,mention-composer,performance,agent-usage}.mjs
WORK_PLUGIN_TIMINGS=1 node --test --test-name-pattern='菜单性能' tests/browser/plugins.mjs
```

[截图与性能原始记录](ui-audit/interaction/README.md) · [预览包与核验范围](apple-design-ui.md#预览安装包)。浏览器模拟桥覆盖 WebView 页面行为；本轮未在 Windows 10/11 或 Linux 真机运行，未测试系统屏幕阅读器、原生触屏键盘、真实账户。macOS 仅用临时签名，未公证。下载包已检查实际内容；预览包没有正式版签名更新清单，`pnpm release:verify build/apple-design-preview` 因缺少 `update-darwin-arm64.json` 停止，未进行正式发布。
