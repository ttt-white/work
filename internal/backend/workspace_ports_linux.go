package backend

import (
	"context"
	"errors"
	"os"
	"strconv"
	"strings"

	"golang.org/x/sys/unix"
)

func localProcessIdentity(pid int) string {
	stat, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat")
	if err != nil {
		return ""
	}
	// Field 2 (comm) may itself contain a closing parenthesis or spaces.
	text := string(stat)
	end := strings.LastIndexByte(text, ')')
	if end < 0 {
		return ""
	}
	fields := strings.Fields(text[end+1:])
	if len(fields) <= 19 {
		return ""
	}
	return fields[19]
}

// Linux publishes the TCP listener table in procfs. Do not depend on lsof
// being installed or attempt any connection to determine reachability.
func localListeners(ctx context.Context) ([]localListener, error) {
	uid := strconv.Itoa(os.Getuid())
	sockets := map[string]localListener{}
	for _, file := range []string{"tcp", "tcp6"} {
		data, err := os.ReadFile("/proc/net/" + file)
		if err != nil {
			if file == "tcp6" {
				continue
			}
			return nil, errors.New("无法读取本机监听端口")
		}
		for line := range strings.SplitSeq(string(data), "\n") {
			fields := strings.Fields(line)
			if len(fields) < 10 || fields[3] != "0A" || fields[7] != uid {
				continue
			}
			host, raw, ok := strings.Cut(fields[1], ":")
			if !ok {
				continue
			}
			port, err := strconv.ParseUint(raw, 16, 16)
			if err != nil || port == 0 {
				continue
			}
			switch host {
			case "0100007F", "00000000", "00000000000000000000000000000000", "00000000000000000000000001000000", "0000000000000000FFFF00000100007F":
			default:
				continue
			}
			sockets["socket:["+fields[9]+"]"] = localListener{address: "127.0.0.1:" + strconv.Itoa(int(port))}
		}
	}
	var result []localListener
	dirs, err := os.ReadDir("/proc")
	if err != nil {
		return nil, err
	}
	for _, dir := range dirs {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if len(sockets) == 0 {
			break
		}
		pid, err := strconv.Atoi(dir.Name())
		if err != nil || pid <= 1 {
			continue
		}
		prefix := "/proc/" + dir.Name() + "/"
		var st unix.Stat_t
		if unix.Stat(prefix, &st) != nil || int(st.Uid) != os.Getuid() {
			continue
		}
		descriptors, _ := os.ReadDir(prefix + "fd")
		for _, fd := range descriptors {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			link, _ := os.Readlink(prefix + "fd/" + fd.Name())
			row, ok := sockets[link]
			if !ok {
				continue
			}
			row.pid = pid
			row.identity = localProcessIdentity(pid)
			row.terminalPID, _ = unix.Getsid(pid)
			row.cwd, _ = os.Readlink(prefix + "cwd")
			name, _ := os.ReadFile(prefix + "comm")
			row.process = strings.TrimSpace(string(name))
			result = append(result, row)
			delete(sockets, link)
		}
	}
	return result, nil
}
