//go:build darwin || linux

package backend

import (
	"context"
	"errors"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

func foregroundPID(sess *PTYSession) int {
	if sess.ptmx == nil || sess.Cmd == nil || sess.Cmd.Process == nil {
		return 0
	}
	fd, err := sess.ptmx.SyscallConn()
	if err != nil {
		return 0
	}
	fg := 0
	_ = fd.Control(func(raw uintptr) {
		pid, err := unix.IoctlGetInt(int(raw), unix.TIOCGPGRP)
		if err != nil || pid <= 1 {
			return
		}
		if sid, err := unix.Getsid(pid); err == nil && sid == sess.Cmd.Process.Pid {
			fg = pid
		}
	})
	return fg
}

func hangupTerminal(sess *PTYSession) bool {
	root := sess.Cmd.Process
	// foregroundPID checks that the PTY still identifies this session.
	// Never signal the caller's group, or a detached process in another session.
	if fg := foregroundPID(sess); fg > 1 && fg != root.Pid {
		_ = unix.Kill(-fg, unix.SIGTERM)
	}
	return root.Signal(unix.SIGHUP) == nil
}

func (*AppService) desktopProcesses(ctx context.Context, _ ...*PTYSession) (map[int]ObservedProcess, error) {
	cmd := exec.CommandContext(ctx, "/bin/ps", "-U", strconv.Itoa(os.Getuid()), "-o", "pid=,ppid=,%cpu=,rss=,comm=")
	cmd.Env = []string{"LC_ALL=C", "PATH=/usr/bin:/bin"}
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	table := map[int]ObservedProcess{}
	for line := range strings.SplitSeq(string(out), "\n") {
		f := strings.Fields(line)
		if len(f) < 5 {
			continue
		}
		pid, e1 := strconv.Atoi(f[0])
		parent, e2 := strconv.Atoi(f[1])
		cpu, e3 := strconv.ParseFloat(f[2], 64)
		kb, e4 := strconv.ParseInt(f[3], 10, 64)
		if e1 != nil || e2 != nil || e3 != nil || e4 != nil || pid == cmd.Process.Pid || pid < 1 || math.IsNaN(cpu) || math.IsInf(cpu, 0) || cpu < 0 || kb < 0 || kb > math.MaxInt64/1024 {
			continue
		}
		name := filepath.Base(strings.Join(f[4:], " "))
		table[pid] = ObservedProcess{Parent: parent, name: name, Usage: ResourceMetrics{CPU: cpu, Memory: kb * 1024}}
	}
	if _, ok := table[os.Getpid()]; !ok {
		return nil, errors.New("无法获取当前进程资源")
	}
	return table, nil
}
