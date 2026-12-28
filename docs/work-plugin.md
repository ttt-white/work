# Work 插件使用与开发

## 从一条消息开始

在本机桌面端点侧栏的拼图图标，或进入「设置 → 插件」。要试用本地示例，先通过「添加插件 → 插件开发公共包」生成并审核加载「随手记」，再输入 `/quick-note` 和笔记内容，或在消息右键菜单选择「整理为笔记」。有选区时只传入选中的文字，没有选区时使用当前消息。

1. 第一次处理消息时，确认是否允许插件读取这个项目的选定消息。直接输入斜杠命令时，插件用的是你输入的参数。
2. 在任务草稿中改写提示词，选择本机可用的 Pi、Claude、Codex 或 Antigravity、模型和目标工作区。切换工作区只带走你能看到的草稿，原项目的读取授权不会跟过去。聊天输入框原有文字和附件会保留。
3. 选择「审阅任务」。核对提示词、工作区、模型和实际权限后确认发送。结果在新聊天中显示。Pi 使用完全访问权限。
4. 对于声明了 `automation:write` 的插件，在草稿中或任务提交后的提示里选择「保存为自动化」。在现有编辑器里核对计划、时区、工作区、执行方式和启用状态。确认后，Work 保存独立任务。卸载插件不会停掉它，请在「自动化」中暂停或删除。

## 插件市场

- 侧栏的「插件」按「已安装」和「插件市场」分组，点组名即可展开或收起。宽窗左侧是列表，右侧显示选中插件的详情。列表和详情正文独立滚动，插件名称、开关、页签和右侧安装信息保持在原位。宽度不足时，点列表项进入详情，安装信息排在正文下方。
- 「设置 → 插件」与侧栏共用安装记录。有已安装插件时，「插件市场」默认收起。搜索时自动展开匹配的分组。列表上方可以切换文件推荐和每日更新检查。
- 点搜索框右侧的「筛选和排序」，可以选择「全部」「已安装」「未安装」或按类别、目录来源筛选，也可以更改排序。有新版时会出现「更新」选项。
- 插件名称旁的「已启用」或「已禁用」跟随开关变化。在详情中可切换「权限」「版本与来源」和「运行日志」等页签。启用插件不会自动信任或启动原生 Worker。
- 窄窗口先打开工作区侧边栏，再点顶部的拼图。窗口高度不足时，导航栏的插件入口会收进「更多」。隐藏入口后仍可通过「设置 → 插件」打开市场。
- 按 `⌘⌥X`（macOS）或 `Ctrl+Shift+Y`（Windows、Linux）打开市场。隐藏插件入口时，同一快捷键打开「设置 → 插件」。首次加载设置期间可按 `Esc` 取消，也可直接继续操作工作区。输入框、终端、编辑器、菜单和弹窗保留原有键盘行为。
- 在插件详情中按 `Alt+←` 或 macOS 上的 `⌘[` 可以逐层返回，回到列表时恢复滚动位置和键盘焦点。在设置输入框中使用这些按键仍可编辑文字。
- 打开市场即可搜索和筛选。读取本机数据时只预留一个插件的位置，读到名称、说明和图标就会显示。刷新时保留原列表。若插件服务暂时中断，可以继续浏览上次的目录和详情。点「重试」恢复后，搜索与筛选仍保留，未确认的安装需要重新审核。
- 首次使用或升级时，Work 会添加 [Work 插件目录](https://github.com/ttt-white/work-plugin)，保留已有目录、缓存和自动检查偏好。可搜索「钉钉助手」「TAPD」「工作日历」和「构建中心」。订阅目录不会自动安装插件、授予权限或启动 Worker。
- 在「插件设置 → 目录来源」移除该目录后，重启不会重新添加。要恢复订阅，添加 `https://github.com/ttt-white/work-plugin.git`，Git 引用填 `main`。如果已经订阅同一仓库，Work 会沿用已有引用。目录数量达到 12 个时，请先腾出一个位置再手动添加。
- 目录安装的标识以 `ttt-white.` 开头。通过本地文件夹安装的同名插件以 `local.` 开头，仍从原文件夹检查更新。两者的授权和数据相互独立，切换来源前请先备份。
- 市场需要本机 Git。未设置 HTTPS、全局或例外代理环境变量时，Work 会读取用户级 Git 配置中为相应 HTTPS 地址指定的无凭据 `http.proxy`。GitHub 目录和预览图还需访问 `raw.githubusercontent.com`。
- 首次打开市场或手动刷新时，如果没有可检查的来源，Work 不会发起网络请求。列表为空时可点「安装插件…」或「添加目录…」。
- 升级会移除内置「转为任务」、旧版 Orca 目录和过期的目录缓存。已保存的独立自动化和用户添加的其他目录会保留。旧格式插件会停用并保留数据，卸载前请先备份。
- 点「添加插件」可从本地文件夹、HTTPS 或 SSH Git 仓库安装。仓库可以指定 `#tag` 或 `#commit`。在「插件设置 → 目录来源」中手动添加目录后，Work 会读取对应仓库。Work 插件根目录使用 `work-plugin.json` v2。目录仓库根目录使用 `work-catalog.json` v2，发布记录用 `minimumWork` 声明最低插件接口版本。不要在地址中加入密码、令牌或查询参数。
- 已添加的目录优先显示本机缓存。慢连接下先显示主题色板或类别图标，图片通过摘要校验和解码后才替换。断网可浏览已保存的列表和图片，首次下载远端包仍需联网。
- 安装前校验固定提交、发布者、包标识、版本、路径边界和内容哈希。包最多 2,000 个条目、50 MiB。只接受普通文件。通过检查后写入独立版本目录，再切换本机登记记录。目录标识、作者声明和下载次数不能代替代码审查。
- 默认每天检查一次已添加的目录、本地文件夹及可更新的 Git 安装，实际安装由你决定。固定提交的 Git 插件和旧版推荐不会重复下载。点顶部「刷新目录」可立即检查，没有可检查的来源时直接返回。目录插件的「更多操作 → 检查更新」只刷新安装时的目录，移除目录后停止检查。批量更新需逐个核对。更新失败保留原版本和队列，重试需要新的检查结果。详情页的更多操作可回滚一版。更新、回滚和开发目录重载都会清除该插件的项目授权和原生 Worker 信任。
- 安装纯外观包会按当前明暗模式选择相应主题。可用提示里的撤销按钮恢复，也可在详情中分别选择应用主题、终端主题、图标或字体。
- 在详情中编辑文本或数字参数后点「保存」。开关和下拉选项在选择后立即保存。点参数旁的「重置」可单独移除已保存的值，恢复插件声明的默认值。旧值无法读取时，Work 会提示重新填写或重置，其他参数仍可使用。
- 详情提供参数、权限、来源、版本和日志。停用后仍可撤销授权。移除插件时会一起移除它的参数、私有存储和项目授权。数据存放在用户配置目录的 `plugins/` 下。新用户使用 `com.ttjl.work`。如果只有旧版 `com.ttjl.chat`，Work 会沿用它。两个目录同时存在时优先使用 Work。私有存储按插件分区，不适合存放密钥。

### 在详情中开关插件功能

打开已安装插件的「详情 → 插件功能」。即使两个入口同名、共用同一个 HTML 文件，也可以只保留其中一个。

| 功能                | 操作     | 关闭后的变化                                                                           |
| ------------------- | -------- | -------------------------------------------------------------------------------------- |
| 聊天任务            | 打开草稿 | 此任务的斜杠命令、消息菜单和面板草稿调用同时停用。已保存的独立自动化继续按原计划运行。 |
| 侧栏面板（`panel`） | 打开面板 | 移除右侧的面板入口，仍可通过启用的左侧菜单打开完整页面。                               |
| 菜单面板（`page`）  | 打开页面 | 移除左侧菜单入口，已打开的整页随之关闭，侧栏面板仍可用。                               |

开关会立即保存并同步到本机其他窗口。关闭侧栏或菜单前，请先保存该界面中正在编辑的内容。关闭聊天任务时，Work 会撤销待确认的操作。仍在当前项目中打开的任务草稿可复制，重新启用后可继续编辑，执行前需再次审阅。

仅隐藏导航图标时，仍然可以从插件详情打开功能。停用插件会暂时禁用全部入口，再次启用时保留各项选择。更新、回滚和开发目录重载按功能类型与 ID 保留两版共有的选择。

## 编写 Work 扩展

从「添加插件 → 插件开发公共包」进入，也可以在「插件设置 → 开发文件夹」打开。点「下载公共包」保存离线 ZIP。解压后可直接将 `src/` 添加为开发文件夹，或运行 `node build.mjs --project "/path/to/project"` 生成到目标项目。完整用法见[公共包开发指南](../packages/plugin-sdk/README.md)。

公共包 `work-plugin` 1.6.0 随源码分发 [work-plugin-ui](../packages/plugin-sdk/.agents/skills/work-plugin-ui/SKILL.md)。生成的 `plugins/<id>/` 中也包含这个 Skill。侧栏从 `ui/panel.tsx` 开始，菜单页可选择 `ui/page.tsx`（iframe）或 `ui/notebook.react.tsx`（宿主 React），使用随包的 shadcn/ui 组件、Work 主题和 Lucide 图标。运行 `pnpm check:ui` 检查原生控件和硬编码配色，`pnpm build` 生成离线资源。审核时加载 `plugins/<id>/src/`，安装交付使用 `dist/<id>/`。

已有本机项目时，填好名称和 ID 后点「生成到当前项目」，即可在 `plugins/<id>/` 获得相同的可编辑源码。现有同名目录会保留。生成后可复制路径、显示文件夹或点「审核并加载」。安装和项目授权仍需分别确认。若只需要分发成品，请交付含清单的插件目录。

新插件只需一份 [`work-plugin.json` v2](../packages/plugin-sdk/src/work-plugin.json)。`engines.work` 指定最低插件接口版本，`capabilities` 中填写权限名称。自建插件应使用自己的发布者和 ID。以下示例会在消息菜单和斜杠命令中都提供入口。

```json
{
  "manifestVersion": 2,
  "id": "follow-up",
  "publisher": "local",
  "name": "整理待办",
  "version": "1.0.0",
  "execution": "declarative",
  "engines": { "work": ">=1.5.0" },
  "commands": [
    {
      "id": "follow-up",
      "title": "整理待办",
      "slash": "follow-up",
      "defaultEnabled": true,
      "messageAction": true,
      "template": "{{setting.instruction}}\n\n{{input}}"
    }
  ],
  "capabilities": ["chat:read", "agent:launch", "automation:write"],
  "settings": [{ "key": "instruction", "type": "string", "title": "说明", "default": "提取待办事项，逐项列出负责人和验收条件。" }]
}
```

`{{input}}` 表示本次参数或选中文字，`{{setting.名称}}` 取本插件设置，`{{workspace}}` 和 `{{branch}}` 需要额外声明并获准 `workspace:read`。输入和设置值不会再次作为模板执行。输入和最终草稿各限 256 KiB。重名时使用完整的 `/plugin:发布者.插件ID:命令ID`，内置命令、技能和智能体命令保留原入口。

顶层 `commands` 用于任务草稿，`contributes.commands` 中的声明式命令仅能调用[宿主支持的工作台动作](../internal/plugins/manifest.go)。快捷键不接管输入框、终端、编辑器和已打开的对话框。`getPanelAPI().host.has(method)` 查询当前面板可用的接口，调用时 Go 还会校验当前项目和权限。可在「插件设置 → 开发文件夹」中加载本机目录。宿主每 3 秒检查一次启用中的开发目录，改动无效时保留上次可用版本并记录原因。

## 权限和运行环境

插件仅供本机 macOS、Windows 和 Linux 桌面端使用。Go 由 MyGo 取得调用窗口，拒绝来自远程工作区、浏览器和手机的本机插件操作。插件 SDK 不提供订阅全部聊天或后台自动发送消息的接口。完全信任的 React 代码和原生 Worker 可直接访问宿主环境，应先审核代码。

| 能力 | 允许的范围 |
| --- | --- |
| `chat:read` | 仅在用户选择消息操作后读取指定内容。每个项目单独授权 |
| `workspace:read` | 授权项目的当前工作区和分支。`workspace.readContext` 可读取名称、工作区标识与分支。Worker 的 `workspace.list` 和 `project.list` 也只返回当前项目 |
| `agent:read` | 通过 `agents.list` 读取当前窗口和项目内的运行状态，不含聊天内容 |
| `settings:own`、`storage:own` | `settings.get/set` 访问已声明的参数。`storage.get/set/delete/keys` 操作本插件的数据，最多 1,024 个键，单值 256 KiB，合计 5 MiB |
| `workspace:write`、`terminal:send` | 审阅指定动作、文件或终端命令后逐次确认 |
| `agent:launch`、`automation:write` | 发送任务、启动智能体、创建、修改和删除自动化都需逐次确认 |

项目读取授权可以在详情中撤销。操作确认绑定发起窗口、项目身份、项目切换次数、插件版本及内容、插件状态和审阅过的操作。每个确认凭据仅可使用一次，通常 5 分钟过期。切换项目后再切回来也要重新确认。关闭窗口、撤销权限、停用插件或替换版本会让旧请求失效。

### 面板与文档

`contributes.panels` 注册右侧的「侧栏面板」。顶层 `leftSidebar` 为它增加左侧的「菜单面板」。每个菜单项通过 `panel` 引用本插件的面板 ID，同一面板只可引用一次。`title` 是菜单和页面名称。`entry` 和 `frame` 可以单独指定，省略的字段沿用面板的值。两处共用 Worker、权限和存储。完整页面支持后退、前进和关闭。

下面的清单片段让用户初次安装时只看到左侧菜单。用户仍可在详情中启用右侧面板。

```json
{
  "contributes": {
    "panels": [{ "id": "notes", "title": "速记", "entry": "panel.html", "defaultEnabled": false }]
  },
  "leftSidebar": [{ "panel": "notes", "title": "便签", "entry": "page.html", "defaultEnabled": true }]
}
```

插件接口 1.5 支持可选布尔字段 `defaultEnabled`。首次安装或增加新功能时，省略该字段会默认开启。旧版 v2 插件无需更改即可使用详情开关。顶层 `commands`、`automationActions` 和可独立开关的贡献项都支持该字段。设置有自己的值，快捷键跟随对应命令，二者不接受该字段。

iframe 用 `getPanelAPI().surface`，宿主 React 用 `work.surface` 区分 `panel` 与 `page`。用户点击侧栏按钮时，先检查 `host.has('work.openPage')`，再用 `host.call('work.openPage')` 打开本面板对应的整页。监听 `host.methodsChanged` 可在可用方法变化时重新检查按钮状态。Worker 处理请求时可读取 `context.panel.view` 识别界面，原有的 `context.panel.surface` 仍为贡献类型。

默认面板和普通编辑器使用受限 iframe，通过 `window.work` 访问宿主，主题变量使用 `--work-*` 前缀。插件与宿主之间只通过限定接口传递消息。用户确认打开指定文档后，插件收到该文档的内容。文本须为 2 MiB 以内的 UTF-8，二进制文件上限 8 MiB。新建文件须符合清单声明。保存前会检查磁盘版本，遇到冲突时保留草稿，可以另存副本后重新打开。停用后，未保存的内容仍可另存。

声明 `frame: "isolated"` 的编辑器从工作台文件入口打开独立 MyGo 窗口，使用 `Untrusted` 页面和临时会话。只有本次应用运行期间通过本机隔离自检才会开放。自检失败时详情会展示原因，无法通过普通 iframe 打开该编辑器。相同工作台中重复打开同一版本的同一文档会复用窗口。最多同时打开 8 个独立编辑器，包含正在加载的窗口。

### 菜单缓存和宿主 React

在「添加插件 → 插件开发公共包 → 新建插件」选择菜单渲染方式。已有 HTML 插件默认保持 iframe 沙箱。两种模式都会复用当前工作区最近打开的 4 个已连接菜单页。返回工作区、切换菜单、后退或关闭整页后再次打开时，未被淘汰的页面仍保留输入内容和滚动位置。切换项目、停用功能、替换版本、撤销对应信任或超出容量时会释放页面。右侧面板仍在关闭时释放。隐藏的菜单页应监听 `visibility.changed` 暂停工作，恢复时同步存储。重要草稿请另行保存。

插件接口 1.6 可在 `contributes.panels[]` 和 `leftSidebar[]` 分别配置 `frame: "iframe"`（包内 HTML）或 `frame: "react"`（包内 JS 模块）。宿主 React 对应 `execution: "trusted-ui"`，带 Worker 时使用 `trusted-worker`。组件默认导出，接收 `{ work, visible }`，支持 React hooks，复用宿主的 React 和 JSX 运行时。参见 [混合入口配置及 TSX 示例](../packages/plugin-sdk/README.md#选择-iframe-或宿主-react)。

**React 界面代码在 Work 主窗口中执行，具有完整的工作台和本机接口访问能力。** 样式隔离无法限制代码权限。安装、启用和 Worker 信任都不会授予 React 信任。第一次打开或调试时需要单独勾选确认，授权绑定该插件的内容哈希，适用于本机所有项目。更新、回滚、开发目录内容变化和停用都会清除授权。可在「插件详情 → 权限 → 撤销 React 界面信任」关闭实例并阻止再次加载，已执行的操作无法撤回。工作日志仍限沙箱模式。

### 原生 Worker

**原生 Worker 拥有当前系统用户的权限，能直接读写文件和执行系统命令。Work 只能审核发给宿主的请求。** 安装不会自动启动 Worker。运行前请审查来源和代码，单独确认完全信任当前版本和内容。可以从插件详情停止 Worker 或撤销信任。缺少 Node.js 24 或以上版本时，其他功能仍可使用。

Worker 入口导出 `activate(work)`。调用前可用 `work.host.has(method)` 检查当前环境是否实现了对应方法。`work.commands.register` 注册的命令在用户调用时可以提出一次需要审批的操作，审批等待时间为 2 分钟。面板可用 `plugin.request` 向本插件 Worker 发送请求。初始化、请求和 Hook 各有超时，退出后可查看日志并重新启动。

- 事件支持 `workspace.changed`、`agent.status.changed` 和 `editor.typography.changed`。工作区和智能体事件分别需要对应项目的读取权限。
- Hook 支持 `terminal.send`、`agent.launch.before`、`agent.prompt.before` 和 `editor.save.before`，仅处理该插件在当前工作区发起的操作。需要工作区读取授权，智能体相关 Hook 还需聊天读取授权。Hook 可拒绝操作，不能替换已审阅的内容。

## 复现检查

从项目根目录运行。浏览器套件需要本机 Playwright WebKit，真实包用例需要指定样本文件。未指定样本时，相应的可选测试会跳过。

```sh
pnpm plugin:typecheck
pnpm plugin:test
pnpm plugin:pack
pnpm typecheck
pnpm build:web
node --test tests/plugins.test.mts tests/plugin-*.test.mts
go test -count=1 -timeout=5m ./...
go test -race -count=1 ./internal/plugins ./internal/backend ./internal/pluginwindow
```

运行 `node --test tests/browser/plugins.mjs` 可检查空市场、下载与生成、面板、消息操作、权限和文档保存。设置 `WORK_PREVIEW_BROWSER=chromium` 可用 Chromium 复测。运行 `WORK_PLUGIN_TIMINGS=1 node --test --test-name-pattern=菜单性能 tests/browser/plugins.mjs` 可用相同笔记组件比较重新加载和缓存返回。测试使用模拟存储，预热后每种路径各采样 12 次，统计从菜单点击到检测到编辑区可用的动画帧耗时。

在有图形桌面的目标机器上继续运行原生自检和宿主测试。测试窗口使用临时会话，智能体采用本地模拟程序。交叉编译只验证构建，不能代替目标平台的 WebView 隔离自检。

```sh
go run ./scripts/verify-plugin-window
go test -race -tags=plugin_native -count=1 -run '^TestPluginNativeHost$' -v ./internal/backend
```

### 检查 Work 插件市场的布局和交互

从 Work 根目录运行以下命令。视觉测试使用本机生产构建和模拟目录，无需启动其他服务。两种主题都会检查 360 至 1600 像素宽的窗口、设置页、空列表、菜单和安装弹窗，并验证内容没有横向溢出，返回列表后搜索词和焦点保持不变。

```sh
pnpm build:web
node --test --test-reporter=spec tests/visual/work-market.mjs
WORK_PREVIEW_BROWSER=chromium node --test --test-reporter=spec tests/visual/work-market.mjs
```

默认截图目录为 `build/plugin-validation/market-webkit/` 和 `build/plugin-validation/market-chromium/`。要逐像素检查变化，请先确认基准截图，再用相同的浏览器、字体和系统环境复测。`WORK_PLUGIN_BASELINE` 指向基准目录，`WORK_PLUGIN_SHOTS` 指向另一个输出目录。以下命令会与上次生成的 WebKit 截图逐张比较。

```sh
WORK_PLUGIN_BASELINE=build/plugin-validation/market-webkit \
  WORK_PLUGIN_SHOTS=build/plugin-validation/check-webkit \
  node --test --test-reporter=spec tests/visual/work-market.mjs
```

列表与正文独立滚动、窄窗详情、冷启动、慢连接、加载失败和取消操作由 `tests/browser/plugins.mjs` 单独验证。运行时设置 `WORK_PLUGIN_SHOTS` 可保留等待目录、封面到达前后的小窗及宽窗截图。

在有图形桌面的机器上，用本地生产构建验证原生小窗。测试启动临时 MyGo 会话，使用真实插件服务和模拟工作区，禁止启动 Git 并拦截 Go HTTP 请求。测试先在关闭自动检查时核对默认目录，再移除目录，核对空市场刷新前后的布局，安装本地样例后从详情页保存和重置参数，并通过 Go 服务核对实际存储值。截图包括 `native-market-ready.png`、`native-market-empty.png` 和 `native-market-detail.png`。

```sh
WORK_PLUGIN_DIST="$PWD/dist" WORK_PLUGIN_SHOTS="$PWD/build/plugin-validation" \
  go test -race -tags=plugin_native -count=1 -run '^TestPluginNativeMarket$' -v ./internal/backend
```

也可以把 `WORK_PLUGIN_DIST` 指向桌面包内的 `frontend.zip`，并把同次构建生成的 `work_frontend_gen.go` 中的 `frontendDigest` 设为 `WORK_PLUGIN_DIST_SHA256`。这样可以通过应用自己的资源读取器验证摘要、按需解压和首次打开时的布局，无需解包。
