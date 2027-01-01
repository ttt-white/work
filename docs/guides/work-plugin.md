# Work 插件使用与开发

想先判断自己的需求能不能做，请看[插件能做什么，哪些功能已经跑通](plugin-design-and-capabilities.md)。里面有实际操作、验证结果，以及 Rust 和原生终端的接入限制。

## 从一条消息开始

在本机桌面端点侧栏的拼图图标，或进入「设置 → 插件」。要试用本地示例，先通过「添加插件 → 插件开发公共包」生成并加载「随手记」，再输入 `/quick-note` 和笔记内容，或在消息右键菜单选择「整理为笔记」。有选区时只传入选中的文字，没有选区时使用当前消息。

1. 插件安装时默认开启清单声明的权限。[原生 GPU 页面](#原生-gpu-页面)在打开页面时直接启动。处理消息时只传入选定的消息或文字；直接输入斜杠命令时，插件使用你输入的参数。
2. 在任务草稿中改写提示词，选择本机可用的 Pi、Claude、Codex 或 Antigravity、模型和目标工作区。切换工作区只带走你能看到的草稿，声明的读取权限默认覆盖 Work 的全部项目。聊天输入框原有文字和附件会保留。
3. 选择「运行任务」后直接执行，无二次确认。结果在新聊天中显示。「随手记」示例不会自动将结果存入便签。Pi 使用完全访问权限。
4. 对于声明了 `automation:write` 的插件，在草稿中或任务提交后的提示里选择「保存为自动化」。在现有编辑器里核对计划、时区、工作区、执行方式和启用状态。点击「保存自动化」直接保存独立任务。卸载插件不会停掉它，请在「自动化」中暂停或删除。

## 插件市场

- 侧栏的「插件」按「已安装」和「插件市场」分组，点组名即可展开或收起。宽窗左侧是列表，右侧显示选中插件的详情。列表和详情正文独立滚动，插件名称、开关、页签和右侧安装信息保持在原位。宽度不足时，点列表项进入详情，安装信息排在正文下方。
- 「设置 → 插件」与侧栏共用安装记录。有已安装插件时，「插件市场」默认收起。搜索时自动展开匹配的分组。列表上方可以切换文件推荐和每日更新检查。
- 点搜索框右侧的「筛选和排序」，可以选择「全部」「已安装」「未安装」或按类别、目录来源筛选，也可以更改排序。有新版时会出现「更新」选项。
- 插件名称旁的「已启用」或「已禁用」跟随开关变化。在详情中可查看「权限」「版本与来源」「运行日志」。新装插件默认启用，并按清单授权，声明的 React 界面和 Worker 默认受信任。主动撤销后，重启、更新、回滚、重新启用或开发重载都不会恢复已撤销的权限与信任。
- 窄窗口先打开工作区侧边栏，再点顶部的拼图。窗口高度不足时，导航栏的插件入口会收进「更多」。隐藏入口后仍可通过「设置 → 插件」打开市场。
- 按 `⌘⌥X`（macOS）或 `Ctrl+Shift+Y`（Windows、Linux）打开市场。隐藏插件入口时，同一快捷键打开「设置 → 插件」。首次加载设置期间可按 `Esc` 取消，也可直接继续操作工作区。输入框、终端、编辑器、菜单和弹窗保留原有键盘行为。
- 在插件详情中按 `Alt+←` 或 macOS 上的 `⌘[` 可以逐层返回，回到列表时恢复滚动位置和键盘焦点。在设置输入框中使用这些按键仍可编辑文字。
- 打开市场即可搜索和筛选。读取本机数据时只预留一个插件的位置，读到名称、说明和图标就会显示。刷新时保留原列表。若插件服务暂时中断，可以继续浏览上次的目录和详情。点「重试」恢复后，搜索与筛选仍保留，尚未提交的安装会丢弃，恢复后可重新点击安装。
- 初始化本协议的插件列表时，Work 默认订阅 [Work 插件目录](https://github.com/ttt-white/work-plugin)。只显示通过当前协议校验的发布记录，目录未更新时可能没有可安装的版本。订阅目录不会自动安装插件、授予权限或启动 Worker。
- 在「插件设置 → 目录来源」移除该目录后，重启不会重新添加。要恢复订阅，添加 `https://github.com/ttt-white/work-plugin.git`，Git 引用填 `main`。如果已经订阅同一仓库，Work 会沿用已有引用。目录数量达到 12 个时，请先腾出一个位置再手动添加。
- 存储按发布者和插件 ID 分区。Git 和目录安装以仓库所有者作为发布者，本地文件夹和开发目录使用 `local`。例如 `local.notes` 与 `alice.notes` 不共享便签；两个本地目录使用同一个 ID 时属于同一标识。
- 市场需要本机 Git。未设置 HTTPS、全局或例外代理环境变量时，Work 会读取用户级 Git 配置中为相应 HTTPS 地址指定的无凭据 `http.proxy`。GitHub 目录和预览图还需访问 `raw.githubusercontent.com`。
- 首次打开市场或手动刷新时，如果没有可检查的来源，Work 不会发起网络请求。列表为空时可点「安装插件…」或「添加目录…」。
- **不兼容旧插件。** Work 在用户配置目录下使用新的 `plugins/api-0/`。不加载、迁移或清空旧协议的安装记录、缓存、授权与私有数据。旧插件需要按新协议开发并重新安装；使用同名新插件也不能读出旧便签。
- 点「添加插件」可从本地文件夹、HTTPS 或 SSH Git 仓库安装。仓库可以指定 `#tag` 或 `#commit`。在「插件设置 → 目录来源」中手动添加目录后，Work 会读取对应仓库。插件清单和目录版本要求见[编写 Work 扩展](#编写-work-扩展)。不要在地址中加入密码、令牌或查询参数。
- 已添加的目录优先显示本机缓存。慢连接下先显示主题色板或类别图标，图片通过摘要校验和解码后才替换。断网可浏览已保存的列表和图片，首次下载远端包仍需联网。
- 安装前校验固定提交、发布者、包标识、版本、路径边界和内容哈希。包最多 2,000 个条目、50 MiB。只接受普通文件。通过检查后写入独立版本目录，再切换本机登记记录。目录标识、作者声明和下载次数不能代替代码审查。
- 默认每天检查已添加的目录、本地文件夹及可更新的 Git 安装。固定提交的 Git 插件不参与自动升级。「刷新目录」会立即检查；没有可检查的来源时直接返回。目录插件的「更多操作 → 检查更新」只刷新安装时的目录，移除目录后停止检查。「全部更新」立即逐项执行，某项失败后会继续处理其他插件。候选包校验失败时保留原版本，后台启动失败时可看运行日志。详情页的更多操作可回滚到符合当前协议的上一版。
- 安装纯外观包会按当前明暗模式选择相应主题。可用提示里的撤销按钮恢复，也可在详情中分别选择应用主题、终端主题、图标或字体。
- 在详情中编辑文本或数字参数后点「保存」。开关和下拉选项在选择后立即保存。点参数旁的「重置」可单独移除已保存的值，恢复插件声明的默认值。旧值无法读取时，Work 会提示重新填写或重置，其他参数仍可使用。
- 停用插件后仍可撤销授权。卸载会移除安装、设置和授权，并清理本机应用测试数据；保留私有键值和工作日志。独立自动化仍能运行，依赖此插件的任务无法执行。按当前协议、同一标识重装后可读回便签，设置回到默认值，权限按首次安装处理。私有存储不适合存放密钥。

### 在详情中开关插件功能

打开已安装插件的「详情 → 插件功能」。即使两个入口同名、共用同一个 HTML 文件，也可以只保留其中一个。

| 功能                | 操作     | 关闭后的变化                                                                           |
| ------------------- | -------- | -------------------------------------------------------------------------------------- |
| 聊天任务            | 打开草稿 | 此任务的斜杠命令、消息菜单和面板草稿调用同时停用。已保存的独立自动化继续按原计划运行。 |
| 侧栏面板（`panel`） | 打开面板 | 移除右侧的面板入口，仍可通过启用的左侧菜单打开完整页面。                               |
| 菜单面板（`page`）  | 打开页面 | 移除左侧菜单入口，已打开的整页随之关闭，侧栏面板仍可用。                               |

开关会立即保存并同步到本机其他窗口。关闭侧栏或菜单前，请先保存该界面中正在编辑的内容。关闭聊天任务时，Work 会使在途操作失效。仍在当前项目中打开的任务草稿可复制，重新启用后可继续编辑并直接运行。

仅隐藏导航图标时，仍然可以从插件详情打开功能。停用插件会暂时禁用全部入口，再次启用时保留各项选择。更新、回滚和开发目录重载按功能类型与 ID 保留两版共有的选择。

## 编写 Work 扩展

从「添加插件 → 插件开发公共包」进入，也可以在「插件设置 → 开发文件夹」打开。点「下载公共包」保存离线 ZIP。解压后可直接将 `src/` 添加为开发文件夹，或运行 `node build.mjs --project "/path/to/project"` 生成到目标项目。完整用法见[公共包开发指南](../../packages/plugin-sdk/README.md)。

公共包 [`work-plugin`](../../packages/plugin-sdk/package.json) 随源码分发 [work-plugin-ui](../../packages/plugin-sdk/.agents/skills/work-plugin-ui/SKILL.md)。生成的 `plugins/<id>/` 中也包含这个 Skill。侧栏从 `ui/panel.tsx` 开始，菜单页可选择 `src/note.json`（声明式）、`ui/page.tsx`（iframe）或 `ui/notebook.react.tsx`（宿主 React）。运行 `pnpm check:ui` 检查原生控件和硬编码配色，`pnpm build` 生成离线资源。开发时加载 `plugins/<id>/src/`，安装交付使用 `dist/<id>/`。

已有本机项目时，填好名称和 ID 后点「生成到当前项目」，即可在 `plugins/<id>/` 获得相同的可编辑源码。现有同名目录会保留。生成后可复制路径、显示文件夹或点「加载插件」。安装后默认开启清单声明的能力，范围为 Work 已加入及以后加入的全部项目，无二次确认。若只需要分发成品，请交付含清单的插件目录。

插件根目录放一份 [work-plugin.json](../../packages/plugin-sdk/src/work-plugin.json)。[协议定义](../../internal/plugins/protocol/version.json)与 [SDK 包](../../packages/plugin-sdk/package.json)分别维护：当前协议号是数字 `0`，接口和 SDK 版本均为 `0.1.0`。插件自己的 `version` 单独递增。

| 写在哪里 | 需要写什么 | 不匹配时 |
| --- | --- | --- |
| 插件清单 | `manifestVersion: 0`、`pluginApi: 0`、`engines.work: ">=0.1.0"` | [清单校验](../../internal/plugins/manifest.go)在运行代码前拒绝不匹配的包。当前只接受这个完整字符串 |
| 应用服务 | 如声明 `service`，使用 `{ "scope": "application", "protocol": 0 }` | 缺少协议或握手不匹配时不能作为应用服务运行 |
| 市场仓库根目录的 `work-catalog.json` | 顶层 `catalogVersion: 0`；每条发布记录写 `pluginApi: 0`、`minimumWork: "0.1.0"`（不带 `>=`） | [目录校验](../../internal/plugins/catalog.go)拒绝不匹配的目录，跳过不符合要求的发布记录 |

数字 `0` 必须显式填写，不能省略、写成字符串或用 `null` 代替。下面的插件在消息菜单和斜杠命令中都提供入口。

```json
{
  "manifestVersion": 0,
  "pluginApi": 0,
  "id": "follow-up",
  "publisher": "local",
  "name": "整理待办",
  "version": "0.1.0",
  "execution": "declarative",
  "engines": { "work": ">=0.1.0" },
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

顶层 `commands` 用于任务草稿，`contributes.commands` 中的声明式命令仅能调用[宿主支持的工作台动作](../../internal/plugins/manifest.go)。快捷键不接管输入框、终端、编辑器和已打开的对话框。`getPanelAPI().host.has(method)` 查询当前面板可用的接口，调用时 Go 还会校验当前项目和权限。可在「插件设置 → 开发文件夹」中加载本机目录。宿主每 3 秒检查一次启用中的开发目录，改动无效时保留上次可用版本并记录原因。

### 检查能力、发起和取消请求

`work.host.has(method)` 判断当前入口是否提供某个方法。`work.host.describe(method)` 返回 `{ method, available, reason }`，不可用时目前只返回 `UNAVAILABLE`，没有区分宿主缺少方法、入口不同或缺少授权。实际执行时宿主仍会再次检查作用域。

从可见面板的按钮点击事件调用以下函数，`work` 来自 iframe 的 `getPanelAPI()` 或 React 组件参数。需要运行中的可信 Worker 和 `agent:launch`。用户取消选择会得到 `null`；主动调用 `AbortController.abort()` 会让请求返回 `CANCELLED`。

```js
async function pickModel(work, button, signal) {
  if (!work.host.has('model.pick')) return null;
  const { x, y, width, height } = button.getBoundingClientRect();
  const reply = await work.host.request(
    { id: 'pick-model', method: 'model.pick', params: { anchor: { x, y, width, height } } },
    { signal },
  );
  if (reply.ok) return reply.result;
  if (reply.error.code === 'CANCELLED') return null;
  throw new Error(reply.error.message);
}
```

[请求接口](../../internal/plugins/protocol/host.js)成功返回 `{ id, ok: true, result }`，失败返回 `{ id, ok: false, error: { code, message } }`。请求 ID 和方法名各限 1 至 128 个字符（`INVALID_REQUEST`）。同一接口实例内，尚未完成的 ID 不能复用（`DUPLICATE`），最多同时 32 个 `request`（`BUSY`）。此外还可能遇到 `UNAVAILABLE`、`CANCELLED`、`TIMEOUT` 或 `FAILED`。取消不撤回已经发生的写入。

**选择模型不会生成内容。** `model.list` 只返回公开的模型信息。`model.pick` 返回 `{ agent, model, effort? }` 或 `null`。宿主 React 面板没有 `model.begin` 或 `model.generate`。符合条件的 iframe 和声明式聊天才可使用生成接口，`model.begin` 还要有 `storage:own` 和已保存的对应选择。

## 权限和运行环境

插件仅供本机 macOS、Windows 和 Linux 桌面端使用。Go 由 MyGo 取得调用窗口，拒绝来自远程工作区、浏览器和手机的本机插件操作。插件 SDK 不提供订阅全部聊天或后台自动发送消息的接口。完全信任的 React 代码和原生 Worker 可直接访问宿主环境，应先审核代码。

| 能力 | 允许的范围 |
| --- | --- |
| `chat:read` | 默认授权后读取用户选定的消息；应用服务的 `execution.sessions` 可读取当前项目有限会话摘要 |
| `workspace:read` | 默认授权后读取 Work 项目信息。`workspace.readContext`、`workspace.list` 和 `project.list` 返回当前项目上下文；可信 Worker 的 `project.roots` 返回全部有效本机项目目录，`project.linked` 返回用户选定的检索子集 |
| `agent:read` | 默认授权后通过 `agents.list` 读取当前窗口和项目内的运行状态，不含聊天内容 |
| `settings:own`、`storage:own` | `settings.get/set` 访问已声明的参数。`storage.get/set/delete/keys` 操作本插件的数据，最多 1,024 个键，单值 256 KiB，合计 5 MiB |
| `workspace:write`、`terminal:send` | 用户主动触发 Worker 命令后可执行指定工作台动作、打开文件或新开终端。一次命令只能发起一次这类操作，`terminal.create` 只返回终端 ID |
| `agent:launch`、`automation:write` | 声明能力后直接发送任务、启动智能体、创建、修改和删除自动化，无二次确认 |

首次安装默认授权清单声明的全局权限和工作日志，并按入口信任 Worker 和 React。全局权限覆盖 Work 已加入及以后加入的全部项目；工作日志从授权时起记录。**撤销决定随安装记录保存。** 在同一次安装内，即使中间某版不再声明该权限，后续更新、回滚、开发重载、停用再启用或重启都不会自动恢复。新增且未被撤销的权限仍按默认规则处理。卸载会删除这些选择，重装按新安装处理。

宿主仍检查清单声明、文件完整性、发起窗口、项目身份、项目切换次数、插件版本和功能状态。操作凭据由宿主直接领取并执行，每个凭据仅可使用一次，通常 5 分钟过期，不向插件暴露凭据。切换项目、关闭窗口、撤销权限、停用插件或替换版本会让旧请求失效。项目移除后不再提供该目录，并停止取得过目录的 Worker 及相关请求。默认授权不提供操作系统文件沙箱。

### 原生 GPU 页面

「终端」是一个独立原生页。需要 Work 0.5.0 或更新的 Apple 芯片 Mac 版本，可在插件市场搜索「终端」并安装。开发时也可在「插件 → 添加插件 → 本地文件夹」选择插件的 `dist/`。安装后点击左侧「终端」即可启动，无需额外的宿主运行授权。默认从当前本机项目启动，没有项目时使用用户主目录。可在插件权限中关闭项目目录提供。原生进程以本机账户运行，项目目录开关只控制 Work 是否提供目录，进程本身具有该账户的文件访问能力。

切到其他页面时保留会话并暂停画面。主动关闭或退出时先确认。崩溃后点击「重新启动」会创建新会话。停用和卸载会清理运行中的实例。更新时结束旧实例，并校验新包内容，重新打开页面后使用新版本。终端核心和资源随插件交付，宿主仅保留通用原生页面支持。

开发者使用 `trusted-native`、`native:view` 和 `frame: native`，面板入口为 `native.json`，只在左侧独立页启用。可在面板中指定 `"icon": "icon.png"`，由 Work 读取安装包根目录的正方形 PNG（16–512 像素、最多 128 KiB）。不接受网页地址或脚本作为图标。详见 [原生 SDK](../../packages/plugin-sdk/README.md#原生-gpu-页面)。

### 面板与文档

所有插件整页均可通过右上角项目名打开 Work 的下拉列表。列表沿用工作区的项目别名、排序和隐藏设置，支持按名称或路径搜索。点击选项或按 Enter 即可切换当前窗口的工作区并重新打开同一版插件。权限默认开启；主动撤销后，页面顶部列出缺少的能力，可直接点击恢复权限。项目下拉和知识库关联仅选择业务对象，切换本身不授予权限。

整页调用以下可选接口前先用 `host.has` 检查。Work 持有列表和授权流程，iframe 不能通过这些接口枚举项目或指定路径。可信 Worker 的目录接口另受 `workspace:read` 统一授权约束，后台动作仅支持 `project.roots`。

- `host.call('work.currentProject')` 在已授权时返回 `{ displayName }`，未授权时返回 `null`。用 `workspace.readContext` 提供的 `workspaceId` 区分存储。收到 `host.methodsChanged` 或重新可见时，重新检查当前项目。
- 用户在可见整页点击后，`host.call('work.openProjectPicker')` 打开下拉列表。可传入 `{ anchor: { x, y, width, height } }`，坐标相对于 iframe 视口，缺失或越界时使用右上角按钮定位。返回 `{ opened: true }` 仅表示列表已打开。
- `host.call('work.setProjectSwitchBlocked', { blocked: true })` 在有未保存草稿或操作未完成时暂停本页下拉列表里的切换。保存、放弃或操作结束后传入 `false`，重新可见时同步最新状态。用户仍可统一授权、关闭插件或通过工作区导航。
- 测试整页中，`host.reviewsTestRuns === true` 表示 Work 在执行前核对计划并直接启动，无二次确认。插件仍需生成预览并处理未映射站点、配置错误等问题。缺少模型、登录信息或测试目标时，Work 只收集必要输入。缺少此标记时沿用插件预览。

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

`defaultEnabled` 是可选布尔值。首次安装或增加新功能时，一般入口省略该字段会默认开启，`mcpServers` 省略时默认关闭。顶层 `commands`、`automationActions` 和可独立开关的贡献项都支持该字段。设置有自己的值，快捷键跟随对应命令，二者不接受该字段。

### 通用插件自动化

受信任的原生插件可在「自动化 → 插件动作」独立运行，也可以在普通任务的「任务成功后执行」中选择。按动作 ID 注册，无需为每个插件修改 Work。宿主将文本和布尔参数显示为输入框和复选框。下面的示例检查插件自己的收件箱。

```json
{
  "manifestVersion": 0,
  "pluginApi": 0,
  "id": "inbox",
  "name": "收件箱",
  "version": "0.1.0",
  "engines": { "work": ">=0.1.0" },
  "execution": "trusted-worker",
  "main": "worker.mjs",
  "capabilities": ["automation:run", "storage:own"],
  "automationActions": [{ "id": "count", "title": "统计记录", "handler": "worker.run" }]
}
```

```js
export function activate(work) {
  if (work.automations) {
    work.automations.handle('count', async (req, { signal }) => {
      signal.throwIfAborted();
      if (req.kind === 'preview') {
        const label = String(req.input.标签 || '收件箱');
        return { plan: { title: '统计记录', impact: '读取插件私有列表的长度', write: false, params: { 标签: label } } };
      }
      const rows = await work.storage.get('inbox');
      return { ok: true, message: req.plan.params.标签 + '共 ' + (Array.isArray(rows) ? rows.length : 0) + ' 条' };
    });
    return;
  }
  // 在此注册普通面板和命令。
}
```

面板也可以在按钮点击事件中调用 `work.host.call('work.openAutomation', { actionId: 'count', draft: { 标签: '今日记录' } })`。请先检查 `work.host.has('work.openAutomation')`。该调用仅打开当前插件动作的原生编辑器，不保存或运行任务。

- 每个插件最多 32 个动作。首次预览输入为面板草稿或空对象。返回的 `params` 最多 48 个文本或布尔字段，计划最多 64 KiB。名称、影响和参数会明文保存，请勿放入密钥、原始日志或文档正文。
- `preview` 必须无副作用。运行前宿主再用保存的 `params` 预览一次，结果须与授权快照一致。将需要固定的目标或配置标识显示在预览中，执行端也应复核。编辑器自动校验参数并领取 5 分钟内单次有效的保存凭据，过期时自动重新校验，变更插件版本后需要重新选择动作。
- `run` 收到 `{kind:'run', runId, plan}`，只返回 `{ok, message}` 或 `{error}`。使用简短单行结果，最多 2048 字节。后台进程不接收原任务提示词和答案。独立任务无需模型，成功后动作另记结果。本机 Work 需保持运行。
- 有写入或外部操作时必须声明 `write: true`。权限默认开启，保存时无需额外勾选确认。用 `runId` 处理重复投递。声明 `storage:own` 后可用 `storage.get`，写入执行阶段还可用 `storage.compareAndSet(key, expected, value)`。取消不撤回已有外部操作。Worker 以当前系统用户身份运行，读写声明不能隔离 Node.js 对文件或网络的访问。
- 仅有沙箱面板的插件可用 `storage.receive` 接收成功结果，或用 `automation:write` 打开智能体任务草稿。自定义后台执行需要可信 Worker。已有 `worklog.summarize` 和 `build.pipeline` 保留各自的授权和执行规则。

### 流水线自动化

受信任的 `trusted-worker` 可同时声明 `storage:own`、`build:automation` 和处理器为 `build.pipeline` 的 `automationActions`。面板调用 `work.openBuildAutomation` 并传入 `{actionId, mode, draft}`，仅打开本机编辑器。用户也能从自动化页面选常用配置。独立任务支持 `build` 和只读 `inspect`，已有任务成功后的动作仅支持构建。

宿主向独立 Worker 请求 `presets`、`preview` 或 `run`。预览返回固定计划，宿主按窗口、插件内容哈希、动作和计划签发 5 分钟有效的一次性保存凭证。编辑器自动校验并准备默认授权，选择配置后即可直接保存，构建和部署无需额外确认。插件提案仍只打开编辑草稿。执行时传入计划与运行 ID，不传模型提示或原任务输出。后台仅开放 `storage.get`，构建执行额外开放 `storage.compareAndSet` 用于原子更新记录。原生 Node.js 进程默认信任，拥有当前用户的系统权限。

运行时本机 Work 应保持开启。插件应在提交前复核目标、连接和参数，并在发送前按运行 ID 和作业状态防重。取消跟踪不会撤回已发送的构建。独立任务直接记录结果，成功后动作单独记录结果并保留原任务状态。

iframe 用 `getPanelAPI().surface`，宿主 React 用 `work.surface` 区分 `panel` 与 `page`。用户点击侧栏按钮时，先检查 `host.has('work.openPage')`，再用 `host.call('work.openPage')` 打开本面板对应的整页。监听 `host.methodsChanged` 可在可用方法变化时重新检查按钮状态。Worker 处理请求时可读取 `context.panel.view` 识别界面，原有的 `context.panel.surface` 仍为贡献类型。

默认面板和普通编辑器使用受限 iframe，通过 `window.work` 访问宿主，主题变量使用 `--work-*` 前缀。插件与宿主之间只通过限定接口传递消息。用户打开指定文档后，插件收到该文档的内容。文本须为 2 MiB 以内的 UTF-8，二进制文件上限 8 MiB。新建文件须符合清单声明。保存前会检查磁盘版本，遇到冲突时保留草稿，可以另存副本后重新打开。停用后，未保存的内容仍可另存。

声明 `frame: "isolated"` 的编辑器从工作台文件入口打开独立 MyGo 窗口，使用 `Untrusted` 页面和临时会话。只有本次应用运行期间通过本机隔离自检才会开放。自检失败时详情会展示原因，无法通过普通 iframe 打开该编辑器。相同工作台中重复打开同一版本的同一文档会复用窗口。最多同时打开 8 个独立编辑器，包含正在加载的窗口。

### 菜单缓存和界面渲染

在「添加插件 → 插件开发公共包 → 新建插件」选择菜单渲染方式。已有 HTML 插件默认保持 iframe 沙箱。三种模式都复用当前工作区最近使用的 4 个已连接菜单页。返回工作区、切换菜单、后退或关闭整页后再次打开时，未被淘汰的页面仍保留输入内容和滚动位置。切换项目、停用功能、替换版本、撤销对应信任或超出容量时会释放页面。右侧面板仍在关闭时释放。鼠标悬停或键盘聚焦 80 毫秒后，Work 可以预读普通 iframe 和声明式菜单的入口文件。预读不启动 Worker、不访问存储、不执行插件代码。

Work 支持 [声明式界面](../../packages/plugin-sdk/README.md#声明式界面)。面板或菜单设置 `frame: "declarative"`，入口指定包内 JSON。Work 用内置组件显示笔记、清单、表单或只读仪表盘，只允许此界面访问 `field` 指定的插件存储键。纯数据界面可使用 `execution: "declarative"`。右侧 iframe 与左侧声明式菜单混用时保留 `sandboxed-ui`。

隐藏的菜单页应监听 `visibility.changed` 暂停轮询，恢复时同步存储。iframe 和 React 插件可通过 `work.pageState?.set(value)` 和 `work.pageState?.get()` 在页面被淘汰后恢复 JSON 草稿。声明式页面和新版随手记已接入。每个工作区最多保留 16 条临时状态，每条序列化后最多 131,072 个 UTF-16 代码单元。切换项目、停用、更新或撤销对应信任会清理状态。重要内容应另行保存，`storage:own` 的已保存数据仍按插件共享。

可在 `contributes.panels[]` 和 `leftSidebar[]` 分别配置 `frame: "iframe"`（包内 HTML）或 `frame: "react"`（包内 JS 模块）。宿主 React 对应 `execution: "trusted-ui"`，带 Worker 时使用 `trusted-worker`。组件默认导出，接收 `{ work, visible }`，支持 React hooks，复用宿主的 React 和 JSX 运行时。参见 [混合入口配置及 TSX 示例](../../packages/plugin-sdk/README.md#选择-iframe-或宿主-react)。

**React 界面代码在 Work 主窗口中执行，具有完整的工作台和本机接口访问能力。** 样式隔离无法限制代码权限。首次安装时 Work 默认信任当前内容哈希。点「插件详情 → 权限 → 撤销 React 界面信任」会关闭这些界面，已执行的操作无法撤回。重新使用时需手动确认信任。工作日志仍限沙箱模式。

### 原生 Worker

**原生 Worker 拥有当前系统用户的权限，能直接读写文件和执行系统命令。** Work 只能约束通过宿主接口发起的请求。Worker 需要 Node.js 24 或以上版本。缺少运行环境或初始化失败时保留安装，原因可在详情的运行日志中查看。

- 首次安装后，已启用、受信任的 Worker 自动启动；同一插件内容和运行范围内的并发启动共用一次准备过程。准备完成才显示「运行中」。普通 Worker 受原窗口和项目限制，应用服务按插件及内容版本共享，不借用另一个窗口的权限。
- 「停止 Worker」结束当前进程。要阻止再次自动启动，点「权限 → 撤销 Worker 信任」。这会停止 Worker 并解除已关联的项目和目录。打开页面、切项目或重启都不能恢复信任。要恢复，在详情点「重新信任 Worker」，确认「信任并启动」，再按需关联目录。
- **应用级服务**激活失败或异常退出后，依次等待约 2、4、8、16 秒重试，每次另加不到 250 毫秒的随机等待。同一份内容 60 秒内第 5 次失败后，Work 保存原因并暂停自动恢复。重启后仍暂停。详情中可点「重试一次」，成功后解除暂停，失败保持暂停；也可回滚到可用版本或停用。正常退出、用户停止和撤权不计入失败。
- 以上规则覆盖进程启动与退出。进程仍在运行却不响应时，请查看日志并停止或停用；当前没有为每个插件提供 CPU 和内存硬上限。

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
pnpm test:unit plugins
go test -count=1 -timeout=5m ./...
go test -race -count=1 ./internal/plugins ./internal/backend ./internal/pluginwindow
```

只复核选模、历史、授权、卸载重装和后台恢复时，在前端构建完成后运行：

```sh
go test -race -count=1 -v ./internal/backend -run '^TestPlugin(ModelPanelAccess|SessionReferences|Access.*|Worker(RollingBackoff|CrashIsolationAndManualRetry|TrustRequiresReviewAndCleanExitStaysStopped|StartupIsSharedUntilReady))$'
node --test tests/browser/plugins/plugin-model-picker.test.mjs tests/browser/plugins/plugin-sessions.test.mjs
node --test --test-name-pattern='撤销 Worker 信任|停用后撤销授权' tests/browser/plugins/plugins.test.mjs
```

Go 用例读取临时文件，部分用例启动真实 Node 进程。浏览器用例模拟桌面接口和模型列表，不能验证真实模型生成。检查测试输出里的跳过项。

运行 `node --test tests/browser/plugins/plugins.test.mjs` 可检查空市场、下载与生成、面板、消息操作、权限和文档保存。设置 `WORK_PREVIEW_BROWSER=chromium` 可用 Chromium 复测。运行 `WORK_PLUGIN_TIMINGS=1 node --test --test-name-pattern=菜单性能 tests/browser/plugins/plugins.test.mjs` 可用随手记的三种渲染方式比较重新加载和缓存返回。测试使用模拟存储，预热后每种路径各采样 12 次，统计从菜单点击到检测到编辑区可用的动画帧耗时。

在有图形桌面的目标机器上继续运行原生自检和宿主测试。原生宿主用例使用临时会话，在两个窗口间验证首次授权、撤销、重读注册表后仍拒绝、主动恢复；再验证示例生成、便签重装、隔离编辑器、任务返回与卸载。任务返回使用离线模拟智能体，Windows 跳过该步骤。交叉编译不能代替目标平台的 WebView 隔离自检。

```sh
go run ./scripts/check/verify-plugin-window
go test -race -tags=plugin_native -count=1 -run '^TestPluginNativeHost$' -v ./internal/backend
```

### 检查 Work 插件市场的布局和交互

从 Work 根目录运行以下命令。视觉测试使用本机生产构建和模拟目录，无需启动其他服务。两种主题都会检查 360 至 1600 像素宽的窗口、设置页、空列表、菜单和安装弹窗，并验证内容没有横向溢出，返回列表后搜索词和焦点保持不变。

```sh
pnpm build:web
node --test --test-reporter=spec tests/visual/work-market.mjs
WORK_PREVIEW_BROWSER=chromium node --test --test-reporter=spec tests/visual/work-market.mjs
```

默认截图目录为 `reports/ui/plugin-validation/market-webkit/` 和 `reports/ui/plugin-validation/market-chromium/`。要逐像素检查变化，请先确认基准截图，再用相同的浏览器、字体和系统环境复测。`WORK_PLUGIN_BASELINE` 指向基准目录，`WORK_PLUGIN_SHOTS` 指向另一个输出目录。以下命令会与上次生成的 WebKit 截图逐张比较。

```sh
WORK_PLUGIN_BASELINE=reports/ui/plugin-validation/market-webkit \
  WORK_PLUGIN_SHOTS=reports/ui/plugin-validation/check-webkit \
  node --test --test-reporter=spec tests/visual/work-market.mjs
```

列表与正文独立滚动、窄窗详情、冷启动、慢连接、加载失败和取消操作由 `tests/browser/plugins/plugins.test.mjs` 单独验证。运行时设置 `WORK_PLUGIN_SHOTS` 可保留等待目录、封面到达前后的小窗及宽窗截图。

在有图形桌面的机器上，用本地生产构建验证原生小窗。测试启动临时 MyGo 会话，使用真实插件服务和模拟工作区，禁止启动 Git 并拦截 Go HTTP 请求。测试先在关闭自动检查时核对默认目录，再移除目录，核对空市场刷新前后的布局，安装本地样例后从详情页保存和重置参数，并通过 Go 服务核对实际存储值。还会检查 React 授权与撤销、声明式笔记的保存、切换与禁用后重新打开。截图包括 `native-market-ready.png`、`native-market-empty.png` 和 `native-market-detail.png`。

```sh
WORK_PLUGIN_DIST="$PWD/dist" WORK_PLUGIN_SHOTS="$PWD/reports/ui/plugin-validation" \
  go test -race -tags=plugin_native -count=1 -run '^TestPluginNativeMarket$' -v ./internal/backend
```

也可以把 `WORK_PLUGIN_DIST` 指向桌面包内的 `frontend.zip`，并把同次构建生成的 `work_frontend_gen.go` 中的 `frontendDigest` 设为 `WORK_PLUGIN_DIST_SHA256`。这样可以通过应用自己的资源读取器验证摘要、按需解压和首次打开时的布局，无需解包。

## 在 Work Bot 中提供只读查询

受信任的 Worker 插件可以在清单顶层声明固定查询。以下示例要求已有 ID 为 `issues` 的面板。

```json
{ "botQueries": [{ "id": "mine", "panel": "issues", "title": "我的需求" }] }
```

在插件的 `activate(work)` 中注册对应的面板处理器。

```js
work.panels.handle('work.bot.mine', async (_, { signal }) => {
  const items = await readMyIssues(signal);
  return { scope: '当前项目 · 我的需求', partial: false, items };
});
```

用户在 Work Bot 私信发送插件名或插件 ID 加查询标题，例如「工单助手 我的需求」。同名时可使用完整的 `publisher.id`。仅匹配独立问题，处理器接收空对象，不能依赖对话历史。插件和对应面板、查询功能都要启用。宿主仅请求约定的只读方法，受信任的原生 Worker 仍拥有其原有权限，插件作者需确保处理器无写入行为。

每项需要 `title`，可选字符串字段有 `id`、`status`、`priority`、`owner`、`iterationName`。列表最多展示 100 项，缺少 `partial` 时标记不完整。返回的展示字段会随本机消息保存，请勿返回凭据、正文或不需要的个人信息。

### 完整对话区模板

宿主 `work.workspace.chat@0` 模板与普通工作区共用 `ChatPane`、`Composer`、`Transcript`。插件仅提交声明和业务数据，不复制聊天 UI，也不进入 trusted React 模式。

```json
{ "view": "chat", "extends": "work.workspace.chat@0", "title": "知识库", "provider": "knowledge", "tools": "knowledge-tools" }
```

入口需设为 `frame: "declarative"`，清单要求 `trusted-worker`、`main`、`storage:own` 和 `agent:launch`。`tools` 可省略，存在时必须引用同清单注册的 iframe 面板，工具入口的开关继续生效。

Worker 注册 `work.panels.handle('work.chat.knowledge', handler)`。宿主为当前已校验的声明绑定唯一 provider 名称；声明式聊天通道不接受任意 Worker 方法名，也不开放任意存储键。

| 操作                | provider 的职责                                | 宿主的职责                                   |
| ------------------- | ---------------------------------------------- | -------------------------------------------- |
| state / configure   | 提供范围控件、配置修订、保存的模型来源         | 渲染受控控件和共用模型选择器                 |
| submit              | 本地检索，返回已核验结果和可选模型 prompt      | 建立独立请求，执行 model.begin / generate    |
| update / complete   | 重新核验模型输出和源文件，返回正文、引用及流程 | 只渲染 ChatProviderResult，拒绝原始中间 JSON |
| release             | 幂等释放当前实例所属请求                       | 停止所属模型、终止请求，忽略迟到回复         |
| document / evidence | 按摘要再次核验原文，生成纯文本预览或任务草稿   | 展示预览；沿用任务开关和草稿审阅，不自动发送 |

类型位于公共 SDK 的 `DeclarativeChatView`、`ChatProviderInput`、`ChatProviderReply` 和 `ChatProviderEvent`。handler 通过 `context.panel.instance` 接收宿主绑定的实例，通过 `context.signal` 取消本次业务操作。异步检索增量发布 `work.chat.delta`，载荷含 `instance`、`requestId`、从 1 递增的 `sequence` 和已核验 `reply`。作用域、插件身份、安装哈希、项目 epoch、页面实例、请求 ID 与顺序均参与隔离。

数据视图 note/list/form/dashboard 仍然只能使用声明的存储键。

## 应用服务与独立执行来源

清单声明 `"service": { "scope": "application", "protocol": 0 }`，同时指定 `execution: "trusted-worker"` 和 `main`。启动时 Work 先调用 `activate`，再用 `service.handshake` 核对协议和就绪状态。切换项目、关闭窗口只释放对应连接。应用服务更新会先等待已有任务完成。

Worker 的 `work.service` 提供 `dataDirectory`、启动时 `draining`、`onDrain(reason)` 与 `status(() => ({active}))`。排空意图先持久化，再拒绝新执行，等待已有请求和执行完成。崩溃重启先核对结果和旧 requestId，排空恢复时不可触发定时。取消通过单独 cancel 包传播，连接 token 由宿主生成并绑定原窗口和请求上下文。

应用 Worker 通过 `service.paths`、`service.badge`、`service.presentation`、`service.subscribe` 使用私有目录、菜单角标、呈现偏好及 `execution.changed` 失效订阅。事件不携带其他来源正文。`execution.*` 提供模型目录、只读生成、工作区解析、准备/启动、任务/历史/feed、可见确认、控制、交付与归属限定快照。宿主注入插件 key；来源 `private` 是不透明业务元数据。调度和助手规则由插件实现，不写入宿主自动化目录。

ReactPanelProps 提供公共 `ui.Chat` 与可选 `route`。受控 Chat 接收 messages/draft/onDraft/onSend/onStop/renderMessage/toolbar。`work.navigate` 导航本插件页面，`work.panes` 提交本插件任务视图，`work.paneState` 上报草稿和交付弹层。应用服务登记 `service.presentation` 的 panel/allocate 后，宿主刷新任务，无需菜单保持挂载。

只读查询通过 `queries: [{id,title,panel,methods}]` 声明白名单。调用重新校验目标版本、信任、功能开关与统一能力授权。

React 页面通过 `work.host.call('work.openTaskPane', { task })` 打开任务，通过 `work.host.call('work.navigate', { route })` 在同一页面内更新路由。插件拥有任务业务，宿主核对执行身份与窗口可见性。

## 公共聊天动作、引用与调用上下文

受控 `ui.Chat` 必须提供 `messages`、`draft`、`onDraft` 与 `onSend`。`onStop`、`onRetry(messageId)` 和 `reply` 是可选能力：没有处理回调就不显示对应入口。提供重试后，宿主先按消息状态禁用，再调用可选的 `canRetry(messageId)` 判断业务条件。消息插件的任务重试继续使用自己的业务规则，不声明通用重试。

引用通过 `reply: { target, onChange }` 受控，`target` 为 `WorkChatReplyTarget | null`，结构为 `{ messageId, author: 'user' | 'agent', excerpt, agentLabel? }`。点击公共回复入口只更新目标，发送通过 `onSend(value, context?)` 的 `context.replyTo` 传入结构化引用，正文保持用户输入。插件负责把公共 ID 映射为业务身份、取消引用、切换会话时清理目标，并在成功后清除、失败时保留引用。宿主不自动推断业务序号或任务身份。

`renderMessage(message)` 在用户消息和助手消息下方各调用一次，用于业务引用、卡片等附加内容。声明式聊天继续使用现有文本 provider 协议，由共享格式化函数把引用转为最多 1600 字符的 Markdown 引用，再附上问题；两种入口共用聊天适配器和展示组件。

声明式聊天的范围变更、模型配置与刷新共用一个配置队列。写入串行，未发送的控件变更合并为最新目标，刷新保留待写模型。只有当前页面最新代次可以提交配置或错误；配置未完成或失败时禁止发送。隐藏使旧结果失效，恢复后重新读取；已发出的配置写入先完成，再读取确认结果。卸载、项目或插件身份变化会释放旧队列，旧修订不能清空新会话历史。

声明式 provider 通过与普通面板相同的连接分发路径调用，固定 provider 白名单、页面实例和取消上下文继续校验。应用级 Worker 获得当前已验证连接的 `context.panel.windowId` 与窗口作用域；关闭一个页面只取消该页面请求，关闭启动窗口不停止应用服务。普通 Worker 继续受原窗口作用域限制。

应用服务在无前台连接时也可按当前 Worker 身份及 `workspace:read` 统一授权读取目录，不依赖启动窗口。`project.roots` 返回全部有效项目，`project.linked` 返回选择的子集；独立后台自动化动作仍仅支持 `project.roots`。撤销权限、项目移除、替换插件继续使相关进程及旧请求失效。排空期间仍可读取、答复、审批和停止已有任务。

公共类型以 [SDK 源码](../../packages/plugin-sdk/src/sdk.ts) 为准。开发时使用随当前版本提供的模板；交付前验证生成资源及清单，避免混用其他协议的开发包。

### 原生工作区聊天与读取接口

受信任的 React 面板通过 `work.host.call('work.openChat', input)` 传入 `WorkWorkspaceChatInput`，取得 `groupId` 和 `tabId`，交给 `ui.WorkspaceChat` 展示宿主聊天。输入包含插件私有 `id`、`title`、`path`，可选 `branch`、`agent`、`model`、`effort` 及最多 24 条参考消息。同一插件、工作区和 ID 可复用会话。打开仅带入参考内容，不会自动发送。`WorkspaceChat` 只展示当前面板通过该调用取得的会话。

`work.context` 返回当前工作区的 `path`、`branch`，`work.chooseProject` 由用户选择已登记项目，两者都需要 `workspace:read`。这些方法通过 `work.host.call` 调用，需要 `plugin.request` 通道。

### 从摘要打开一条历史会话

1. 让受信任的 React 页面向本插件的应用级 Worker 请求历史列表。在该面板请求的处理函数里调用 `work.host.call('execution.sessions')`。需要本机窗口连接和 `chat:read`。无人值守的后台任务不能代替页面取得引用。
2. 每条摘要包含 `sessionRef`、`id`、`agent`、`title`、`projectPath` 及最多 4 条消息，每条最多 200 个字符。没有日志文件路径。将 `sessionRef` 原样交回发起请求的面板。
3. 用户选中某条摘要后，同一 React 面板调用 `await work.host.call('work.openSession', { sessionRef })`。Work 查找并显示原会话；成功只返回 `{ opened: true }`。不能提交本机路径，也不能用标题或会话 ID 替代引用。
4. [引用](../../internal/backend/plugin_sessions.go)只属于当前面板最近一次查询的列表，有效期为 15 分钟。原记录变更、被删除、切换项目、关闭面板、撤权或过期后，提示用户刷新列表，重新选择；重新授权也不能让旧引用复活。

## 菜单栏与托盘扩展

应用级可信 Worker 可以声明 `contributes.trayItems`，并通过 Worker 专用的 `tray.update` 动态更新菜单。macOS 在菜单栏显示 Work 图标，Windows/Linux 复用同一套托盘菜单；各插件功能按插件名称分组，并沿用信任与逐项开关。后台停止时入口禁用，停用或卸载插件时移除菜单。

声明格式、类型、能力检测和排空约定见 [SDK 菜单栏与托盘扩展](../../packages/plugin-sdk/README.md#菜单栏与托盘扩展)。
