package hostcontrol

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unicode/utf16"

	"github.com/Microsoft/go-winio"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const runKey = `Software\Microsoft\Windows\CurrentVersion\Run`
const runName = "WorkHost"

func IsProcessRunning() (bool, error) {
	_, sid, err := pipeName()
	if err != nil {
		return false, err
	}
	name, err := windows.UTF16PtrFromString("Local\\WorkHost-" + sid)
	if err != nil {
		return false, err
	}
	handle, err := windows.OpenMutex(windows.SYNCHRONIZE, false, name)
	if errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	windows.CloseHandle(handle)
	return true, nil
}

func pipeName() (string, string, error) {
	u, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return "", "", err
	}
	sid := u.User.Sid.String()
	return `\\.\pipe\work-host-` + sid, sid, nil
}
func listenLocal() (net.Listener, error) {
	name, sid, err := pipeName()
	if err != nil {
		return nil, err
	}
	// Deny network logons explicitly; allow only the interactive account.
	return winio.ListenPipe(name, &winio.PipeConfig{SecurityDescriptor: "D:P(D;;GA;;;NU)(A;;GA;;;" + sid + ")"})
}
func dialLocal(ctx context.Context) (net.Conn, error) {
	name, _, err := pipeName()
	if err != nil {
		return nil, err
	}
	conn, err := winio.DialPipeContext(ctx, name)
	if errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		return nil, ErrStopped
	}
	return conn, err
}
func hostExecutable() (string, error) {
	self, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.Join(filepath.Dir(self), "work-host.exe"), nil
}
func StartProcess() error {
	file, err := hostExecutable()
	if err != nil {
		return err
	}
	cmd := exec.Command(file)
	cmd.Dir = filepath.Dir(file)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.DETACHED_PROCESS | windows.CREATE_NEW_PROCESS_GROUP}
	if err = cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}
func autostartCommand() (string, error) {
	exe, err := hostExecutable()
	if err != nil {
		return "", err
	}
	if _, err = os.Stat(exe); err != nil {
		return "", err
	}
	value := `"` + exe + `"`
	if len(utf16.Encode([]rune(value))) > 260 {
		return "", errors.New("登录自启路径超过 Windows Run 限制，请缩短安装路径")
	}
	return value, nil
}
func AutostartStatus() (bool, error) {
	k, err := registry.OpenKey(registry.CURRENT_USER, runKey, registry.QUERY_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	defer k.Close()
	value, _, err := k.GetStringValue(runName)
	if errors.Is(err, registry.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	expected, err := autostartCommand()
	return strings.EqualFold(value, expected), err
}
func SetAutostart(enabled bool) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, runKey, registry.SET_VALUE)
	if err != nil {
		return fmt.Errorf("无法修改当前用户登录自启（可能受策略限制）；仍可 work host start 手动启动：%w", err)
	}
	defer k.Close()
	if !enabled {
		err = k.DeleteValue(runName)
		if errors.Is(err, registry.ErrNotExist) {
			return nil
		}
		return err
	}
	value, err := autostartCommand()
	if err != nil {
		return err
	}
	return k.SetStringValue(runName, value)
}

// ReadSecret uses the attached console with echo disabled. Redirected input
// requires the explicit --token-stdin flag, never an accidental visible prompt.
func ReadSecret(input io.Reader) (string, error) {
	f, ok := input.(*os.File)
	if !ok {
		return "", errors.New("中继密钥需要交互式终端，或显式使用 --token-stdin")
	}
	h := windows.Handle(f.Fd())
	var mode uint32
	if err := windows.GetConsoleMode(h, &mode); err != nil {
		return "", errors.New("请在普通 PowerShell 终端输入密钥，或显式使用 --token-stdin")
	}
	if err := windows.SetConsoleMode(h, mode&^windows.ENABLE_ECHO_INPUT); err != nil {
		return "", err
	}
	defer windows.SetConsoleMode(h, mode)
	buf := make([]uint16, 515)
	var count uint32
	if err := windows.ReadConsole(h, &buf[0], uint32(len(buf)), &count, nil); err != nil {
		return "", err
	}
	defer clear(buf)
	if count >= uint32(len(buf)) {
		return "", errors.New("中继密钥过长")
	}
	return strings.TrimSpace(string(utf16.Decode(buf[:count]))), nil
}
func RemoveInstallation() error {
	dir, err := InstallDir()
	if err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if !strings.EqualFold(filepath.Clean(self), filepath.Join(dir, "work.exe")) {
		return errors.New("请使用 WorkHost 安装目录中的 work.exe 执行卸载")
	}
	script := "Start-Sleep -Seconds 2; Remove-Item -LiteralPath '" + strings.ReplaceAll(dir, "'", "''") + "' -Recurse -Force"
	encoded := utf16.Encode([]rune(script))
	b := make([]byte, len(encoded)*2)
	for i, c := range encoded {
		binary.LittleEndian.PutUint16(b[i*2:], c)
	}
	cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", base64.StdEncoding.EncodeToString(b))
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.DETACHED_PROCESS | windows.CREATE_NEW_PROCESS_GROUP}
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}
