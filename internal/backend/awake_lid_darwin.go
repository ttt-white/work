//go:build darwin && !ios

package backend

import (
	"bytes"
	"context"
	_ "embed"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/egoist/mygo"
	"golang.org/x/sys/unix"
)

func (a *awakeController) detectLid() {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "/usr/sbin/ioreg", "-rd1", "-c", "IOPMrootDomain").Output()
	if err == nil && bytes.Contains(out, []byte(`"AppleClamshellState" = `)) {
		mygo.RunOnMain(func() {
			a.runLid = runMacLidSession
			a.broadcast()
		})
	}
}

//go:embed assets/scripts/awake_lid.zsh
var lidScript string

// Keep the entire privileged operation in a fixed, embedded script. lockf
// prevents two Work instances from restoring each other's system setting.
const authorizeLid = `on run argv
  set cmd to "/usr/bin/lockf -t 2 /var/run/com.ttjl.work.lid.lock /bin/zsh -f -c " & quoted form of (item 1 of argv) & " work " & quoted form of (item 2 of argv)
  do shell script cmd with administrator privileges with prompt "Work 需要临时关闭系统睡眠，以便 Mac 合盖后保持联网。关闭此功能或退出 Work 时恢复。"
end run`

func runMacLidSession(ctx context.Context, changes <-chan bool, report func(bool)) error {
	// A private directory also keeps the path below macOS's Unix socket limit.
	dir, err := os.MkdirTemp("/tmp", "work-lid-")
	if err != nil {
		return errors.New("无法创建合盖防休眠会话")
	}
	defer os.Remove(dir)
	addr := &net.UnixAddr{Name: filepath.Join(dir, "session"), Net: "unix"}
	listener, err := net.ListenUnix("unix", addr)
	if err != nil {
		return errors.New("无法连接合盖防休眠服务")
	}
	defer listener.Close()
	cmd := exec.Command("/usr/bin/osascript", "-e", authorizeLid, lidScript, addr.Name)
	if err := cmd.Start(); err != nil {
		return errors.New("无法请求 macOS 管理员授权")
	}
	done := make(chan struct{})
	go func() {
		_ = cmd.Wait()
		close(done)
		listener.Close()
	}()
	stop := context.AfterFunc(ctx, func() { listener.Close() })
	_ = listener.SetDeadline(time.Now().Add(2 * time.Minute))
	conn, err := listener.AcceptUnix()
	stop()
	listener.Close()
	if err != nil {
		_ = cmd.Process.Kill()
		if ctx.Err() != nil {
			return nil
		}
		return errors.New("合盖保持联网未获授权或已有其他 Work 实例在使用")
	}
	defer conn.Close()
	if !isLidHelper(conn) {
		return errors.New("无法验证合盖防休眠服务")
	}
	return controlLid(ctx, conn, changes, report, done)
}

func isLidHelper(conn *net.UnixConn) bool {
	raw, err := conn.SyscallConn()
	if err != nil {
		return false
	}
	var root bool
	err = raw.Control(func(fd uintptr) {
		peer, err := unix.GetsockoptXucred(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERCRED)
		root = err == nil && peer.Uid == 0
	})
	return err == nil && root
}

func controlLid(ctx context.Context, conn net.Conn, changes <-chan bool, report func(bool), done <-chan struct{}) error {
	for {
		var hold bool
		select {
		case <-done:
			return errors.New("合盖防休眠服务已中断，请检查系统睡眠设置")
		case <-ctx.Done():
		case hold = <-changes:
		}
		closing := ctx.Err() != nil
		command := byte('0')
		if hold && !closing {
			command = '1'
		}
		var reply [1]byte
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
		_, err := conn.Write([]byte{command})
		if err == nil {
			_, err = io.ReadFull(conn, reply[:])
		}
		if err != nil || reply[0] != command {
			if command == '0' {
				return errors.New("无法确认已恢复系统睡眠，请检查 pmset 的 SleepDisabled 设置")
			}
			return errors.New("无法启用合盖保持联网，请检查 macOS 电源设置")
		}
		if closing {
			return nil
		}
		report(hold)
	}
}
