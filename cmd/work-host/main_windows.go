package main

import (
	"context"
	"errors"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"

	"golang.org/x/sys/windows"
	"ttjl/work/internal/backend"
	"ttjl/work/internal/hostcontrol"
)

func run() error {
	if runtime.GOARCH != "amd64" {
		return errors.New("Work Host 仅发行 Windows x64")
	}
	u, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return err
	}
	name, err := windows.UTF16PtrFromString(`Local\WorkHost-` + u.User.Sid.String())
	if err != nil {
		return err
	}
	lock, err := windows.CreateMutex(nil, false, name)
	if lock != 0 {
		defer windows.CloseHandle(lock)
	}
	if err != nil {
		return err
	}
	dir, err := hostcontrol.ProfileDir()
	if err != nil {
		return err
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	if err = rejectReparsePoint(dir); err != nil {
		return err
	}
	// Protect identity, relay credentials, IPC endpoints and logs with an
	// explicit protected DACL, even on profiles with permissive inherited ACLs.
	sd, err := windows.SecurityDescriptorFromString("D:P(A;OICI;FA;;;" + u.User.Sid.String() + ")")
	if err != nil {
		return err
	}
	acl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	if err = windows.SetNamedSecurityInfo(dir, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, acl, nil); err != nil {
		return err
	}
	file := filepath.Join(dir, "host.log")
	if err = rejectReparsePoint(file); err != nil && !errors.Is(err, windows.ERROR_FILE_NOT_FOUND) {
		return err
	}
	if info, err := os.Stat(file); err == nil && info.Size() > 4<<20 {
		_ = os.Remove(file + ".1")
		_ = os.Rename(file, file+".1")
	}
	f, err := os.OpenFile(file, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	log.SetOutput(f)
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	// Resolve the packaged SQLite directly, without GUI initialization or a
	// runtime download from a development module cache.
	if err = os.Setenv("MYGO_NATIVE_SQLITECORE", filepath.Join(filepath.Dir(exe), "Sqlitecore.dll")); err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	return backend.RunHost(ctx, dir)
}
func rejectReparsePoint(path string) error {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	attrs, err := windows.GetFileAttributes(name)
	if err != nil {
		return err
	}
	if attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return errors.New("主机配置和日志路径不能是符号链接或重解析点")
	}
	return nil
}
func main() {
	if err := run(); err != nil {
		log.Print("Work Host 无法启动：", err)
		os.Exit(1)
	}
}
