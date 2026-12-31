# Work 跨网络连接

公司电脑作为共享主机，在家用另一台安装了 Work 的电脑连接。两端使用相同版本。请先确认单位允许远程访问和代码跨网传输。只授权自己控制的设备，授权后远程终端拥有主机登录用户的权限，可以访问项目目录以外的内容。中继不需要 Git、桌面环境、数据库或 AI 账户。

## 在家先做这一步

1. 打开桌面版 Work 的「设置 → 远程主机」，点「生成异地申请」。保存申请，另行记下界面显示的设备指纹。
2. 将申请安全带到公司。申请从生成起有效 24 小时，首次连接需要在这段时间内完成。重新生成或点「撤销申请」会让本机不再接受旧授权。
3. 部署下面任意一种中继。也可以提前部署。只用局域网时跳过部署，在主机选择「仅局域网」。

## 在 Linux 云主机部署

解压 `work-relay-linux.tar.gz` 后进入解压目录。包内同时包含 x86-64 和 ARM64 静态二进制。在源码仓库中可运行 `./deploy/work-relay/build.sh` 生成此包，输出到 `build/remote/`。同一条命令也准备好了 `deploy/work-relay/bin/`，之后可直接在 `deploy/work-relay/` 使用 Compose。

### 有域名，使用 Docker Compose 和 Caddy

将域名指到服务器公网 IP，确认云安全组和本机防火墙允许 TCP 80、443，端口未被占用。将示例域名改成你的域名。第一次部署在空目录执行以下命令，保留生成的 `.env` 用于升级。

```sh
umask 077
test ! -e .env && printf 'WORK_RELAY_DOMAIN=%s\nWORK_RELAY_TOKEN=%s\n' relay.example.com "$(openssl rand -hex 32)" > .env
docker compose config -q
docker compose up -d --build
docker compose ps
curl -fsS -o /dev/null -w '%{http_code}\n' https://relay.example.com/healthz
```

成功后健康检查返回 204。Caddy 管理域名证书，中继的 8787 仅在容器网络中可达。用可信渠道将 `.env` 内的 `WORK_RELAY_TOKEN` 值带到共享主机。不要将密钥、证书私钥、申请或授权链接写入公开日志、聊天记录或 Git。升级时替换二进制和配置模板，保留密钥与 Caddy 数据卷，再次运行 `docker compose up -d --build`。停用用 `docker compose down`。

### 已有 Nginx，直接运行二进制

以下示例使用 systemd，适合 Ubuntu。根据 `uname -m` 选择 `amd64` 或 `arm64`，以下以 amd64 为例。首次安装用管理员权限创建专用低权限用户和令牌文件。升级时保留已有令牌。

```sh
sudo useradd --system --user-group --shell /usr/sbin/nologin work-relay
sudo install -m 0755 bin/amd64/work-relay /usr/local/bin/work-relay
sudo install -d -m 0750 -o root -g work-relay /etc/work-relay
sudo sh -c 'umask 077 && test ! -e /etc/work-relay/token && openssl rand -hex 32 > /etc/work-relay/token'
sudo chown root:work-relay /etc/work-relay/token
sudo chmod 0640 /etc/work-relay/token
sudo install -m 0644 work-relay.service /etc/systemd/system/work-relay.service
sudo systemctl daemon-reload
sudo systemctl enable --now work-relay
curl -i http://127.0.0.1:8787/healthz
```

将 `nginx.conf.example` 中两个 location 放入已有 HTTPS 站点的 server 块。检查 `sudo nginx -t` 通过后重载 Nginx。保持回环监听，不要将明文 8787 暴露到公网。不要记录 Authorization 和 Work-* 请求头。共享主机使用 `/etc/work-relay/token` 中的值。若手工启动进程，也可以用环境变量 `WORK_RELAY_TOKEN_FILE` 指向该文件。

### 只有公网 IP，直接运行 TLS

沿用上面的二进制、账户、令牌和 systemd 文件。在启动前生成证书，将文档地址换成真实公网 IP。将命令打印的 SHA-256 指纹通过可信渠道交给主机操作者。

```sh
sudo /usr/local/bin/work-relay -init-ip 203.0.113.10 -cert /etc/work-relay/cert.pem -key /etc/work-relay/key.pem
sudo chown root:work-relay /etc/work-relay/cert.pem /etc/work-relay/key.pem
sudo chmod 0640 /etc/work-relay/cert.pem /etc/work-relay/key.pem
sudo systemctl edit work-relay
```

在覆盖配置中写入以下内容，放行云主机 TCP 8443 后执行 `sudo systemctl restart work-relay`。应用的中继服务器填 `203.0.113.10:8443`。可用 `openssl x509 -in /etc/work-relay/cert.pem -noout -fingerprint -sha256` 再次核对指纹。证书有效期两年，程序拒绝覆盖原文件。到期前更换证书，重新核对指纹，在主机更新设置、重新输入密钥并重新配对。无需关闭证书校验。

```ini
[Service]
ExecStart=
ExecStart=/usr/local/bin/work-relay -listen :8443 -cert /etc/work-relay/cert.pem -key /etc/work-relay/key.pem
```

### 两台 Mac 快速配对

1. 在两台 Mac 上安装同一版本的 Work。可用隔空投送传输通用版 `work-0.1.0.dmg`，打开镜像并将应用拖入「应用程序」。不要复制主机的配置目录、钥匙串或中继密钥。
2. 在存放项目的 Mac 上打开安装版 Work，按 ⌘, 进入「远程主机」，选「公网加密中继」。填入服务器地址、中继密钥和自签证书指纹，开启「允许远程连接」。已经配置好并显示「中继已连接」时可以跳过这一步。开发版 Work Dev 和安装版分别保存设备身份与配对信息。
3. 点「生成配对链接」，在 10 分钟内将链接安全传给另一台 Mac。在那台 Mac 的「设置 → 远程主机 → 添加主机」粘贴链接，点「添加主机」。保持窗口打开，在共享主机核对客户端指纹后点「允许连接」。如果无法同时操作两台 Mac，可用上面的异地申请流程。
4. 在客户端点「打开」，确认独立窗口中显示目标项目，底栏显示中继连接和延迟。打开一个终端执行 `pwd`，确认显示主机路径。共享期间主机需要保持唤醒且 Work 继续运行。用手机热点连接客户端即可在两个网络中验收。

#### 主机首次自动配置（可选）

新安装且还没有创建远程身份的主机，可以在**首次打开远程主机设置前**退出应用，使用下面的命令从可信 SSH 连接导入配置。示例假定在当前账户下安装 Work，SSH 已验证目标服务器，远端账户有权读取令牌，且中继已按上文启用自签名 TLS。请使用部署时记录的实际地址、端口和 64 位指纹。普通域名及已有配置请使用设置页面。

```sh
ssh -o StrictHostKeyChecking=yes relay-admin 'cat /etc/work-relay/token' | \
  "$HOME/Applications/Work.app/Contents/MacOS/Work" --init-relay 203.0.113.10:8443 '<SHA-256 指纹>'
```

这条命令先验证证书并尝试注册，成功后才在本机用户目录创建配置文件。文件依赖用户权限保护，未单独加密。它不会覆盖已有的设备身份或自动授权任何客户端。启动安装版 Work 后就可以生成配对链接。若改用 TCP 443，请先确认端口空闲，替换 systemd 覆盖配置中的端口，并在同一个 [Service] 段增加 `AmbientCapabilities=CAP_NET_BIND_SERVICE` 和 `CapabilityBoundingSet=CAP_NET_BIND_SERVICE`，继续以低权限账户运行。

## 公司 Windows 共享主机

1. 安装 Work。先在本机打开目标项目，确认 Git、PowerShell 与需要的 AI 命令行工具可用，模型账号在主机登录。Windows 终端使用 ConPTY，优先 pwsh，其次 Windows PowerShell，最后 CMD。Mac 和 Linux 也可共享。Linux 桌面需要可用的 Secret Service 和 libsecret。
2. 在「设置 → 远程主机」选「公网加密中继」，填域名或 IP 加端口，填中继密钥。受信任的域名证书通常留空指纹，自签证书要填 SHA-256 指纹。开启「允许远程连接」，等到「中继已连接」。中继模式只需要向外连接，无需开放公司或家里的入站端口。
3. 点「导入申请」，核对家里电脑的名称和独立记下的设备指纹，确认授权。把生成的设备专属授权带回家。不要将中继管理密钥复制到客户端。
4. 保持主机联网、用户已登录、Work 运行且系统没有休眠。锁屏通常可以继续服务，具体取决于单位策略。不要退出应用。

两台设备同时可操作时，也可以在主机上生成 10 分钟一次性配对链接，在客户端粘贴后回主机确认设备指纹。离开设置页面后，主机底部状态栏会提示待处理请求。

## 回家使用和撤销

- 点「添加主机」，粘贴授权或即时配对链接，自定义名称后添加。在线后点击「打开」。该主机使用单独的窗口，底栏显示连接方式和实测往返时间。
- 项目列表来自主机。可以输入主机上的绝对路径添加已存在的目录，例如 `D:\工作\项目 A`。文件保存会核对原文，冲突时先重新读取。Git、终端、模型发现和 AI 调用都在主机执行。快捷键使用客户端系统习惯。
- 客户端断线、中继重启或关闭远程窗口时，主机保留运行中的终端和 AI。重开 Work 自动重连后，点「打开」恢复当前项目。切回其他已打开过的项目可接回该项目运行的终端。主动关闭终端标签或停止 AI 会结束对应任务。网络中断时不自动补发写入，若提示结果未确认，请先核对文件、Git 或终端状态。
- 主机「已授权设备 → 撤销授权」会断开该设备并清理其远程任务。客户端「移除主机」只清除本机保存的连接。关闭共享会结束远程任务并保留设备授权。主机 Work 完全退出、关机后不能恢复进程。新地址、局域网端口、模式或固定指纹需要通过新配对链接同步给客户端。
- 仅局域网模式要求两台设备的私网地址可达，默认使用 TCP 48438。自动模式先尝试配对时提供的局域网地址，再尝试中继。公网站点建议直接使用中继模式。

## 运行边界与排查

中继看到 IP、连接时间、设备标识和流量大小。内部 TLS 1.3 使用配对的设备公钥双向认证，中继转发密文。中继内存仅保留在线注册、一次性连接票据与有限帧缓存，不保存业务消息。配对链接包含签名和敏感连接资料，应按私密信息保管。从 Work 0.3.5 起，设备密钥材料、授权和中继凭据保存在本机用户配置目录的 `remote.v2.json`，不再访问系统钥匙串。Unix 文件权限为 `0600`、目录为 `0700`；同一账户的程序和配置备份可以读取凭据，请勿分享配置目录。旧版配对需重新建立。

- 默认每 20 秒检查连接，失败后按 1 到 30 秒退避重试。单条 RPC 最大 32 MiB，原有编辑器和模型附件仍有各自的限制。大文件另用连接。中继默认总速率 1,250,000 字节/秒，默认 64 个 WebSocket 连接。可配置 `-connections` 和 `-bytes-per-second`，Compose 可设置 `RELAY_BYTES_PER_SECOND`。容量以实际测试为准。
- 每个已连接客户端在主机上最多同时运行 4 个 AI 任务，最多保留 16 个任务，每个最多 8192 个事件或 2 MiB。终端保留有限滚动内容，超出时界面会提示。主机仍按原有项目策略限制运行 AI 时的切换、Git 操作和保存。
- 中继连不上时确认域名、证书有效期、时钟、防火墙、双方到中继的 WSS 出站访问和反向代理的 WebSocket 支持。自签指纹变化会拒绝连接。健康检查只能证明 HTTP 服务可达，不能证明两端已完成授权。
- 真机验收可在家里断网前运行一个有连续输出的 PowerShell 命令和一次 AI 对话，检查断网重连、客户端重启和中继重启后没有重复执行。用两端同时修改一个文件确认冲突保护。主机撤销设备后确认旧授权不能继续访问。
