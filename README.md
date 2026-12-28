# Work

[官网](https://ttt-white.github.io/work/) · [下载桌面应用和工具包](https://ttt-white.github.io/work/#downloads) · [GitHub Releases](https://github.com/ttt-white/work/releases/latest) · [更新日志](CHANGELOG.md)

Work 是一款多智能体开发工作台。你可以让 Codex、Claude、Pi 和 Antigravity 在独立的 Git 工作树中处理不同任务，再回到同一个窗口查看文件、终端、代码差异和 GitHub 拉取请求。桌面端使用 [MyGo](https://mygo.run/zh/docs/getting-started)、React 19、TypeScript、Vite 和 Tailwind CSS 4 构建。

![Work 桌面工作区与智能体对话](homepage/public/workspace.webp)

## 安装与更新

1. 在[下载中心](https://ttt-white.github.io/work/#downloads)选择系统和处理器架构。macOS 提供 Apple 芯片和 Intel 版本，Windows 与 Linux 提供 x64 和 ARM64 版本。Linux 的 DEB、RPM 包也可从[发布页](https://github.com/ttt-white/work/releases/latest)获取。
2. 在本机安装并登录需要的智能体命令行工具。启动 Work，打开项目，在「设置 → 智能体」检查可用状态。
3. 在「设置 → 通用 → Work 更新」检查新版本。支持自行更新的安装默认会在启动后和运行期间每天检查，可选择自动下载并安装。应用在安装前验证更新签名，下次启动使用新版本。通过系统包管理器安装的版本请通过原渠道更新。

macOS 版未经 Apple 公证。首次从临时签名版升级到固定自签名版时，钥匙串可能会再次请求授权。确认请求来自受信任的 Work 后，选择「始终允许」，后续使用同一证书的更新就能沿用授权。Windows 安装包未进行发行商签名。请从本仓库的发布页下载，并核对同一版本的 [SHA256SUMS](https://github.com/ttt-white/work/releases/latest/download/SHA256SUMS)。

[命令行工具](scripts/release/CLI.md)、[插件开发包](packages/plugin-sdk/README.md)和 [Linux 中继工具包](deploy/work-relay/README.md)均可单独下载。开发者可参阅[发布与官网部署指南](docs/releasing.md)。

## 从旧版升级

新安装使用 `com.ttjl.work`。若只有旧版配置目录，Work 会继续在原位置读取项目、插件和远程配置。两个目录同时存在时，优先使用新目录，不自动合并。桌面端在同一 WebView 存储空间内会迁移旧偏好和草稿，系统为新应用分配独立存储时，建议在升级前先保存未发送的草稿。

命令行工具改为 `work`，配对链接使用 `work://pair/v1#`。Work 仍可读取旧版配对链接。自建中继或手机网页的部署脚本、服务名和环境变量请参见[中继部署说明](deploy/work-relay/README.md)和[手机端部署说明](deploy/work-mobile/README.md)。

## 接收和合并项目的 GitHub PR

在本机桌面端右键侧栏中的项目名，选择「连接 GitHub」。也可以从「设置 → Git 与代码审查 → 项目拉取请求」进入当前项目的设置。

1. 选择 Git 远端（默认优先选中 `origin`，其次是 `upstream`），或手动填写 `owner/repo`、HTTPS 地址或 SSH 地址。使用 fork 时，请选择接收 PR 的目标仓库。
2. GitHub.com 公开仓库可以免登录读取。合并 PR、访问私有仓库或查看 CI 和审查状态时，先在本机终端运行 `gh auth login --hostname github.com --web`，登录后点刷新。GitHub Enterprise 需先在 GitHub CLI 登录对应主机，并使用项目中已有的远端。
3. 连接后，右键项目选择「查看 GitHub PR」。可按编号、标题、作者和分支搜索，也能筛选未读、待我审查、已合并等状态。工作树上匹配到的 PR 编号可直接在浏览器打开。

Work 运行期间会按项目定期拉取最近更新的 50 个 PR，以及最近更新的 50 个未关闭 PR，合并重复项。已登录时约每 2 分钟同步一次，公开免登录时至少间隔 5 分钟，项目较多或遇到限流时会延长。列表底部可以跳转到 GitHub 查看全部 PR。

首次同步不会提醒历史记录。之后的新增和更新会出现在「活动」中，选择「GitHub PR」筛选可查看全部已同步记录。可在项目设置中打开「桌面通知」，Work 在后台时会提示项目名和更新数量。

关联和已读状态保存在本机。Work 通过 GitHub CLI 使用当前登录账号，不保存令牌或 PR 标题、作者、分支。修改 Git 远端不会自动切换订阅。标记已读、更换仓库和断开关联只影响 Work。

### 源代码管理中的 GitHub 入口

GitHub 入口默认隐藏，关联仓库后也不会自动显示。隐藏入口不影响 PR 同步、通知或右键查看 PR。

- **当前项目**　点「所有更改」右侧的「…」，勾选「显示 GitHub 入口」。此设置在本机保存，同一项目的所有工作树共享。
- **未关联项目**　如需显示连接提示，可在「设置 → Git 与代码审查」开启「未关联时显示『连接 GitHub』」。
- **恢复默认**　在「项目设置 → GitHub 拉取请求」中将「源代码管理中的 GitHub 入口」改回「默认」。单独选择的「显示」或「隐藏」优先于全局设置。

### 合并 PR

在进行中的非草稿 PR 右侧点「合并」。选择仓库和目标分支允许的方式（创建合并提交、压缩并合并、变基并合并），核对账号、仓库、分支、提交和 CI 提示后点「确认合并」。此操作会直接更新 GitHub 上的目标分支。

同一仓库的 PR 默认勾选「合并后删除远程来源分支」。Work 只在确认合并成功后删除该分支，保留本地分支和工作树。可以为本次合并取消勾选，GitHub 自身的自动删除设置仍然生效。

Work 会保留跨仓库 PR 的来源分支、默认分支、目标分支以及仍有其他进行中 PR 使用的分支。若来源分支有新提交、权限或保护规则限制删除，或无法确认删除结果，Work 会单独说明原因，并保留已合并状态。

Work 在提交前复查权限、审查和分支规则，并要求 GitHub 校验来源提交 SHA。遇到新提交、冲突、缺少审批等情况，请处理后刷新列表。如需合并队列，请使用「在 GitHub 查看」。如果网络中断导致结果不明，先核对 GitHub 上的状态，Work 不会自动重试合并。

## 插件

从侧栏或「设置 → 插件」进入插件市场。Work 默认订阅 [Work 插件目录](https://github.com/ttt-white/work-plugin)，可以搜索钉钉助手、TAPD、工作日历和构建中心。插件需自行确认安装。可在「插件设置 → 目录来源」管理订阅，或在「添加插件」选择本地文件夹或 Git URL。详见[插件安装、权限和开发示例](docs/work-plugin.md)。

在已安装插件的「详情 → 插件功能」中，可分别开关聊天任务、右侧的「侧栏面板」和左侧菜单中的「菜单面板」。点「打开页面」进入完整页面。关闭插件总开关会保留各项选择。

升级会移除内置「转为任务」和旧版 Orca 目录。已经保存的独立自动化不受影响。旧格式插件会停用，保留本机数据。卸载插件会清除它的私有存储，请按需先备份。

### 开发自己的插件

打开「插件 → 添加插件 → 插件开发公共包」。点「下载公共包」可离线下载完整 ZIP，其中包含 [work-plugin-ui 开发 Skill](packages/plugin-sdk/.agents/skills/work-plugin-ui/SKILL.md)、React 19 与 shadcn/ui 组件、TypeScript 接口、便签面板、聊天命令、构建脚本和[开发指南](packages/plugin-sdk/README.md)。

`work-plugin` 1.6.0 将插件信息、权限、面板、菜单页面、命令和设置统一放在 [`src/work-plugin.json`](packages/plugin-sdk/src/work-plugin.json) 中。桌面端只接受这一份 v2 清单，不加载 Orca 插件或旧版双清单插件。

在本机项目中，可以填好插件名称和 ID，选择「菜单渲染方式」，点「生成到当前项目」。Work 会新建 `plugins/<id>/` 并保留已有目录。默认使用沙箱 iframe。选择[宿主 React](packages/plugin-sdk/README.md#选择-iframe-或宿主-react) 后，菜单可直接使用宿主 React 和 hooks。插件代码能访问工作台数据和本机接口，只有单独确认完全信任该版本后才会运行。两种模式均复用当前项目最近打开的 4 个已连接菜单页，已有 iframe 插件无需改动。

点「审核并加载」确认安装后，打开「插件面板 → 随手记」或用 `/quick-note` 生成笔记草稿。在插件根目录可用 `$work-plugin-ui` 辅助开发。首次开发先运行 `pnpm install --frozen-lockfile`，再用 `pnpm dev` 监听右侧面板 `ui/panel.tsx` 和左侧菜单整页 `ui/notebook.react.tsx`。默认 iframe 通过 `ui/page.tsx` 挂载相同的笔记组件。两处共用一份已保存的便签。Work 从 `src/` 重载界面。

```sh
pnpm plugin:typecheck  # 检查 shadcn 组件规范、TypeScript 接口与示例
pnpm plugin:test       # 验证组件规则、离线包和项目生成
pnpm plugin:build      # 生成含 Skill 的完整开发目录 plugins/<id>/
pnpm plugin:pack       # 在 build/plugins/ 生成与市场下载内容相同的 ZIP
```

仓库只忽略默认示例的生成目录 `plugins/quick-note/`。开发自己的插件时，请先改用唯一的 ID。再次生成时，相同内容会跳过，已有改动会保留。

公共包支持在 `work-plugin.json` 中声明 `automationActions`。用户可以在已有自动化中选择成功后接收结果或独立生成当天工作总结。跨项目日志需要单独授权，从授权时间开始记录，卸载后仍保留本机日志。详见[成功动作与工作日志面板](packages/plugin-sdk/README.md#给已有自动化添加成功动作)。

### 文件图标主题

从「添加插件 → 本地文件夹」选择图标主题包，或在已添加的目录中搜索图标主题。安装并启用后，文件树、标签页、搜索结果和 Git 变更列表会使用这套图标。可在「设置 → 外观 → 文件图标主题」切换，也可在插件详情页应用或恢复内置图标。早期版本中已启用但未选中的单一图标主题，在有安装记录且未手动调整过图标时会自动应用。

## 远程主机

两台电脑安装 Work 后，在「设置 → 远程主机」中开启共享和配对。支持局域网直连、通过自建中继跨网连接，以及自动选择。共享只适合可信设备，远程终端具有主机当前用户的权限。运行 `./deploy/work-relay/build.sh` 可打包独立的 Linux 中继，详见[部署、配对与断线恢复](deploy/work-relay/README.md)。

## 环境要求

- Go >= 1.27
- Node.js >= 24
- pnpm >= 10
- 当前平台所需的系统 WebView。macOS 自带 WKWebView，Linux 需 GTK 4.14+ 与 WebKitGTK 6.0，Windows 需 Microsoft Edge WebView2 Runtime。

### Windows 11

Windows 11 x64 优先验收，ARM64 同步构建并单独验收。安装器缺少 WebView2 时会提示获取运行时，静默模式返回错误码 `2`。Git 功能需安装 Git for Windows。端口面板只允许停止当前窗口启动且归属明确的服务子进程，其他服务只读。

```powershell
pnpm install --frozen-lockfile
pnpm dev:windows       # Windows 本机启动开发模式
pnpm build:windows     # 构建 x64 和 ARM64 两套安装包
pnpm check:windows     # 核对架构、前端和安装包摘要
pnpm test:windows      # 在对应架构的 Windows 11 上运行原生测试
```

安装包分别位于 `build/windows-amd64/` 与 `build/windows-arm64/`。交叉打包需要 `makensis`。平台差异、安装器测试、已验证范围和待验收项见 [Windows 兼容计划](docs/windows-compatibility-plan.md)。

## 开发命令

```bash
# 安装依赖
pnpm install

# 启动桌面应用开发模式（mygo dev + Vite 热更新）
pnpm dev

# 仅启动 Web 开发服务器（地址由 vite.config.ts 与 mygo.config.ts 统一配置）
pnpm dev:web

# 构建前端资源
pnpm build:web

# 构建桌面安装包（输出到 build/<os>-<arch>/）
pnpm build

# 根据 Go 绑定重新生成 TypeScript 客户端 src/mygo.ts
pnpm generate

# 仅做 TypeScript 类型检查
pnpm typecheck
```

`pnpm dev:mac`、`pnpm dev:desktop` 是 `pnpm dev` 的兼容别名，`pnpm build:desktop` 是 `pnpm build` 的兼容别名。移动端开发可使用 `pnpm dev:ios` 与 `pnpm dev:android`。

## 项目结构

```text
main.go                 Go 应用入口和 MyGo 服务绑定
internal/backend/       Go 应用逻辑、窗口生命周期和桌面服务
internal/backend/prompts/  前端预览和 Go 生成共用的 Git 提示词
internal/dictation/     MyGo 原生语音模块及生成的绑定
tests/go/               Go 测试（go test ./...）
tests/*.test.mts        前端单元测试
mygo.config.ts          MyGo 应用配置（名称、标识符、版本、前后端构建命令等）
go.mod / go.sum         Go 依赖
resources/icon.png      应用图标（1024×1024 PNG）
src/                    React 前端
src/mygo.ts             由 mygo generate 生成的类型安全客户端（勿手动修改）
vite.config.ts          Vite 配置（端口与 mygo.config.ts 的 devUrl 一致）
```

- 前端通过 `src/mygo.ts` 调用 Go 中 `mygo.Bind` 的服务，例如 `AppService.info()`。
- 修改 Go 绑定后运行 `pnpm generate`（`mygo dev` / `mygo build` 也会自动生成）。
- 应用名称、标识符（`com.ttjl.work`）、版本和打包配置在 `mygo.config.ts` 中调整。

## 本地笔记本

打开和编辑 `.ipynb` 文件无需 Python。运行 Python 单元格时，桌面端从笔记本所在目录向上搜索到项目根目录的 `.venv`，也列出 `PATH` 中的 Python。请选择已安装 `ipykernel` 和 `jupyter_client` 的解释器。应用只在确认信任后启动内核，代码以当前用户的权限运行。

在笔记本中按 Shift+Enter 运行当前代码单元格。切换标签保留变量，重启或关闭内核会清空变量。运行输出进入编辑草稿，随文件保存。

## 运行测试

```bash
go test -count=1 ./...
node --experimental-strip-types --test tests/*.test.mts

# 可选。使用已安装上述依赖的独立 Python 环境验证内核执行、中断和退出
WORK_TEST_NOTEBOOK_PYTHON="$(pwd)/.venv/bin/python" go test -count=1 -run '^TestNotebook' ./tests/go
```
