# Work 手机网页与接入服务

手机使用 Safari 或 Chrome 打开 `https://公网地址:9443/mobile/`。电脑保留原有的 `wss://公网地址:443` 中继、证书和授权。原有两台电脑不需要重新配对。无需在手机上安装桌面应用或填写中继密钥。

## 使用前检查

- 存放项目的电脑打开 Work，在「设置 → 远程主机」开启「公网加密中继」或「自动选择」。确认状态为「中继已连接」。
- 手机和主机使用同一台中继。本版二维码从已保存的中继地址推导，要求桌面中继使用默认端口 443，手机网页使用 9443。仅局域网模式不生成手机二维码。
- 使用自己的可信手机和常用浏览器。避免无痕窗口和其他应用的内置浏览器。出现证书警告时停止连接，检查 IP、系统时间和续签状态。
- 在授权前核对两端设备指纹。远程终端使用主机当前用户的系统权限，可以访问项目目录外的内容。公司设备须符合所在单位的远程访问要求。

### 即时配对

1. 在电脑打开项目。进入「设置 → 远程主机 → 此电脑」，点「生成配对链接」。一次性链接 10 分钟内有效。点二维码可以放大。
2. 用手机相机扫描二维码并在浏览器打开，或打开手机网页点「扫描二维码」。相机无权限时可从相册识别截图。电脑只有链接时，选「粘贴配对链接」，粘贴完整的 `work://pair/v1#…` 后点「查看主机」。
3. 对照电脑端的主机名称、指纹和中继地址。手机点「请求连接」。保持页面打开，在电脑「确认配对」或「审核请求」核对手机的五组指纹，一致后点「允许连接」。
4. 在手机选择项目，可按名称、路径或分支筛选。以后用同一浏览器打开手机入口，选择已配对的主机即可。收藏不带 `#pair=` 的入口，删除含凭据的二维码截图。

首次打开要加载连接模块，启用预压缩后约 2.1 MiB（Brotli）或 2.9 MiB（gzip）。配对时只加载连接和首页所需资源，选择主机后再加载工作区。弱网下可按页面进度等待。若首次扫码后显示「连接服务不可用」，先恢复网络再点页面内的「重新加载」。这样可以在本页继续核对尚未使用的链接。浏览器刷新或关闭标签页会清除本页暂存的链接，需要重新扫码。

### 异地配对

1. 在手机点「不在电脑旁？生成异地申请」。已有主机时先点右上角加号。生成申请，复制申请并另外记下手机指纹。
2. 将申请通过自己的私密渠道带到电脑。在「远程主机 → 导入申请」粘贴，点「查看申请」。确认指纹一致后点「确认授权」。
3. 将电脑返回的授权带回原手机、原浏览器，使用「粘贴配对链接」或扫码，点「导入授权并连接」。请在申请生成后的 24 小时内完成首次连接。不要重新生成申请。
4. 若放弃申请，在手机上点「撤销申请」。若主机已授权，还需在主机「已授权设备」中撤销该设备。丢失手机时直接在主机撤销。

### 工作区与恢复

- **任务中心** 在项目列表或工作区顶部点任务图标，查看当前主机上本浏览器发起的各项目任务。按项目筛选待确认、运行中和最近结束的任务。查看、审批、停止其他项目的任务不会清空当前草稿。点「继续对话」或「返回对应项目」才会切换项目。
- **电脑对话** 两端更新后，项目列表会显示电脑正在回复或等待确认的对话。进入项目，点「AI 对话 → 历史」可搜索和查看本项目的电脑对话及本浏览器的任务。打开记录只预览，点「接管对话」后可先写草稿，等本轮结束后再发送。原生 Codex 线程可用时直接恢复，其他情况用最近的可见文本续聊。支持双向续聊的新版电脑端会在原标签页接收手机的问题、回复和审批，并保留电脑草稿；电脑再次提问时，仍在跟进的手机自动接回新一轮。旧主机、已关闭或替换的标签页以及从日志独立打开的历史不支持原标签页回传。主机重启后，电脑历史只保留有本机日志的记录。
- **停止和审批电脑对话** 在电脑「设置 → 远程主机 → 已授权设备」中找到这台手机，点「允许对话控制」。此后可以在手机上接管并停止当前轮次，或对待确认的操作选择「允许一次」或「拒绝」。该权限与编排控制相互独立，关闭或主机重启后失效。遇到提示记录更新或线程正在运行时，请先核对当前对话再发送。
- **AI 对话** 使用主机已有模型和登录状态。可以选择模型和推理强度，拍照或选图，开启计划模式，复制回答，查看模型返回的上下文用量。图片会在本地缩放，每轮最多 6 张，点发送后交给主机及所选模型。回复中的外链图片不会自动加载。
- **本轮权限** 默认使用受限权限。需要逐次确认工具操作时，使用 Codex、Claude 或 Antigravity，发送前选择「请求批准」。核对项目、操作和参数后选择「允许一次」或「拒绝」。计划模式会恢复默认权限。若回执丢失，回到任务中心核对操作结果，避免重复提交。
- **本轮文件变更** 点击文件按需读取补丁，可复制、换行和逐项翻阅。只有路径或缓存已截断时会显示说明。Git 页展示整个工作区，可能同时包含其他人的修改。
- **文件** 每层目录先显示文件夹，再显示文件。两组各自按名称自然排序，例如 `src2` 排在 `src10` 前面。支持文件名与内容搜索、命中位置、图片和 Markdown 预览、文本编辑。长按文件可以收藏或复制路径，打开后点「文件操作」跳到指定行。保存前由主机比对原始内容。若电脑端已修改，可先打开「对照电脑版本与草稿」，复制需要保留的内容后再读取和合并。超过 2 MiB 的文本仅显示节选。
- **Git 分组** 点「未暂存」「已暂存」或「冲突」的标题或箭头，单独折叠或展开该组。长列表滚动时标题会留在顶部。折叠后仍显示文件数和批量按钮，操作范围不变。刷新项目、查看差异或切换底栏后会保留当前项目的折叠状态。
- **Git 暂存与提交** 点文件查看差异，点「多选暂存」勾选一部分文件。「提交历史与分支对比」可查看单次提交或本地分支与当前 HEAD 的差异。点「未暂存」右侧的「全部暂存」或「已暂存」右侧的「全部取消暂存」，只处理该组列出的文件，跳过冲突文件。取消暂存保留工作区内容。提交前核对分支和全部暂存文件，提交不会自动推送。
- **AI 生成提交说明** 暂存文件后，点「提交已暂存的 … 个文件」，核对分支和文件列表。选择主机上可用的 Claude、Codex 或 Pi，再点「AI 生成」。主机会将分支、已暂存的文件列表和差异交给所选 AI，生成简体中文草稿。手机使用主机内置的提交信息模板和该智能体的默认提交模型。桌面端自定义模板不会同步到手机。
- **核对草稿** 生成过程中可点「停止生成」，或直接打字。替换手写内容前会询问，生成后可编辑、重新生成或撤销。关闭提交窗口再打开时，若暂存区或分支已变化，请修改说明或重新生成。只有点「确认提交」才会在主机上提交。没有可用的 AI 时仍可手动填写。
- **Git 丢弃** 点「未暂存」右侧的「全部丢弃」，核对项目、分支、文件列表和处理方式后点一次「确认丢弃」。已跟踪文件会还原到暂存区版本，未暂存的编辑会丢失。新增或未跟踪文件会移到主机废纸篓。已暂存内容和冲突文件保留。确认期间分支、更改列表、目标文件或暂存区发生变化时，请重新核对。
- **文件与草稿** 丢弃后，手机会重新读取编辑器中已还原的文件，关闭已移入废纸篓的文件。有未保存的手机草稿时，会保留草稿并提醒你先复制内容。刷新或关闭手机网页前请先保存草稿。
- **终端** 可新建和切换多个会话，支持方向键、Tab、Esc、Ctrl C 和回车。点「终端工具」可搜索已收到的输出、调整字号、添加当前项目的快捷命令。点快捷命令只填入输入框，点「执行」才在电脑运行。断线会暂停发送，任何结果不明的写入都要先核对结果，避免重复执行。
- **输入与草稿** 横屏或软键盘压缩显示区域时，点键盘按钮可收起键盘，恢复项目和底部导航。不同终端和 AI 任务各自保留尚未发送的文本，切换会话不会执行命令。离开有草稿的项目会提示确认。工作区顶部「草稿恢复」默认关闭；开启后可在同一浏览器恢复最近七天的聊天文本、终端输入和 Git 提交说明，按主机、项目、分支与会话隔离。恢复不会自动发送或执行。图片和文件编辑草稿仍需自行保存或复制。关闭草稿恢复会清除该主机的恢复副本，并保留当前输入。
- **断线恢复** 要求主机保持唤醒、联网并运行 Work。切到后台时暂停聊天、任务状态和终端输出读取，重新打开后继续接收。项目列表上方可查看连接诊断。手机重新联网或刷新后可回到原项目，继续查看主机保留的 AI 和终端输出。缓存有上限，早期内容可能被截断。未开启草稿恢复时，刷新前先保存或复制输入；图片和文件编辑草稿不参与恢复。主机完全退出、关闭共享、撤销授权会停止相应进程。
- 浏览器的「移除主机」清除本地主机记录和该主机的草稿恢复副本。停止该设备的访问权需要在电脑「设置 → 远程主机 → 已授权设备」撤销。更换浏览器、清除网站数据或切换到独立主屏幕应用后若身份改变，需要重新配对。

## 部署结构和信任边界

| 位置                         | 用途                                                                |
| ---------------------------- | ------------------------------------------------------------------- |
| 公网 TCP 80                  | 现有 Nginx 站点提供 HTTP-01 证书验证目录，续签也需要此端口          |
| 公网 TCP 443                 | 原有 work-relay 的 WSS 监听和已固定指纹的证书                       |
| 公网 TCP 9443                | Nginx 提供受信任的 HTTPS 手机网页和同源 WSS                         |
| 127.0.0.1:8788               | 独立的 work-mobile 接入进程，只允许连接本机指定中继的 join 操作     |
| /srv/work-mobile/current     | 指向带时间戳的静态版本，网页位于 mobile 子目录                      |
| /etc/work-mobile/gateway.env | 公开的 HTTPS Origin 与原中继的 SHA-256 证书指纹，不包含任何中继密钥 |

配对材料位于 URL 片段，网页读取后从当前地址栏移除。配对二维码和扫码画面在本地识别。AI 对话里主动发送的图片会经过主机交给模型。浏览器 Worker 用 Go WASM 建立内层 TLS 1.3 双向设备认证。浏览器将设备身份和授权用不可导出的 Web Crypto 密钥加密后存到 IndexedDB。项目、聊天和终端正文不写入该数据库。主动开启草稿恢复时，未发送的聊天文本、终端输入和 Git 提交说明另存于该浏览器的 localStorage，最多保留七天。

接入服务只向本机中继提交设备的连接凭据，无法注册主机，也不需要读取桌面中继密钥。正常转发时中继可见连接地址、设备路由、时间和流量大小，正文由两端处理。网页由服务器提供，因此仍需信任网页发布者和服务器管理员。浏览器存储不能防止同源恶意脚本或已解锁设备被使用。只部署经过核验的构建，保护服务器和手机访问权限。

## 构建与测试

使用仓库指定的 Go、Node.js 和 pnpm 版本。项目根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm build:mobile
pnpm compress:mobile
node --test tests/unit/mobile/mobile-input.test.mts tests/unit/mobile/mobile-chat.test.mts
go test -race ./internal/remote ./internal/backend
# 运行浏览器测试需要 Playwright、WebKit、Chromium、Git 和本机 PTY。
# 如果 Playwright 为全局安装，可用 NODE_PATH="$(npm root -g)" 指定。
node --test tests/browser/mobile/mobile.test.mjs
pnpm perf:mobile --samples=20 --idle=65
pnpm size:check
sh deploy/work-mobile/build.sh
```

交付包位于 `build/mobile/work-mobile-linux.tar.gz`，同目录提供 `.sha256` 校验文件。包内包含预压缩网站、Linux amd64 和 arm64 程序、Nginx 与 systemd 模板和本说明。部署到已配置的服务器只需更新网页时，直接跳到「更新与回滚」。

## 首次部署到 Ubuntu

以下在服务器上以管理员身份执行。假定原中继在本机 443 提供 WSS，证书位于 `/etc/work-relay/cert.pem`，HTTP 80 已由 Nginx 管理。保留原有中继证书和配置，先备份将修改的 Nginx 站点。公网 IP 示例使用文档保留地址，实际部署时替换成自己的 IP。请勿将 8788 开放到公网。

1. 在云控制台选择对应轻量服务器，在防火墙添加入站 TCP 9443 规则。可按手机实际出口限制来源。需要在不同蜂窝网络使用时，来源需覆盖相应出口。保留已有的 80 和 443。检查系统防火墙是否也允许这三个端口。
2. 将部署包和校验文件上传到新目录。对照构建机器的 SHA-256，再执行下列命令。

```sh
sha256sum -c work-mobile-linux.tar.gz.sha256
mkdir release
tar -xzf work-mobile-linux.tar.gz --no-same-owner -C release
cd release
IP=203.0.113.10
install -d -m 0755 /etc/work-mobile /opt/work-mobile /var/lib/work-mobile/webroot /srv/work-mobile/releases
install -m 0644 acme.conf /etc/nginx/snippets/work-mobile-acme.conf
```

3. 在对应 IP 的现有 HTTP 80 `server` 块内加入下列指令，确保验证目录能直接返回文件。检查 Nginx 配置并平滑加载。不要改动 443 的监听者。

```nginx
include /etc/nginx/snippets/work-mobile-acme.conf;
```

4. 在已安装 Nginx、OpenSSL、curl、Python 3 和 venv 的服务器，使用支持 IP 和短期证书的 Certbot。本部署测试版本为 5.12.1。首次注册前阅读并同意证书机构的订户协议。交互式完成注册与签发，IP 会进入证书透明度日志。

```sh
nginx -t && systemctl reload nginx
python3 -m venv /opt/work-mobile/acme
/opt/work-mobile/acme/bin/pip install 'certbot==5.12.1'
/opt/work-mobile/acme/bin/certbot certonly --webroot -w /var/lib/work-mobile/webroot \
  --ip-address "$IP" --required-profile shortlived --cert-name work-mobile
```

5. 核对原中继证书指纹与桌面设置一致，然后安装接入程序。确保 `dpkg --print-architecture` 是 amd64 或 arm64。下面的指纹仅供验证 443，不随 9443 网页证书的续签而改变。

```sh
pin=$(openssl x509 -in /etc/work-relay/cert.pem -noout -fingerprint -sha256 | cut -d= -f2 | tr -d ':' | tr A-F a-f)
test "$(printf '%s' "$pin" | wc -c)" -eq 64 || exit 1
printf 'WORK_MOBILE_ORIGIN=https://%s:9443\nWORK_RELAY_PIN=%s\n' "$IP" "$pin" > /etc/work-mobile/gateway.env
install -m 0755 "work-mobile-linux-$(dpkg --print-architecture)" /opt/work-mobile/work-mobile
install -m 0755 reload-nginx /opt/work-mobile/reload-nginx
install -m 0644 work-mobile.service work-mobile-renew.service work-mobile-renew.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now work-mobile.service work-mobile-renew.timer
sed "s/MOBILE_HOST/$IP/g" nginx.conf.example > /etc/nginx/conf.d/work-mobile.conf
nginx -t && systemctl reload nginx
sh publish-site.sh
```

6. 从服务器和另一个网络分别确认 HTTPS 证书、入口与连接。`healthz` 仅检查 Nginx，应返回 204。首页应返回 200。还需在浏览器完成一次配对并打开项目，确认接入程序和中继都能工作。

```sh
curl --fail --resolve "$IP:9443:127.0.0.1" -I "https://$IP:9443/mobile/"
curl --fail -I "https://$IP:9443/mobile/healthz"
systemctl is-active work-relay work-mobile nginx work-mobile-renew.timer
```

## 证书维护

短期证书必须持续续签。随附的 timer 每天按服务器本地时间 03:00、15:00 加最多 45 分钟随机延迟检查到期状态。续签成功后，部署钩子检查 Nginx 配置并平滑加载。保留 HTTP 80 验证目录及对应的公网访问规则。验证续签流程可运行以下命令。

```sh
systemctl list-timers work-mobile-renew.timer
journalctl -u work-mobile-renew.service -n 20 --no-pager
openssl x509 -in /etc/letsencrypt/live/work-mobile/fullchain.pem -noout -dates -issuer -ext subjectAltName
/opt/work-mobile/acme/bin/certbot renew --cert-name work-mobile --dry-run \
  --run-deploy-hooks --deploy-hook /opt/work-mobile/reload-nginx
```

## 更新与回滚

先升级电脑端，再更新网页。新网页连接旧主机时仍可使用原有功能，实时任务状态和本轮补丁需要新主机支持。沿用已有的设备授权和中继配置。更新前先保留上一版本的网页与延迟加载资源。

每次将新包解压到新目录，核对哈希后从新目录执行 `sh publish-site.sh`。脚本按 UTC 时间创建独立目录，保留上版动态加载的静态资源，原子切换 `current`，再从回环地址验证受信任的 HTTPS 首页和健康检查。若验证失败，自动切回旧版。仅更新网页时不重启任何服务。

接入程序有代码变化时，先备份 `/opt/work-mobile/work-mobile`。安装到同目录下的新文件名，原子替换并执行 `systemctl restart work-mobile`。这只会短暂断开手机连接。不要重启 `work-relay`。若需回滚网页，将下面的值替换为上次发布记录中的 Previous 目录。

```sh
cd /srv/work-mobile
previous=releases/20260101T000000Z
test -f "$previous/mobile/index.html" || exit 1
ln -s "$previous" ".rollback-$$"
mv -Tf ".rollback-$$" current
```

## 常见问题

| 现象 | 排查方法 |
| --- | --- |
| 电脑中继正常，手机网页无法打开 | 443 与 9443 分别监听。若回环检查成功而公网失败，检查云防火墙、系统防火墙与客户端网络对 9443 的限制。可换蜂窝网络复测。 |
| 证书警告或页面停在启动中 | 核对 IP 和证书有效期，确认浏览器允许 IndexedDB、Web Crypto、Worker 和 WebAssembly。Nginx 应为 .wasm 返回 application/wasm。请勿跳过证书校验。 |
| 页面能开但 WebSocket 被拒绝 | 检查 gateway.env 中的 Origin 是否与地址栏完全一致，包含端口且末尾无斜线。检查反代升级头，以及网关固定的 443 指纹。 |
| 提示主机离线或授权失效 | 确认电脑在线、共享开启、用的是同一中继。检查该浏览器是否仍在主机的已授权设备中。重新配对前核对指纹。 |
| 手机换了浏览器或存储被清理 | 在主机撤销不再使用的旧身份，在当前浏览器重新配对。多标签页同时修改设备记录时，关闭额外标签页并刷新。 |
| 页面更新后出现旧界面 | 保存草稿、核实在途写入后刷新网页。保留网站数据即可继续使用原身份。 |

## 移动资源压缩

运行 `node scripts/build/compress-mobile.mjs` 可以在 `pnpm build:mobile` 后生成 Brotli 和 gzip 文件，发布脚本已经包含此步骤。服务器默认使用 gzip。已安装并加载 `ngx_http_brotli_static_module` 的站点可在示例配置里启用 `brotli_static on`，运行 `nginx -t` 后再重载。检查带 `Accept-Encoding: br, gzip` 的 WASM 请求返回 `Content-Encoding: br` 与 `Content-Type: application/wasm`。保留原文件、gzip 和按哈希缓存，以便旧浏览器与已打开的页面继续加载。
