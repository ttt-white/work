# 发布 Work 与部署官网

源码、版本标签、发行包和官网统一维护于公开仓库 `ttt-white/work`，采用 MIT 许可证。下载、自动更新和官网地址保持不变。版本标签指向实际源码提交，签名私钥仅保存在受保护的 GitHub 环境中。

## 默认发行范围

默认只构建、验证和发布 macOS Apple Silicon（`darwin-arm64`）与 Windows x64（`windows-amd64`）两个目标的单架构安装包，发行目标固定，不随执行构建的电脑改变。同一 Windows 安装包须兼容 Windows 10 和 Windows 11，无需按系统版本分别打包。必要更新文件遵循相同范围。

不生成 Linux、macOS Intel、Windows ARM64 或 Universal 通用包。只有用户明确要求时才扩大平台或架构范围，缺少范围外的包不能阻塞发布。实际发布文件仍需完成包内容、签名、摘要和体积检查。

代码继续保持 macOS、Windows 和 Linux 兼容。共享代码需兼顾各平台的路径、命令和依赖，隔离平台专属实现，保留其他平台的实现与构建配置；涉及平台差异的修改应进行相应检查。

`pnpm release:build`、`pnpm release:verify` 和 Release CI 默认覆盖上述两个目标，并额外生成 Windows x64 无界面主机 ZIP、安装脚本及签名清单。仅在用户明确要求扩大范围时，设置 `WORK_RELEASE_ALL=1` 调用保留的六平台脚本能力；CI 矩阵也需相应扩展。

## 发行流程

Release 工作流在公开仓库完成并行构建、签名和全量校验，然后上传 `work-release` 构建产物。独立发布任务使用当前仓库的 `GITHUB_TOKEN` 上传发行包，只有该任务获得 `contents: write`。签名任务只获得读取权限和受保护环境中的更新私钥。维护者也可下载产物后，在对应源码标签执行发布脚本。

```sh
gh run download RUN_ID --repo ttt-white/work --name work-release --dir build/releases/v0.3.1
node scripts/release/publish.mjs v0.3.1
```

发布脚本核实仓库为公开状态、版本标签与本地 HEAD 一致，并在上传后再次核对标签。脚本不会创建或移动标签。旧正式版安装包原样迁移，逐个比对文件名、大小和 SHA-256，保证已有客户端下载及更新地址可用。

Intel 构建器使用固定的 NSIS 3.12 Homebrew 历史预编译包；`install-nsis.mjs` 校验下载摘要并实际生成一个安装器，避免最新 Homebrew 公式触发 CMake、MinGW 等依赖的源码构建。

## 发布正式版

先把待发布的功能和修复提交到 `main`。检查工作区，确保没有准备留在本机的文件，因为 `pnpm commit` 会暂存当前目录内的所有改动。以下用下一个补丁版本举例。

```sh
pnpm release:prepare 0.1.1
pnpm release:notes
git diff -- package.json CHANGELOG.md
pnpm commit
git tag -a v0.1.1 -m "Work 0.1.1"
git push --atomic origin main refs/tags/v0.1.1
```

- 准备命令更新根目录的 `package.json`，并在 `CHANGELOG.md` 顶部补齐新版本。生成日志时，脚本从当前分支可达的稳定版本标签中排除标为「未发布」的版本，收集其余标签中版本号最高者之后的改动。提交标题按功能、修复、性能等分类并去重，日期采用北京时间。已有的版本说明会保留。
- 直接提高 `package.json` 版本号并通过 `pnpm commit` 提交时，Lefthook 也会补齐缺失的条目。提交时建议用 `chore(release): 0.1.1`。单独提交版本号，能让脚本收集此前的全部功能提交。
- 正式版使用递增的 `X.Y.Z` 版本。插件 SDK 采用自己的版本号。标签必须为匹配的 `vX.Y.Z` 且提交已进入 `main`。CI 会拒绝版本不一致的标签，也不会覆盖已公开的版本。

[Release 工作流](../../.github/workflows/release.yml)运行测试，生成 Apple Silicon 与 Windows x64 桌面安装包、对应 CLI、Windows 无界面主机、SDK、中继包、安装脚本、签名清单和校验值，并保存为构建产物。发布脚本先上传到同一仓库的草稿，逐个比对服务器上的 SHA-256 摘要，全部通过才设为最新正式版。更新窗口和 GitHub 发布说明使用同一段更新日志。

### 并行构建与缓存

测试与前端准备同时执行；前端、SDK 和中继仅准备一次。准备完成后，macOS 与 Windows 两个任务分别构建 ARM64 与 x64 单架构版本；Windows 任务同时生成无界面主机包。构建器继续使用已验证的 `macos-26-intel`。分片收据绑定源码提交、版本、前端摘要和每个文件的摘要；汇总拒绝缺失、额外、篡改、混提交、混前端及重名资产，再运行所选目标的签名、桌面归档与主机 ZIP 白名单及 SHA256SUMS 校验。收据及准备目录仅作为任务输入，不进入发行资产。公开仓库的构建日志和产物可被访问，严禁将凭据放入其中。

`main` 推送运行相同测试和无发布凭据的两个目标编译来预热 Go 与 pnpm 缓存。各任务按工具链、锁文件和系统独立缓存，只有成功的 `main` 任务保存缓存；版本标签恢复默认分支缓存，不再在结束时保存无法供下一标签直接复用的缓存。预热跳过 DMG 和安装器，不生成正式签名分片、不触碰公开发行。main 连续推送会取消旧预热，正式标签仍串行发布。

前端任务上传严格限定的 dist、生成绑定、SDK 界面产物及构建收据，保留隐藏的 Vite 清单；不上传工作区、依赖目录或测试运行环境。已压缩的发行文件上传 artifact 时关闭重复压缩。构建结束会生成 `build/release-size-report.md`，在 Actions Summary 中列出所有下载包大小和相对上一正式版的差异，超过 30 MB 时附主要占用并发出 warning；报告留在构建日志，不混入发行包。

本机仍可执行 `pnpm release:build` 顺序生成完整发行。CI 分阶段入口为 `node scripts/release/build.mjs prepare`、`platform darwin|windows|linux`、`warm darwin|windows|linux`、`assemble`。准备目录与分片目录必须干净；正式平台构建仍要求更新私钥。手动发布前可运行 `node scripts/release/size-report.mjs` 生成同样的体积报告。

### 云端直接发布

在仓库中保留 `work-release` 和 `work-publish` 两个 environment，均限制为正式 `v*` 标签。`MYGO_UPDATER_PRIVATE_KEY` 只配置在 `work-release`，不会注入发布、测试或官网任务。公开仓库的标准 GitHub 托管运行器可用于免费构建，不自动启用付费运行器或提高账户支出限额。

独立发布任务使用 GitHub 自动提供的 `github.token`，通过 `GH_TOKEN` 传给 GitHub CLI，无需额外的跨仓库令牌。发布脚本只访问 `ttt-white/work`，保留草稿上传、逐项摘要验证、标签复核和禁止覆盖正式版的检查。Release 成功后触发 Homepage 工作流部署最新正式版官网。手工发布可使用已有的 `gh auth login` 登录，重新部署官网可在对应正式版本运行 `node scripts/release/deploy-homepage.mjs`。

若上传中断，检查 Actions 和同名草稿，确认没有不明资产，再重新运行失败的工作流。已正式发布的版本需要通过新版本修正，避免替换既有安装包或移动标签。

### 放弃失败的版本并改用新版本号

如果已经打了标签，但确定不再发布该版本，请先在 `CHANGELOG.md` 中给对应的版本标题追加 `（未发布）`，例如 `## [0.2.1] - 2026-12-28（未发布）`。逐一标记放弃的版本后再准备新版本。正文可简述失败原因。

日志生成器离线读取标题，跳过这些标签。比如 `0.2.0` 和 `0.2.1` 都标记为未发布时，`0.2.2` 会收集 `v0.1.1..HEAD` 的改动。如果没有可用的历史标签，则从首次提交开始收集。仅在正文中提及「未发布」不会改变选取范围。已标记的版本不能直接生成发布说明。

## 签名、构建与校验

- **包内容与体积**　遵循 [work-release 技能](../../.agents/skills/work-release/SKILL.md)。发布校验逐个检查本次发行范围内自动更新归档的资源白名单；全平台发行时覆盖六平台归档。夹带额外目录或文件时拒绝发布。主应用安装包或完整更新包超过 30 MB（30,000,000 字节）会输出提醒，发布前须向用户报告大小、相对上一正式版的变化及主要占用；不能用修改阈值代替排查。
- **可选组件**　测试运行包独立发布在插件仓库，不包含在主应用安装包与更新包中。`resources/*/work-testing` 即使在本机存在也必须排除，正式构建不下载该包。需要离线安装时，从 `ttt-white/work-plugin` 的 `testing-runtime-v0.1.1` 发行下载清单指定的 ZIP，放入 Work 配置目录的 `plugins/testing-web/incoming` 后在测试插件中准备共享运行环境；安装时验证固定大小和 SHA-256。
- [公开更新配置](../../scripts/release/updates.json)指定仓库、更新公钥和更新日志。应用标识为 `com.ttjl.work`。移动仓库、修改应用标识或更换公钥前需要规划旧版迁移，否则已安装的客户端可能收不到更新。
- GitHub 的 `work-release` 环境只允许 `v*` 标签，环境 Secret `MYGO_UPDATER_PRIVATE_KEY` 仅传入签名构建步骤。请妥善保管离线备份，避免把私钥写进代码、日志和产物。更新签名独立于 Apple 公证和 Windows Authenticode 签名。
- 完整本机构建需要 macOS、完整 Xcode、Go（版本见 `go.mod`）、Node.js、pnpm、NSIS、zip 和 unzip。执行 `pnpm install --frozen-lockfile` 后，使用安全的环境变量注入更新私钥并运行 `pnpm release:build`。产物写入 `build/releases/vX.Y.Z/`。运行 `pnpm release:verify` 可独立核对文件、版本、URL、双签名、日志及摘要，无需私钥。
- 安装包用户可核对发布页的 `SHA256SUMS`。macOS 使用 `shasum -a 256 文件名`，Linux 使用 `sha256sum 文件名`，Windows PowerShell 使用 `Get-FileHash 文件名 -Algorithm SHA256`。

### macOS 签名与本地凭据

从 Work 0.3.6 起，应用不再读写系统钥匙串。远程设备身份、授权和中继凭据直接保存在用户配置目录的 `remote.v2.json`；开发版使用 `remote.dev.v2.json`。文件采用原子替换，Unix 文件权限为 `0600`、目录为 `0700`，Windows 沿用用户配置目录的访问控制。凭据不再受系统钥匙串保护，同一账户下的程序和配置备份可以读取它们，请勿复制或公开整个配置目录。

旧版 `remote.v1`、`remote.dev.v1` 与钥匙串项目均保留原状，升级过程不会尝试读取密钥，因此无需迁移授权。旧版设备需要重新配对，并重新设置共享或中继；新文件损坏或不可读时停止共享，不自动覆盖或重建设备身份。相关测试运行包也改为按项目、测试入口隔离的本地凭据文件，已有测试登录与认证需要重新保存。

- **构建**　macOS 安装包和更新包均使用临时签名（ad-hoc），不查找证书、不导入 P12、不访问签名钥匙串。发布不再需要 `WORK_MACOS_CERTIFICATE_P12` 或 `WORK_MACOS_CERTIFICATE_PASSWORD`。保留 `MYGO_UPDATER_PRIVATE_KEY`，它用于独立验证自动更新来源。`pnpm dev` 的 MyGo 开发签名仍由框架管理。
- **签名校验**　MyGo 打包前签署原生库、内置命令行工具和 `Work.app`，再创建 DMG 和自动更新归档。发布脚本解开本次发行范围内的 macOS 更新包，验证完整代码签名、应用标识 `com.ttjl.work` 和 ad-hoc 签名类型。更新文件继续校验摘要及两份更新签名。应用未经过 Apple 公证，首次打开时仍可能出现系统的来源验证提示。
- **回归**　`node --experimental-strip-types --test tests/unit/build/macos-signing.test.mts` 无需证书即可验证应用及归档签名，并拒绝错误应用标识与资源篡改。Go 测试验证本地凭据重启恢复、文件权限、首次创建冲突、损坏文件处理，以及旧配置不被改动。

## 官网

[Homepage 工作流](../../.github/workflows/homepage.yml)在推送到 `main`、手动触发或 Release 工作流成功后构建官网。它读取最新已发布正式版并核对下载文件，执行 `audit-homepage.mjs` 拒绝源码、源映射及符号链接，再通过官方 Pages Actions 部署生成的静态文件。仅部署任务获得 `pages: write` 和 `id-token: write`，源码分支保持只读。仓库 Pages 的构建来源设为 GitHub Actions。

历史 `gh-pages` 分支保留迁移时的官网快照。新的发布流程从源码构建静态网站，不再向该分支写入提交。若需手动部署，可在 Actions 页面运行 Homepage，或在对应正式版本运行 `node scripts/release/deploy-homepage.mjs`，脚本会触发该工作流。

```sh
pnpm dev:homepage
pnpm build:homepage
pnpm exec playwright install chromium webkit
pnpm test:homepage
```

本地预览采用当前检出的版本。若要复现 Pages 构建，将 GitHub 最新正式版接口的响应保存为 JSON，并把文件路径设为环境变量 `WORK_SITE_RELEASE`。构建目录为 `build/homepage/`。用 `WORK_HOMEPAGE_URL=https://ttt-white.github.io/work/ pnpm test:homepage` 验证与当前版本对应的线上页面。

## Windows 无界面主机

`pnpm build:host` 独立构建 `build/host/work-host-X.Y.Z-windows-amd64.zip`，仅含无窗口的 `work-host.exe`、轻量 `work.exe`、固定摘要的 SQLite 库、说明和许可证。包不包含 WebView2、前端、Node、Git、AI CLI、测试环境或用户配置。使用现有更新私钥签署主机清单，绑定版本、ZIP URL/大小/摘要和安装脚本摘要。正式 Windows 分片会一起生成并校验这些文件；无私钥的本地构建不生成可发布清单。

Mac 向导只为当前正式版本存在且签名有效的主机包生成 PowerShell 命令；发布前显示「尚无可用主机包」。Windows 当前用户执行安装、核对 Mac 指纹、授权并注册 HKCU 登录自启，详见 [主机说明](../../scripts/host/README.md)。`pnpm test:host:windows ZIP路径` 在原生 Windows x64 上检查独立启动、身份保留、IPC、远程文件/Git/终端/AI；登录、锁屏、Windows 10/11 与异地网络仍须人工验收，Windows Server CI 不替代这些验收。
