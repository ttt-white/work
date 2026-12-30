# Work Host for Windows x64

无窗口、无需 WebView2 的 Windows 10 1809+ / Windows 11 后台主机。Mac 的「设置 → 远程主机 → 添加主机 → Windows 无界面主机」生成安装命令，在普通 PowerShell 中执行。中继密钥仅在 Windows 隐藏输入；核对 Mac 名称和指纹后输入 yes，把授权链接带回原 Mac。申请生成后 24 小时内完成首次连接。

程序安装到 %LOCALAPPDATA%/Programs/WorkHost；配置、授权和日志位于 %APPDATA%/com.ttjl.work-host，与桌面版独立。首次安装和更新使用同一流程，重装保留身份和授权，不进行静默自动更新。

在安装目录的 work.exe 后添加以下命令：

- host start / stop / status --json / logs
- host configure --name 名称 --mode auto --relay 地址 --pin 证书指纹
- host configure --enabled=false：关闭共享，保留授权
- host authorize：粘贴 Mac 异地申请并核对指纹
- host devices list / host devices revoke 设备ID
- host autostart enable / disable / status：当前用户登录自启（HKCU Run，无需管理员权限）
- host uninstall：卸载并保留配置；host uninstall --purge 同时删除身份、授权和主机数据

禁用自启不会停止当前进程。关闭安装终端或锁屏不影响连接；注销、休眠、关机会离线。停止或重启主机会结束它的终端和 AI 进程。网络短暂断开时会自动重连，可重新订阅原任务；不自动重放写操作。

Git、Claude Code、Codex、Gemini 使用当前 Windows 用户已有的 CLI 和账号，未捆绑安装。status --json 提供命令检测；远程工作区也可以检测 AI CLI。安装后新装 CLI 时重启主机刷新 PATH。

异地连接复用现有 work-relay。局域网或自动模式使用 TCP 48438（可配置）；连接失败时检查防火墙、网络隔离和端口占用，程序不会提权修改防火墙。有可用中继时可经中继连接。公司策略禁止 HKCU 自启或运行脚本时会显示错误，仍可用 host start 手动启动，不会绕过策略。

授权后可以浏览远程账户可访问的磁盘和目录，添加任意目录为项目，操作文件、Git、终端、AI、编排与自动化，无需逐项开启功能授权；撤销设备会断开连接并终止该设备的远程任务。权限遵循 Windows 当前用户的权限。只授权自己的可信设备。
