package backend

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

// Only request socket names and process metadata, never arguments or environment.
func localListeners(ctx context.Context) ([]localListener, error) {
	uid := strconv.Itoa(os.Getuid())
	stdout, err := exec.CommandContext(ctx, "/usr/sbin/lsof", "-nP", "-b", "-w", "-a", "-u", uid, "-iTCP", "-sTCP:LISTEN", "-F0pcuftn").Output()
	if err != nil {
		var e *exec.ExitError
		if errors.As(err, &e) && e.ExitCode() == 1 && len(stdout) == 0 && len(e.Stderr) == 0 {
			return nil, nil
		}
		return nil, errors.New("无法读取本机监听端口")
	}
	var rows []localListener
	var row localListener
	var pids []int
	for field := range strings.SplitSeq(string(stdout), "\x00") {
		field = strings.TrimPrefix(field, "\n")
		if len(field) < 2 {
			continue
		}
		value := field[1:]
		switch field[0] {
		case 'p':
			row = localListener{}
			row.pid, _ = strconv.Atoi(value)
			if row.pid <= 1 {
				continue
			}
			row.identity = localProcessIdentity(row.pid)
			row.terminalPID, _ = unix.Getsid(row.pid)
			pids = append(pids, row.pid)
		case 'u':
			if value != uid {
				row.pid = 0
			}
		case 'c':
			row.process = value
		case 'f':
			row.family = ""
		case 't':
			row.family = value
		case 'n':
			if row.pid > 1 {
				row.address = value
				rows = append(rows, row)
			}
		}
	}
	if len(pids) == 0 {
		return rows, nil
	}
	dirs := processDirectories(ctx, pids)
	if ctx.Err() != nil {
		return nil, errors.New("读取端口归属超时，请稍后重试")
	}
	for i := range rows {
		rows[i].cwd = dirs[rows[i].pid]
	}
	return rows, nil
}

// PID alone is not a stable handle after a process exits.
func localProcessIdentity(pid int) string {
	info, err := unix.SysctlKinfoProc("kern.proc.pid", pid)
	if err != nil || int(info.Proc.P_pid) != pid || int(info.Eproc.Ucred.Uid) != os.Getuid() {
		return ""
	}
	return strconv.FormatInt(info.Proc.P_starttime.Nano(), 10)
}
