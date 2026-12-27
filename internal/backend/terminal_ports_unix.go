//go:build darwin || linux

package backend

import (
	"context"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

// The PTY starts a new session. An interactive shell puts its foreground job
// into another group, so include it only if it belongs to that same session.
func terminalListeners(ctx context.Context, sessions []*PTYSession) map[*PTYSession][]TerminalPort {
	groups := map[int]*PTYSession{}
	for _, session := range sessions {
		if session.Cmd == nil || session.Cmd.Process == nil || session.ptmx == nil {
			continue
		}
		pid := session.Cmd.Process.Pid
		if sid, err := unix.Getsid(pid); err != nil || sid != pid || pid <= 1 {
			continue
		}
		groups[pid] = session
		if fd, err := session.ptmx.SyscallConn(); err == nil {
			_ = fd.Control(func(raw uintptr) {
				foreground, err := unix.IoctlGetInt(int(raw), unix.TIOCGPGRP)
				if err != nil || foreground <= 1 || foreground == pid {
					return
				}
				if sid, err := unix.Getsid(foreground); err == nil && sid == pid {
					groups[foreground] = session
				}
			})
		}
	}
	if len(groups) == 0 {
		return nil
	}
	ids := make([]string, 0, len(groups))
	for id := range groups {
		ids = append(ids, strconv.Itoa(id))
	}
	path := "/usr/sbin/lsof"
	if runtime.GOOS == "linux" {
		path = "/usr/bin/lsof"
	}
	lookup, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	out, err := exec.CommandContext(lookup, path, "-nP", "-a", "-g", strings.Join(ids, ","), "-iTCP", "-sTCP:LISTEN", "-Fpgtn").Output()
	if err != nil {
		return nil
	}
	found := map[*PTYSession][]TerminalPort{}
	var session *PTYSession
	var family string
	var pid int
	for line := range strings.SplitSeq(string(out), "\n") {
		if len(line) < 2 {
			continue
		}
		switch line[0] {
		case 'p':
			session = nil
			family = ""
			pid, _ = strconv.Atoi(line[1:])
		case 'g':
			group, _ := strconv.Atoi(line[1:])
			session = groups[group]
			if session != nil {
				if sid, err := unix.Getsid(pid); err != nil || sid != session.Cmd.Process.Pid {
					session = nil
				}
			}
		case 't':
			family = line[1:]
		case 'n':
			if session == nil {
				continue
			}
			if listener, ok := ParseTerminalPort(line[1:], family, session.Workspace); ok {
				found[session] = append(found[session], listener)
			}
		}
	}
	return found
}
