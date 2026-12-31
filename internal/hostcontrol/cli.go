package hostcontrol

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"ttjl/work/internal/remote"
)

const help = `work host setup --config <Mac 生成的配置>
work host start | stop | status [--json]
work host configure [--name 名称] [--mode lan|relay|auto] [--port 48438] [--relay 地址] [--pin 指纹] [--enabled=true|false] [--token-stdin]
work host authorize [申请链接]
work host devices list | revoke <设备 ID>
work host autostart enable | disable | status
work host logs
work host uninstall [--purge]

仅安装 Windows 10 1809+ / Windows 11 x64 后台主机。默认保留配置及授权。
中继密钥仅在终端隐藏输入；自动化时用 --token-stdin，不能通过参数传入密钥。
禁用登录自启不会停止当前主机。停止、重启或注销会结束主机上的终端和 AI 进程。
`

func CLI(ctx context.Context, args []string, input io.Reader, output, errout io.Writer) int {
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" {
		fmt.Fprint(output, help)
		return 0
	}
	if runtime.GOOS != "windows" || runtime.GOARCH != "amd64" {
		fmt.Fprintln(errout, "后台主机管理目前仅支持 Windows x64")
		return 1
	}
	if err := runCLI(ctx, args, input, output, errout); err != nil {
		fmt.Fprintln(errout, err)
		return 1
	}
	return 0
}
func start(ctx context.Context) (Result, error) {
	probe, done := context.WithTimeout(ctx, 400*time.Millisecond)
	r, err := Call(probe, Command{Operation: "status"})
	done()
	if err == nil {
		return r, nil
	}
	if !errors.Is(err, ErrStopped) {
		return r, err
	}
	// A live host may still be opening its control pipe. Wait for that
	// instance instead of launching a second process against its lock.
	running, err := IsProcessRunning()
	if err != nil {
		return Result{}, err
	}
	if err := ctx.Err(); err != nil {
		return Result{}, err
	}
	if !running {
		if err := StartProcess(); err != nil {
			return Result{}, err
		}
	}
	wait, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		probe, done := context.WithTimeout(wait, 250*time.Millisecond)
		r, err = Call(probe, Command{Operation: "status"})
		done()
		if err == nil {
			return r, nil
		}
		if !errors.Is(err, ErrStopped) && !errors.Is(err, context.DeadlineExceeded) {
			return Result{}, err
		}
		select {
		case <-wait.Done():
			return Result{}, fmt.Errorf("等待后台主机就绪：%w", wait.Err())
		case <-tick.C:
		}
	}
}

// The lifetime lock outlives the control pipe at both startup and shutdown.
// Retry only a missing pipe: in that case no command reached the host. A
// timeout or a lost reply must never cause a stop command to be replayed.
func callExisting(ctx context.Context, command Command) (Result, error) {
	wait, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	for {
		r, err := Call(wait, command)
		if !errors.Is(err, ErrStopped) {
			return r, err
		}
		running, err := IsProcessRunning()
		if err != nil {
			return Result{}, err
		}
		if !running {
			return Result{}, ErrStopped
		}
		select {
		case <-wait.Done():
			return Result{}, fmt.Errorf("后台主机正在启动或停止，控制管道尚不可用：%w", wait.Err())
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func stopHost(ctx context.Context) error {
	_, err := callExisting(ctx, Command{Operation: "stop"})
	if errors.Is(err, ErrStopped) {
		return nil
	}
	if err != nil {
		return err
	}
	wait, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		running, err := IsProcessRunning()
		if err != nil {
			return err
		}
		if !running {
			return nil
		}
		select {
		case <-wait.Done():
			return fmt.Errorf("主机仍在停止，请稍后重试，未强制终止进程：%w", wait.Err())
		case <-tick.C:
		}
	}
}
func runCLI(ctx context.Context, args []string, input io.Reader, output, errout io.Writer) error {
	jsonOut := func(v any) error { return json.NewEncoder(output).Encode(v) }
	switch args[0] {
	case "start":
		if len(args) != 1 {
			return errors.New(help)
		}
		r, err := start(ctx)
		if err != nil {
			return err
		}
		return jsonOut(r)
	case "stop":
		if len(args) != 1 {
			return errors.New(help)
		}
		if err := stopHost(ctx); err != nil {
			return err
		}
		fmt.Fprintln(output, "主机已停止，登录自启设置未改变。")
		return nil
	case "status":
		if len(args) > 2 || (len(args) == 2 && args[1] != "--json") {
			return errors.New(help)
		}
		r, err := callExisting(ctx, Command{Operation: "status"})
		if err != nil && !errors.Is(err, ErrStopped) {
			return err
		}
		r.Autostart, err = AutostartStatus()
		if err != nil {
			r.AutostartError = err.Error()
		}
		return jsonOut(r)
	case "configure", "setup":
		return configure(ctx, args, input, output, errout)
	case "authorize":
		if len(args) > 2 {
			return errors.New(help)
		}
		link := ""
		if len(args) == 2 {
			link = args[1]
		} else {
			fmt.Fprint(output, "粘贴 Mac 的异地申请：")
			var err error
			link, err = readLine(input, 16<<10)
			if err != nil {
				return err
			}
		}
		return authorize(ctx, link, input, output)
	case "devices":
		if len(args) == 2 && args[1] == "list" {
			r, err := callExisting(ctx, Command{Operation: "status"})
			if err != nil {
				return err
			}
			if r.Status == nil {
				return jsonOut([]remote.Approval{})
			}
			return jsonOut(r.Status.Authorized)
		}
		if len(args) == 3 && args[1] == "revoke" {
			_, err := Call(ctx, Command{Operation: "revoke", ID: args[2]})
			return err
		}
	case "autostart":
		if len(args) != 2 {
			return errors.New(help)
		}
		switch args[1] {
		case "enable", "disable":
			if err := SetAutostart(args[1] == "enable"); err != nil {
				return err
			}
		case "status":
		default:
			return errors.New(help)
		}
		enabled, err := AutostartStatus()
		if err != nil {
			return err
		}
		return jsonOut(map[string]bool{"autostart": enabled})
	case "logs":
		if len(args) != 1 {
			return errors.New(help)
		}
		dir, err := ProfileDir()
		if err != nil {
			return err
		}
		f, err := os.Open(filepath.Join(dir, "host.log"))
		if err != nil {
			return err
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			return err
		}
		if info.Size() > 64<<10 {
			if _, err = f.Seek(-(64 << 10), io.SeekEnd); err != nil {
				return err
			}
		}
		_, err = io.Copy(output, f)
		return err
	case "uninstall":
		if len(args) > 2 || (len(args) == 2 && args[1] != "--purge") {
			return errors.New(help)
		}
		if err := SetAutostart(false); err != nil {
			return err
		}
		if err := stopHost(ctx); err != nil {
			return err
		}
		// Validate and schedule removal before honoring the explicit profile purge.
		if err := RemoveInstallation(); err != nil {
			return err
		}
		if len(args) == 2 {
			dir, err := ProfileDir()
			if err != nil {
				return err
			}
			if err = os.RemoveAll(dir); err != nil {
				return err
			}
		}
		fmt.Fprintln(output, "已安排卸载；默认保留主机配置和授权，--purge 才会清除。")
		return nil
	}
	return errors.New(help)
}
func decodeSetup(value string) (Setup, error) {
	var s Setup
	if len(value) > 32<<10 {
		return s, errors.New("安装配置过长")
	}
	b, err := base64.StdEncoding.DecodeString(value)
	if err != nil {
		return s, errors.New("安装配置无效")
	}
	d := json.NewDecoder(strings.NewReader(string(b)))
	d.DisallowUnknownFields()
	if d.Decode(&s) != nil || d.Decode(new(any)) != io.EOF || s.Request == "" {
		return s, errors.New("安装配置无效，请重新从 Mac 生成")
	}
	if _, err = remote.Inspect(s.Request); err != nil {
		return s, err
	}
	return s, nil
}
func configure(ctx context.Context, args []string, input io.Reader, output, errout io.Writer) error {
	f := flag.NewFlagSet("host "+args[0], flag.ContinueOnError)
	f.SetOutput(errout)
	config := f.String("config", "", "Mac 安装配置")
	name := f.String("name", "", "设备名称")
	mode := f.String("mode", "", "lan|relay|auto")
	port := f.Int("port", 48438, "局域网端口")
	relay := f.String("relay", "", "中继地址")
	pin := f.String("pin", "", "中继指纹")
	enabled := f.Bool("enabled", true, "允许连接")
	stdin := f.Bool("token-stdin", false, "从标准输入读取中继密钥")
	if err := f.Parse(args[1:]); err != nil {
		return err
	}
	if f.NArg() != 0 {
		return errors.New(help)
	}
	var setup Setup
	if args[0] == "setup" {
		var err error
		setup, err = decodeSetup(*config)
		if err != nil {
			return err
		}
	} else if *config != "" {
		return errors.New("--config 仅用于 setup")
	}
	r, err := start(ctx)
	if err != nil {
		return err
	}
	s := remote.Settings{Enabled: true, Name: os.Getenv("COMPUTERNAME"), Mode: "lan", Port: 48438}
	if r.Status != nil {
		s = r.Status.Settings
	}
	if args[0] == "setup" {
		s = setup.Settings
		s.Enabled = true
	} else {
		f.Visit(func(v *flag.Flag) {
			switch v.Name {
			case "name":
				s.Name = *name
			case "mode":
				s.Mode = *mode
			case "port":
				s.Port = *port
			case "relay":
				s.Relay = *relay
			case "pin":
				s.Pin = *pin
			case "enabled":
				s.Enabled = *enabled
			}
		})
	}
	token := ""
	needToken := s.Enabled && s.Mode != "lan" && (args[0] == "setup" || *stdin || r.Status == nil || !r.Status.HasToken || s.Relay != r.Status.Settings.Relay || s.Pin != r.Status.Settings.Pin)
	if needToken {
		if *stdin {
			token, err = readLine(input, 514)
		} else {
			fmt.Fprint(output, "中继密钥（隐藏输入，仅保存到当前用户的主机配置）：")
			token, err = ReadSecret(input)
			fmt.Fprintln(output)
		}
		if err != nil {
			return err
		}
		if len(token) < 32 || len(token) > 512 {
			return errors.New("中继密钥长度须为 32 到 512 字节")
		}
	}
	if _, err = Call(ctx, Command{Operation: "configure", Settings: s, Token: token}); err != nil {
		return err
	}
	token = ""
	if args[0] == "setup" {
		// Wait for a usable route before creating a grant. LAN failures do not
		// block a working relay, and we never elevate to change the firewall.
		wait, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		for {
			r, err = Call(wait, Command{Operation: "status"})
			if err != nil {
				return err
			}
			if r.Status != nil && ((s.Mode == "lan" && len(r.Status.Addresses) > 0) || (s.Mode != "lan" && r.Status.RelayOnline)) {
				break
			}
			select {
			case <-wait.Done():
				return errors.New("连接尚未就绪，请运行 work host status --json 检查中继、网络、防火墙及端口，再运行 work host authorize；配置已保留")
			case <-time.After(200 * time.Millisecond):
			}
		}
		if err = authorize(ctx, setup.Request, input, output); err != nil {
			return err
		}
		if err = SetAutostart(true); err != nil {
			return err
		}
		fmt.Fprintln(output, "已启用当前用户登录自启。可关闭 PowerShell；注销、休眠、关机后将离线。")
		if s.Mode != "relay" {
			fmt.Fprintf(output, "局域网连不上时检查防火墙 TCP %d，程序不会自动提权修改规则。\n", s.Port)
		}
	}
	r, err = Call(ctx, Command{Operation: "status"})
	if err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(r)
}
func authorize(ctx context.Context, link string, input io.Reader, output io.Writer) error {
	approval, err := remote.Inspect(link)
	if err != nil {
		return err
	}
	fingerprint := strings.ToUpper(approval.Device.ID)
	if len(fingerprint) > 20 {
		fingerprint = fingerprint[:20]
	}
	var groups []string
	for len(fingerprint) >= 4 {
		groups = append(groups, fingerprint[:4])
		fingerprint = fingerprint[4:]
	}
	fmt.Fprintf(output, "申请设备：%s (%s)\n设备指纹：%s\n有效至：%s\n授权后可访问当前账户的文件、Git、终端和 AI。请与 Mac 核对。确认授权？输入 yes：", approval.Device.Name, approval.Device.OS, strings.Join(groups, " "), time.Unix(approval.Expires, 0).Local().Format(time.RFC3339))
	answer, err := readLine(input, 32)
	if err != nil {
		return err
	}
	if !strings.EqualFold(strings.TrimSpace(answer), "yes") {
		return errors.New("未授权；主机配置已保留，可稍后运行 work host authorize")
	}
	r, err := Call(ctx, Command{Operation: "authorize", Link: link})
	if err != nil {
		return err
	}
	fmt.Fprintln(output, "将下面的授权链接复制回原 Mac 完成添加主机（不要重新生成申请）：\n"+r.Grant)
	return nil
}

// Read one bounded line without buffering ahead of a subsequent hidden prompt.
func readLine(input io.Reader, limit int) (string, error) {
	var b []byte
	one := make([]byte, 1)
	for len(b) <= limit {
		n, err := input.Read(one)
		if n > 0 {
			if one[0] == '\n' {
				return strings.TrimSpace(string(b)), nil
			}
			b = append(b, one[0])
		}
		if err != nil {
			if errors.Is(err, io.EOF) && len(b) > 0 {
				return strings.TrimSpace(string(b)), nil
			}
			return "", err
		}
	}
	return "", errors.New("输入过长")
}
