package backend_test

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestTerminalPortAddresses(t *testing.T) {
	for _, tc := range []struct{ addr, family, want string }{
		{"[::1]:8080", "IPv6", "http://[::1]:8080"}, {"*:3000", "IPv4", "http://127.0.0.1:3000"}, {"*:1234", "IPv6", "http://[::1]:1234"},
		{"10.0.0.1:4010", "IPv4", ""}, {"example.com:2000", "IPv4", ""}, {"127.0.0.1:0", "IPv4", ""}, {"127.0.0.1:65536", "IPv4", ""}, {"127.0.0.1:2000/path", "IPv4", ""},
	} {
		p, ok := backend.ParseTerminalPort(tc.addr, tc.family, "a")
		if ok != (tc.want != "") || p.URL != tc.want {
			t.Errorf("%s got %+v", tc.addr, p)
		}
	}
}

// The child listens on a system-assigned loopback port without handling requests.
func TestTerminalOwnedListener(t *testing.T) {
	if file := os.Getenv("WORK_TEST_PORT_FILE"); file != "" {
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		if err := os.WriteFile(file, []byte(listener.Addr().String()), 0600); err != nil {
			t.Fatal(err)
		}
		var line string
		fmt.Scanln(&line)
		return
	}
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" && runtime.GOOS != "windows" {
		t.Skip("requires local PTY")
	}
	if runtime.GOOS == "linux" {
		if _, err := os.Stat("/usr/bin/lsof"); err != nil {
			t.Skip("requires lsof")
		}
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "port")
	t.Setenv("WORK_TEST_PORT_FILE", path)
	t.Setenv("SHELL", "/bin/sh")
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	svc := &backend.AppService{Terminals: backend.NewTerminalManager()}
	ctx := t.Context()
	command := "exec " + backend.ShellSingleQuote(exe) + " -test.run '^TestTerminalOwnedListener$'"
	if runtime.GOOS == "windows" {
		command = "& " + backend.ShellSingleQuote(exe) + " -test.run '^TestTerminalOwnedListener$'"
	}
	test, err := svc.TerminalStart(ctx, backend.TerminalStartRequest{WorkspacePath: dir, Command: command})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.TerminalClose(t.Context(), test.ID)
	var addr []byte
	for i := 0; i < 400 && len(addr) == 0; i++ {
		time.Sleep(30 * time.Millisecond)
		addr, _ = os.ReadFile(path)
	}
	ports := svc.TerminalPorts(ctx)
	if len(addr) == 0 || len(ports) != 1 || ports[0].Workspace != dir || ports[0].URL != "http://"+string(addr) {
		t.Fatalf("wanted %s got %+v", addr, ports)
	}
	invalid := ports[0]
	invalid.URL = "https://example.invalid"
	if svc.OpenTerminalPort(ctx, invalid) == nil {
		t.Fatal("accepted foreign URL")
	}
	if err := svc.TerminalClose(t.Context(), test.ID); err != nil {
		t.Fatal(err)
	}
	if len(svc.TerminalPorts(ctx)) != 0 || svc.OpenTerminalPort(ctx, ports[0]) == nil {
		t.Fatal("closed listener still available")
	}
}
