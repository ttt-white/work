# 发布 Work 与部署官网

源码仅保存在私有仓库 `ttt-white/work-source`。公开仓库 `ttt-white/work` 只保存发行包、使用文档和编译后的官网；禁止向该仓库推送源码分支或源码标签。现有下载、更新及官网地址保持不变。两个仓库的同名版本标签分别指向各自的提交。

Release 工作流在私有仓库完成签名和全量校验，然后上传 `work-release` 构建产物，不授予签名任务跨仓库凭据。维护者下载后在对应源码标签执行发布脚本：

```sh
gh run download RUN_ID --repo ttt-white/work-source --name work-release --dir build/releases/v0.3.1
node scripts/release/publish.mjs v0.3.1
```

公开仓库中的版本标签由发布脚本创建，只指向发行文档。发布脚本会核实源码仓库仍为私有，且源码标签与本地 HEAD 一致。旧正式版安装包应原样迁移，并逐个比对 SHA-256，保证已有客户端继续更新。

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

[Release 工作流](../.github/workflows/release.yml)运行测试，生成六个桌面目标、CLI、SDK、中继包、安装脚本、签名更新清单和校验值，并保存为私有构建产物。维护者下载后执行发布脚本，先上传到公开发行仓库的草稿，逐个比对服务器上的 SHA-256 摘要，全部通过才设为最新正式版。更新窗口和 GitHub 发布说明使用同一段更新日志。

若上传中断，检查 Actions 和同名草稿，确认没有不明资产，再重新运行失败的工作流。已正式发布的版本需要通过新版本修正，避免替换既有安装包或移动标签。

### 放弃失败的版本并改用新版本号

如果已经打了标签，但确定不再发布该版本，请先在 `CHANGELOG.md` 中给对应的版本标题追加 `（未发布）`，例如 `## [0.2.1] - 2026-12-28（未发布）`。逐一标记放弃的版本后再准备新版本。正文可简述失败原因。

日志生成器离线读取标题，跳过这些标签。比如 `0.2.0` 和 `0.2.1` 都标记为未发布时，`0.2.2` 会收集 `v0.1.1..HEAD` 的改动。如果没有可用的历史标签，则从首次提交开始收集。仅在正文中提及「未发布」不会改变选取范围。已标记的版本不能直接生成发布说明。

## 签名、构建与校验

- [公开更新配置](../scripts/release/updates.json)指定仓库、更新公钥和更新日志。应用标识为 `com.ttjl.work`。移动仓库、修改应用标识或更换公钥前需要规划旧版迁移，否则已安装的客户端可能收不到更新。
- GitHub 的 `work-release` 环境只允许 `v*` 标签，环境 Secret `MYGO_UPDATER_PRIVATE_KEY` 仅传入签名构建步骤。请妥善保管离线备份，避免把私钥写进代码、日志和产物。更新签名独立于 Apple 公证和 Windows Authenticode 签名。
- 完整本机构建需要 macOS、完整 Xcode、Go（版本见 `go.mod`）、Node.js、pnpm、NSIS、zip 和 unzip。执行 `pnpm install --frozen-lockfile` 后，使用安全的环境变量注入更新私钥并运行 `pnpm release:build`。产物写入 `build/releases/vX.Y.Z/`。运行 `pnpm release:verify` 可独立核对文件、版本、URL、双签名、日志及摘要，无需私钥。
- 安装包用户可核对发布页的 `SHA256SUMS`。macOS 使用 `shasum -a 256 文件名`，Linux 使用 `sha256sum 文件名`，Windows PowerShell 使用 `Get-FileHash 文件名 -Algorithm SHA256`。

### macOS 签名与钥匙串授权

Work 0.1.0 和 0.1.1 使用临时签名，0.2.2 和 0.3.1 改用固定自签名。固定自签名仍无法解决更新后的重复授权：macOS 的登录钥匙串会把这类程序分配到 `cdhash:` 分区，每次二进制变化都会产生不同的分区。即便应用标识、证书和 designated requirement 相同，旧授权仍不能自动覆盖新版本。此前关于固定自签名可沿用授权的说明有误。

现在使用 Apple 签发的证书和固定团队 `88VHLXZ7KV`。macOS 为这些程序使用稳定的 `teamid:` 分区；应用自身的 designated requirement 同时约束 Apple 证书链、团队和 `com.ttjl.work` 标识。由此可以在同一团队内更新和轮换证书。首次从自签名版升级时，系统仍可能要求授权一次；选择「始终允许」后，后续同团队签名的版本可沿用授权。钥匙串本身锁定时，仍需要正常解锁。修复不删除或放宽既有钥匙串条目的访问控制，也不把密钥移到明文文件。

- **本机构建**　导入本团队的 Developer ID Application 证书及私钥后运行 `pnpm build`；本地验证也可使用本团队的 Apple Development 证书。脚本从证书的 OU 字段识别团队，不依赖证书名称中的括号编号，优先选择发布证书。缺少 Apple 签名身份时停止普通打包，不再静默退回自签名。`pnpm dev` 保留 MyGo 的开发身份和独立钥匙串项目。
- **自动发布**　必须将 `work-release` 环境中的旧自签名凭据替换为本团队的 Developer ID Application 证书及私钥。`WORK_MACOS_CERTIFICATE_P12` 保存加密 P12 的单行 Base64，`WORK_MACOS_CERTIFICATE_PASSWORD` 保存其随机密码（64 位小写十六进制）。保管好两者的独立离线备份，切勿将它们写入仓库或日志。开发证书、自签名证书、其他团队的证书以及缺少私钥的证书都不能用于正式发布。证书签名与 Apple 公证是两个步骤；目前发布流程未执行公证。
- **签名校验**　CI 在临时钥匙串中导入证书，并在签名期间将它加入构建用户的钥匙串搜索列表。MyGo 打包前签署原生库、内置命令行工具和 `Work.app`，再创建 DMG 和自动更新归档。构建成功或失败后都会恢复原搜索列表并清理临时钥匙串。发布脚本会解开两种架构的更新包，验证 Apple 发布证书链、团队、应用标识和固定的 designated requirement。缺少证书或身份不匹配时会停止发布。
- **跨版本回归**　`node --experimental-strip-types --test tests/macos-signing.test.mts` 在 macOS 上用两个内容不同的已签名测试程序操作独立的临时钥匙串，关闭所有交互，验证第二个版本能读取第一个版本保存的测试值，同时验证同名临时签名程序仍被拒绝。它不读取或修改用户的真实密钥。未安装本团队证书时，本地运行会跳过；正式构建导入证书后必须通过这项测试。

## 官网

[Homepage 工作流](../.github/workflows/homepage.yml)在推送到 `main` 或 Release 工作流成功后构建官网并保存为私有产物，不在源码仓库启用 Pages。正式版公开后，在对应源码版本运行 `node scripts/release/deploy-homepage.mjs`：脚本读取公开仓库的最新正式版，核对下载文件名，构建并只上传生成的静态文件到公开发行仓库的 `gh-pages` 分支，再启用 [GitHub Pages](https://ttt-white.github.io/work/)。它拒绝上传源映射和 Go、TypeScript 等源码文件。公开仓库的 `main` 分支仅保存使用文档。

```sh
pnpm dev:homepage
pnpm build:homepage
pnpm exec playwright install chromium webkit
pnpm test:homepage
```

本地预览采用当前检出的版本。若要复现 Pages 构建，将 GitHub 最新正式版接口的响应保存为 JSON，并把文件路径设为环境变量 `WORK_SITE_RELEASE`。构建目录为 `build/homepage/`。用 `WORK_HOMEPAGE_URL=https://ttt-white.github.io/work/ pnpm test:homepage` 验证与当前版本对应的线上页面。
