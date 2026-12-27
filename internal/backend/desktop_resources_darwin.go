package backend

import (
	"context"
	"golang.org/x/sys/unix"
	"os/exec"
	"strconv"
	"strings"
)

func physicalMemory() int64 { value, _ := unix.SysctlUint64("hw.memsize"); return int64(value) }
func processDirectories(ctx context.Context, ids []int, _ ...*PTYSession) map[int]string {
	pids := make([]string, 0, len(ids))
	for _, pid := range ids {
		if pid > 1 {
			pids = append(pids, strconv.Itoa(pid))
		}
	}
	dirs := map[int]string{}
	for start := 0; start < len(pids); start += 256 {
		ids := strings.Join(pids[start:min(start+256, len(pids))], ",")
		out, _ := exec.CommandContext(ctx, "/usr/sbin/lsof", "-nP", "-b", "-w", "-a", "-p", ids, "-d", "cwd", "-F0pn").Output()
		if ctx.Err() != nil {
			return dirs
		}
		pid := 0
		for field := range strings.SplitSeq(string(out), "\x00") {
			field = strings.TrimPrefix(field, "\n")
			if len(field) < 2 {
				continue
			}
			switch field[0] {
			case 'p':
				pid, _ = strconv.Atoi(field[1:])
			case 'n':
				if pid > 1 && field[1] == '/' {
					dirs[pid] = field[1:]
				}
			}
		}
	}
	return dirs
}
