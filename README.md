[![Work · 多个智能体，一个工作台](docs/assets/work-banner.webp)](https://ttt-white.github.io/work/)

<p align="center">
  <a href="https://ttt-white.github.io/work/#downloads"><strong>下载 Work</strong></a> ·
  <a href="https://ttt-white.github.io/work/#workspace">工作台预览</a> ·
  <a href="https://github.com/ttt-white/work/releases/latest">GitHub Releases</a> ·
  <a href="CHANGELOG.md">更新日志</a> ·
  <a href="https://github.com/ttt-white/work/issues">反馈问题</a>
</p>

# Work

Work 是一款多智能体开发工作台，默认提供 macOS Apple 芯片和 Windows x64 安装包，源码保留 Linux 等平台兼容。你可以把一个需求拆给 Codex、Claude、Pi 和 Antigravity，让它们在独立的 Git 工作树里并行开发。回到同一个窗口，查看对话、终端和文件差异，决定哪些改动可以合并。

[快速开始](#快速开始) · [并行开发示例](#并行开发示例) · [GitHub PR](#github-pr) · [插件](#插件) · [远程访问](#远程访问) · [源码开发](#源码开发)

## 快速开始

### 1. 安装桌面应用

在[下载中心](https://ttt-white.github.io/work/#downloads)选择系统和处理器架构。首次下载建议核对同一版本的 [SHA256SUMS](https://github.com/ttt-white/work/releases/latest/download/SHA256SUMS)。

| 系统                  | 如何选择                             | 安装说明                                                    |
| --------------------- | ------------------------------------ | ----------------------------------------------------------- |
| macOS 13+             | 在「关于本机」确认 Apple 芯片        | 打开 DMG，将 Work 拖入「应用程序」。应用尚未经过 Apple 公证 |
| Windows 10 1809+ / 11 | 在「设置 → 系统 → 系统信息」确认 x64 | 运行 EXE 安装包。需要 WebView2，安装包尚未进行发行商签名    |

### 2. 连接智能体

打开「设置 → 智能体」。任选一个智能体，按界面提示在本机安装对应的命令行工具并登录。刷新状态，选择默认智能体、打开方式和权限。模型服务和账号由各自的提供方管理。

### 3. 打开项目

点「添加项目 → 浏览文件夹…」选择本机 Git 仓库，或用「从 URL 克隆…」拉取项目。先在聊天里试一个只读任务，例如「找到全局搜索的入口和测试文件，说明快捷键在哪里注册」。

在本机桌面端打开「消息 → Work Bot」即可提问。选择项目后，明确的执行请求默认按只读权限派单。需要先看分工时，可在「Work Bot 设置 → 本机」开启「派单前先确认建议」。消息页右上角可打开收件箱和 Work Bot 设置，右侧面板支持折叠和调宽。收件箱可处理提问和交付，输入框的「＋」可创建协作卡片或自定义任务，话题右上角可设置定时跟进。详见 [Work Bot 使用说明与九格执行规则](docs/archive/work-bot-plan.md) 和 [Bot 场景对照与界面实测](docs/archive/work-bot-migration.md)。

![Work 桌面工作区，左侧切换项目和工作树，中间查看 Codex 回复，右侧浏览项目文件](homepage/public/workspace.webp)

<details>
<summary>安装校验、自动更新与旧版迁移</summary>

- **校验安装包**　在 macOS 运行 `shasum -a 256 文件名`，在 Linux 运行 `sha256sum 文件名`，在 Windows PowerShell 运行 `Get-FileHash 文件名 -Algorithm SHA256`。将输出与该版本的 `SHA256SUMS` 比较。
- **更新**　在「设置 → 通用 → Work 更新」手动检查。支持自行更新的安装默认会在启动后及运行期间每天检查一次。开启自动下载并安装后，Work 会验证更新签名，下次启动使用新版本。通过系统包管理器安装的版本请从原渠道更新。
- **本地凭据**　从 0.3.6 起，Work 不再读写系统钥匙串。远程连接凭据保存在用户配置目录，旧版设备需要重新配对，并重新设置共享或中继；旧配置与钥匙串项目保留原状。新版测试运行包也使用本地凭据，已有测试账号需重新保存。
- **配置与草稿**　新安装使用 `com.ttjl.work`。只有旧版 `com.ttjl.chat` 目录时，Work 会沿用其中的项目和插件；旧版远程凭据不会自动导入。两处同时存在时优先使用新目录，不自动合并。相同 WebView 存储空间内的旧偏好和草稿会迁移。系统可能分配新的存储空间，升级前请先保存未发送的草稿。
- **旧版工具**　命令行工具现名为 `work`，新配对链接以 `work://pair/v1#` 开头。旧版配对链接仍可读取。

</details>

## 并行开发示例

以给项目添加全局搜索为例，在本机项目的聊天框输入以下指令。

```text
/orchestration 为项目添加全局搜索。分成搜索逻辑、快捷键和回归测试三个任务，分别使用独立工作树。先约定调用接口，再列出每项任务的验收条件。
```

1. **核对计划**　在「编排方式」选择「为每个工作者创建独立工作树」，确认项目和基础分支。也可以从「新建编排 → 工作流模板」开始。
2. **分配任务**　为每个工作者选择智能体、模型和权限。可以让 Codex 写搜索逻辑，Claude 处理快捷键，Pi 补回归测试。需要先拿到其他任务的结果时，在「等待完成」中选择依赖。
3. **启动和跟进**　点「确认并开始编排」。在原聊天查看进度，在「活动」处理待审批操作、待验收任务和失败提醒。
4. **验收交付**　逐个工作者查看变更、运行检查，或请其他智能体交叉审查。编排结束后保留各工作树，合并和推送由你决定。

| [工作区看板](homepage/public/board.webp) | [代码审查](homepage/public/review.webp) |
| --- | --- |
| ![工作区看板中的待办、进行中和待审查分支](homepage/public/board.webp) | ![按文件查看搜索组件的 Git 增删行](homepage/public/review.webp) |
| 按状态查看各个分支，切换工作区继续对话。 | 查看文件差异，在 Git 图谱比较提交并标记已审阅的文件。 |

**重复任务**可以放进「自动化」。选好智能体、项目和执行计划后，比较各次运行结果。插件还可以在任务成功后收集结果，生成工作日志。

**命令行**可以单独[下载 Work CLI](https://ttt-white.github.io/work/#downloads)。解压后把 `work` 或 `work.exe` 加入 `PATH`，先启动同一用户下的 Work 桌面应用，再在项目目录执行以下命令。详见 [CLI 使用说明](scripts/release/CLI.md)。

```sh
work orchestration --help
work skills --help
```

## GitHub PR

1. 右键侧栏里的项目名，选「连接 GitHub」，也可以进入「设置 → Git 与代码审查 → 项目拉取请求」。选择远端或填写 `owner/repo`、HTTPS、SSH 地址。使用 fork 时，选接收 PR 的目标仓库。
2. GitHub.com 公开仓库可免登录读取。访问私有仓库、查看 CI 和审查状态或合并 PR 时，在本机运行 `gh auth login --hostname github.com --web`，随后刷新。GitHub Enterprise 需先通过 GitHub CLI 登录对应主机，并使用已有的项目远端。
3. 右键项目选择「查看 GitHub PR」，按编号、标题、作者或分支搜索。打开进行中的非草稿 PR，选择仓库允许的合并方式，核对账号、目标分支、提交和检查结果后点「确认合并」。**这会直接更新 GitHub 上的目标分支。**

<details>
<summary>同步、通知和源代码管理入口</summary>

- Work 优先选择 `origin`，其次是 `upstream`。更改 Git 远端不会自动切换订阅。关联和已读状态保存在本机，Work 通过 GitHub CLI 使用当前登录账号，不保存令牌或 PR 标题、作者和分支。
- 每个项目会同步最近更新的 50 个 PR 和最近更新的 50 个未关闭 PR，并对结果去重。登录后约每 2 分钟同步，公开免登录时至少间隔 5 分钟。项目较多或遇到限流时，间隔会延长。列表底部可跳到 GitHub 查看全部记录。
- 首次同步不提醒历史记录。后续更新可在「活动 → GitHub PR」中查看。需要后台提醒时，在项目设置中打开「桌面通知」。标记已读、更换仓库和断开关联只影响 Work。
- 源代码管理中的 GitHub 入口默认隐藏，PR 同步、通知和项目右键菜单仍可使用。点「所有更改」右侧的「…」勾选「显示 GitHub 入口」，同一项目的工作树共用设置。
- 在「设置 → Git 与代码审查」可以开启「未关联时显示『连接 GitHub』」。项目单独设置的「显示」或「隐藏」优先。要恢复全局设置，在「项目设置 → GitHub 拉取请求」将入口改回「默认」。

</details>

<details>
<summary>合并方式、分支清理和异常处理</summary>

- 合并方式包括创建合并提交、压缩并合并、变基并合并。Work 提交前会复查权限、审查和分支规则，并要求 GitHub 校验来源提交 SHA。
- 同一仓库的 PR 默认勾选「合并后删除远程来源分支」。Work 确认合并成功后才会删除，保留本地分支和工作树。可为本次操作取消勾选，GitHub 自身的自动删除设置仍会生效。
- Work 会保留跨仓库 PR 的来源分支、默认分支、目标分支及其他进行中 PR 使用的分支。新提交、权限或保护规则阻止删除，或无法确认删除结果时，会单独说明原因，保留合并状态。
- 遇到新提交、冲突或审批不足，处理后刷新列表。需要合并队列时使用「在 GitHub 查看」。网络中断导致结果不明时，先核对 GitHub 上的状态，Work 不会自动重试合并。

</details>

## 插件

[插件能做什么，哪些功能已经跑通](docs/guides/plugin-design-and-capabilities.md) · [插件安装与权限](docs/guides/work-plugin.md) · [SDK 开发指南](packages/plugin-sdk/README.md)

在本机桌面端从侧栏或「设置 → 插件」打开市场。默认订阅的 [Work 插件目录](https://github.com/ttt-white/work-plugin)包含钉钉助手、TAPD、工作日历和构建中心。安装前请核对来源和权限。也可在「插件设置 → 目录来源」管理订阅，或从本地文件夹、Git URL 添加插件。

在「详情 → 插件功能」分别开关聊天任务、右侧的「侧栏面板」和左侧的「菜单面板」。停用插件会保留这些选择。文件图标主题可在「设置 → 外观 → 文件图标主题」切换，应用到文件树、标签、搜索结果和 Git 更改列表。

> 卸载会移除插件设置和授权，保留私有键值数据。旧格式插件升级后会停用并保留数据。升级会移除内置「转为任务」和旧版 Orca 目录，已保存的独立自动化继续运行。

### 开发自己的插件

进入「插件 → 添加插件 → 插件开发公共包」。可以下载离线 ZIP，也可以填写名称和唯一 ID，选择菜单渲染方式后点「生成到当前项目」。Work 在 `plugins/<id>/` 下生成示例，保留已有目录和修改。

仓库中的 [`work-plugin`](packages/plugin-sdk/package.json) 使用一份 [`work-plugin.json` v2 清单](packages/plugin-sdk/src/work-plugin.json)声明权限、面板、菜单页面、命令和设置。旧版双清单和 Orca 插件无法加载。

| 菜单渲染方式 | 适用场景 | 示例入口 |
| --- | --- | --- |
| 沙箱 iframe（默认） | 在独立页面中运行，已有 iframe 插件可以继续使用 | [`ui/page.tsx`](packages/plugin-sdk/ui/page.tsx) |
| [声明式界面](packages/plugin-sdk/README.md#声明式界面) | 用 JSON 配置内置的笔记、清单、表单或只读仪表盘 | [`src/note.json`](packages/plugin-sdk/src/note.json) |
| [宿主 React](packages/plugin-sdk/README.md#选择-iframe-或宿主-react) | 使用宿主 React 和 Hooks，可访问工作台数据与本机接口。安装后默认信任，可在插件详情中撤销 | [`ui/notebook.react.tsx`](packages/plugin-sdk/ui/notebook.react.tsx) |

<details>
<summary>运行「随手记」、调试界面和打包</summary>

1. 点「加载插件」。打开「插件面板 → 随手记」保存一条便签，在左侧菜单打开整页查看同一份内容。也可以在聊天中输入 `/quick-note 明天复查搜索测试` 生成任务草稿。运行结果留在聊天中，不会自动保存到便签。
2. 在生成的插件根目录使用 [`$work-plugin-ui`](packages/plugin-sdk/.agents/skills/work-plugin-ui/SKILL.md) 辅助开发。声明式菜单可直接编辑 `src/note.json`。修改 TSX 前运行 `pnpm install --frozen-lockfile` 和 `pnpm dev`，监听右侧 `ui/panel.tsx` 和左侧 `ui/notebook.react.tsx`。默认 iframe 通过 `ui/page.tsx` 挂载相同的笔记组件。Work 从 `src/` 重载界面。
3. 三种模式均复用当前项目最近访问的 4 个已连接菜单页。超出容量后，声明式页面和新版随手记可从内存恢复草稿。切换项目、停用或更新插件会清理缓存，请及时保存。

以下命令在 **Work 仓库根目录**执行。

```sh
pnpm plugin:typecheck  # 检查组件规范、类型和示例
pnpm plugin:test       # 验证组件规则、离线包和项目生成
pnpm plugin:build      # 生成含开发 Skill 的 plugins/<id>/
pnpm plugin:pack       # 在 build/plugins/ 生成开发包 ZIP
```

仓库只忽略默认示例 `plugins/quick-note/`。自己的插件请使用唯一 ID。通过 `automationActions` 可以为已有自动化添加[成功动作或生成当天工作总结](packages/plugin-sdk/README.md#给已有自动化添加成功动作)。声明工作日志权限的插件安装后默认获得授权，从授权时开始记录，卸载后仍保留本机日志。

</details>

## 远程访问

| 设备 | 连接方式 |
| --- | --- |
| 另一台电脑 | 客户端安装同一版本的 Work；Windows 主机可只装无界面程序。在「设置 → 远程主机 → 添加主机 → Windows 无界面主机」复制 PowerShell 命令到 Windows，核对指纹后导入授权，自动配置当前用户登录自启。支持局域网直连、[自建 Linux 中继](deploy/work-relay/README.md)和自动选择 |
| 手机浏览器 | 在中继服务器部署[手机网页与接入服务](deploy/work-mobile/README.md)，确认电脑显示「中继已连接」后生成配对链接。用手机扫码，核对两端指纹并授权。仅局域网模式不生成手机二维码 |

配对成功后默认拥有完整远程工作区权限，无需逐项开启功能授权。添加项目可浏览所有磁盘、隐藏目录或填写任意绝对路径，访问范围遵循主机运行账户的系统权限。文件、Git、终端、AI、编排和自动化均在主机执行。关闭安装终端或锁屏仍可连接；注销、休眠或关机会离线。只授权可信设备，妥善保管配对链接。经电脑授权后，手机可跟进任务、答复提问、处理审批或暂停和继续编排。在仓库运行 `./deploy/work-relay/build.sh` 可将 Linux 中继打包到 `build/remote/`。

## 本地笔记本

打开和编辑 `.ipynb` 文件无需 Python。执行代码时，选择已安装 `ipykernel` 和 `jupyter_client` 的解释器。Work 会从笔记本所在目录向上查找到项目根目录的 `.venv`，并列出 `PATH` 中的 Python。确认信任后，内核以当前用户的权限运行。

按 <kbd>Shift</kbd> + <kbd>Enter</kbd> 运行当前单元格。切换标签页会保留变量，重启或关闭内核会清空变量。输出先进入编辑草稿，保存文件后写入笔记本。

## 源码开发

源码和发行版本统一维护于公开仓库 [ttt-white/work](https://github.com/ttt-white/work)，采用 [MIT 许可证](LICENSE)。第三方资源沿用各自许可，相关声明保留在资源目录中。

桌面端使用 [MyGo](https://mygo.run/zh/docs/getting-started)、React 19、TypeScript、Vite 和 Tailwind CSS 4。需要 [Go 1.27.5 或更高版本](go.mod)、Node.js 24+、pnpm 10+、Git 和平台对应的 WebView。macOS 自带 WKWebView，Windows 需要 WebView2；Linux 源码构建需要 GTK 4.14+ 和 WebKitGTK 6.0。无界面 Windows 主机无需 WebView2，见[主机说明](scripts/host/README.md)。

```sh
git clone https://github.com/ttt-white/work.git
cd work
pnpm install --frozen-lockfile
pnpm dev          # 运行桌面应用，启动 Vite 热更新
```

| 任务                    | 命令                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| 仅启动桌面端的 Web 界面 | `pnpm dev:web`，默认端口 `9000`                                                           |
| 构建前端或桌面安装包    | `pnpm build:web` 或 `pnpm build`，桌面产物在 `build/<os>-<arch>/`                         |
| 重新生成 Go 服务绑定    | `pnpm generate`                                                                           |
| 类型和代码检查          | `pnpm typecheck`、`pnpm lint`                                                             |
| 移动端开发              | `pnpm dev:ios`、`pnpm dev:android`                                                        |
| 开发和构建官网          | `pnpm dev:homepage`，默认端口 `9173`。执行 `pnpm build:homepage` 输出到 `build/homepage/` |

`pnpm dev:mac` 和 `pnpm dev:desktop` 是 `pnpm dev` 的别名，`pnpm build:desktop` 是 `pnpm build` 的别名。

<details>
<summary>Windows 10 / 11 x64 构建和验收</summary>

```powershell
pnpm dev:windows       # 在 Windows 上启动开发模式
pnpm build:windows     # 构建适用于 Windows 10 / 11 的 x64 安装包
pnpm check:windows     # 检查架构、前端和安装包摘要
pnpm test:windows      # 在 Windows 10 1809+ / 11 x64 上运行原生测试
```

默认安装包位于 `build/windows-amd64/`；`pnpm build:host` 另生成 `build/host/` 下的独立主机 ZIP。交叉打包需要 `makensis`。缺少 WebView2 时安装器会提示获取运行时，静默模式返回错误码 `2`。Git 功能需要 Git for Windows。端口面板只允许停止当前窗口启动且归属明确的服务子进程。默认仅发行 x64，详见 [Windows 兼容计划](docs/plans/windows-compatibility-plan.md)。

</details>

### 项目结构

[文档导航](docs/README.md) · [开发与目录规范](docs/guides/development.md) · [目录整理计划](docs/plans/repository-cleanup-plan.md)

| 路径 | 用途 |
| --- | --- |
| [`main.go`](main.go) 和 [`mygo.config.ts`](mygo.config.ts) | 桌面入口、`mygo.Bind` 服务绑定、应用标识和打包配置 |
| [`internal/backend/`](internal/backend/) | 工作区、智能体编排、自动化和桌面服务 |
| [`internal/dictation/`](internal/dictation/) | 原生语音模块及绑定 |
| [`src/`](src/) | React 工作台和手机界面。修改 Go 服务后重新生成 `src/mygo.ts`，请勿手工编辑生成文件 |
| [`src/chat/features/`](src/chat/features/) | 桌面功能按业务组织，组件与逻辑分别放在功能内的 `components/` 和 `lib/`；跨功能复用放在 `src/chat/shared/` |
| [`packages/work-ui/`](packages/work-ui/) | 公共控件维护源。更新后运行 `pnpm ui:sync` 和 `pnpm ui:check` |
| [`packages/plugin-sdk/`](packages/plugin-sdk/) | 插件清单、SDK 和示例 |
| [`homepage/`](homepage/) | 独立官网。构建时通过[发布目录](scripts/release/catalog.mjs)生成各平台下载链接 |
| [`scripts/`](scripts/) | 构建、检查、主机安装、性能、发布工具 |
| [`tests/`](tests/) | 单元测试和浏览器用例按功能归类，Go 集成测试在 `tests/go/` |

实际配置保存在本地 `.env`，可参考 `.env.example`。如需 Apple Design 或 shadcn 技能，运行 `pnpm skills:restore`。项目自带专用技能，常规安装与 CI 无需恢复外部技能。

### 运行测试

```sh
pnpm test:unit
pnpm plugin:pack
go test -count=1 ./...

# 浏览器测试使用生产构建。首次运行需安装浏览器。
pnpm exec playwright install chromium webkit
pnpm build:web
pnpm build:mobile
pnpm build:homepage
pnpm test:browser
# 只验证官网时，构建官网后运行 pnpm test:homepage

# 可选。使用装好笔记本依赖的独立环境验证内核执行、中断和退出。
WORK_TEST_NOTEBOOK_PYTHON="$(pwd)/.venv/bin/python" go test -count=1 -run '^TestNotebook' ./tests/go
```

本地官网预览采用检出的源码版本。GitHub Pages 构建时读取已发布的正式版，并核对下载文件。版本准备、签名、校验和部署步骤见[发布与官网部署指南](docs/guides/releasing.md)。
