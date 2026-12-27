package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var getExtendedTCPTable = windows.NewLazySystemDLL("iphlpapi.dll").NewProc("GetExtendedTcpTable")

func windowsTCPTable(ctx context.Context, family uint32) ([]localListener, error) {
	const tcpTableOwnerPIDListener = 3
	var size uint32 = 16384
	for retry := 0; retry < 5 && size > 0 && size <= 16<<20; retry++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		data := make([]byte, size)
		rc, _, _ := getExtendedTCPTable.Call(uintptr(unsafe.Pointer(&data[0])), uintptr(unsafe.Pointer(&size)), 0, uintptr(family), tcpTableOwnerPIDListener, 0)
		switch windows.Errno(rc) {
		case 0:
			return windowsListenerRows(data[:min(int(size), len(data))], family == windows.AF_INET6)
		case windows.ERROR_INSUFFICIENT_BUFFER:
			continue
		case windows.ERROR_NOT_SUPPORTED:
			if family == windows.AF_INET6 {
				return nil, nil
			}
		}
		return nil, windows.Errno(rc)
	}
	return nil, errors.New("本机端口表变化过快，请刷新重试")
}

// Only return the current user's processes. The creation time distinguishes
// a recycled PID without reading arguments, process memory or environment.
func listenerProcess(h windows.Handle, user *windows.SID) (name, identity string) {
	var token windows.Token
	if windows.OpenProcessToken(h, windows.TOKEN_QUERY, &token) != nil {
		return "", ""
	}
	defer token.Close()
	owner, err := token.GetTokenUser()
	if err != nil || !owner.User.Sid.Equals(user) {
		return "", ""
	}
	started, _, err := processTicks(h)
	if err != nil {
		return "", ""
	}
	var path [1024]uint16
	size := uint32(len(path))
	if windows.QueryFullProcessImageName(h, 0, &path[0], &size) != nil {
		return "", ""
	}
	return filepath.Base(windows.UTF16ToString(path[:size])), strconv.FormatUint(started, 10)
}

func localListeners(ctx context.Context) ([]localListener, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, err
	}
	var result []localListener
	processes := make(map[int]localListener)
	for _, family := range []uint32{windows.AF_INET, windows.AF_INET6} {
		rows, err := windowsTCPTable(ctx, family)
		if err != nil {
			return nil, err
		}
		for _, row := range rows {
			if err = ctx.Err(); err != nil {
				return nil, err
			}
			proc, seen := processes[row.pid]
			if !seen {
				h, e := windows.OpenProcess(processSampleAccess, false, uint32(row.pid))
				if e == nil {
					proc.process, proc.identity = listenerProcess(h, user.User.Sid)
					windows.CloseHandle(h)
				}
				processes[row.pid] = proc
			}
			if proc.identity != "" {
				row.process, row.identity = proc.process, proc.identity
				result = append(result, row)
			}
		}
	}
	return result, nil
}

type windowJob struct {
	workspace string
	root      int
	job       *processJob
}

// The cached listener table is shared between windows. Ownership is always
// resolved for this caller against live jobs, never inferred from a path.
func (s *AppService) windowJobs(ctx context.Context) []windowJob {
	window := workspaceWindowID(ctx)
	// Background operations without a caller share the fallback ID. Matching
	// that ID is never evidence that a particular window launched the job.
	if window == 0 {
		return nil
	}
	var jobs []windowJob
	for _, sess := range s.managedTerminals() {
		if sess.WindowID != window || sess.launchWindowID != window || sess.ptmx == nil || sess.Cmd == nil || sess.Cmd.Process == nil {
			continue
		}
		jobs = append(jobs, windowJob{sess.Workspace, sess.Cmd.Process.Pid, sess.ptmx.job})
	}
	s.activity.mu.Lock()
	defer s.activity.mu.Unlock()
	for _, turn := range s.activity.turns {
		pid := int(turn.pid.Load())
		if job := turn.job.Load(); job != nil && turn.windowID == window && pid > 1 {
			jobs = append(jobs, windowJob{turn.workspace, pid, job})
		}
	}
	return jobs
}

func (s *AppService) attachPortOwners(ctx context.Context, rows []localListener, locations []workspaceLocation) []localListener {
	if len(rows) == 0 {
		return rows
	}
	owners := map[int]string{}
	for _, owner := range s.windowJobs(ctx) {
		root, err := CanonicalPath(owner.workspace)
		// A removed worktree must not fall back to a registered ancestor.
		if err != nil || !strings.EqualFold(portLocation(locations, root).root, root) || !owner.job.ownsWorkspace(root) {
			continue
		}
		for _, pid := range owner.job.pids() {
			if pid == owner.root {
				continue
			}
			if _, ambiguous := owners[pid]; ambiguous {
				owners[pid] = ""
			} else {
				owners[pid] = root
			}
		}
	}
	result := slices.Clone(rows)
	for i, row := range result {
		result[i].cwd = owners[row.pid]
	}
	return result
}

func terminalListeners(ctx context.Context, sessions []*PTYSession) map[*PTYSession][]TerminalPort {
	rows, err := localListeners(ctx)
	if err != nil {
		return nil
	}
	owners := map[int]*PTYSession{}
	for _, sess := range sessions {
		if sess.ptmx == nil {
			continue
		}
		for _, pid := range sess.ptmx.job.pids() {
			owners[pid] = sess
		}
	}
	found := map[*PTYSession][]TerminalPort{}
	for _, row := range rows {
		if sess := owners[row.pid]; sess != nil {
			if port, ok := ParseTerminalPort(row.address, row.family, sess.Workspace); ok {
				found[sess] = append(found[sess], port)
			}
		}
	}
	return found
}

func stopLocalService(ctx context.Context, s *AppService, row WorkspacePort) error {
	denied := errors.New("只能停止当前窗口启动且归属明确的工作区服务")
	if !row.CanStop || row.PID <= 1 || row.PID == os.Getpid() || row.PID == os.Getppid() || row.Workspace == "" || row.Identity == "" || protectedPortProcess(row.Process) {
		return denied
	}
	h, err := windows.OpenProcess(processSampleAccess|windows.PROCESS_TERMINATE, false, uint32(row.PID))
	if err != nil {
		return denied
	}
	defer windows.CloseHandle(h)
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return denied
	}
	name, identity := listenerProcess(h, user.User.Sid)
	if name != row.Process || identity != row.Identity {
		return denied
	}
	// Recheck the listener with the target handle held. Never kill a PID by
	// name or target the entire console when only one service was confirmed.
	if _, err = CurrentPort(s, ctx, row); err != nil {
		return err
	}
	for _, owner := range s.windowJobs(ctx) {
		if row.PID == owner.root || !sameRepositoryRoot(filepath.Clean(owner.workspace), row.Workspace) || !owner.job.ownsWorkspace(row.Workspace) || !owner.job.contains(h) {
			continue
		}
		if err = ctx.Err(); err != nil {
			return err
		}
		if windows.TerminateProcess(h, 1) != nil {
			return errors.New("无法停止该工作区服务，请检查权限")
		}
		return nil
	}
	return denied
}
