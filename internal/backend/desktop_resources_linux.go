package backend

import (
	"context"
	"golang.org/x/sys/unix"
	"os"
	"strconv"
)

func physicalMemory() int64 {
	var info unix.Sysinfo_t
	if unix.Sysinfo(&info) != nil {
		return 0
	}
	return int64(info.Totalram) * int64(info.Unit)
}
func processDirectories(ctx context.Context, pids []int, _ ...*PTYSession) map[int]string {
	dirs := map[int]string{}
	for _, pid := range pids {
		if ctx.Err() != nil {
			break
		}
		if pid > 1 {
			dirs[pid], _ = os.Readlink("/proc/" + strconv.Itoa(pid) + "/cwd")
		}
	}
	return dirs
}
