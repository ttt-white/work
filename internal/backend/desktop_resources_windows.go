package backend

import (
	"context"
	"errors"
	"os"
	"slices"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	globalMemoryStatus = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx")
	getProcessMemory   = windows.NewLazySystemDLL("kernel32.dll").NewProc("K32GetProcessMemoryInfo")
)

func physicalMemory() int64 {
	var info struct { // MEMORYSTATUSEX
		length, load  uint32
		totalPhysical uint64
		other         [6]uint64
	}
	info.length = uint32(unsafe.Sizeof(info))
	if ok, _, _ := globalMemoryStatus.Call(uintptr(unsafe.Pointer(&info))); ok == 0 {
		return 0
	}
	return int64(info.totalPhysical)
}

func processWorkingSet(h windows.Handle) (int64, error) {
	var counters struct { // PROCESS_MEMORY_COUNTERS
		size, faults  uint32
		peak, working uintptr
		other         [6]uintptr
	}
	counters.size = uint32(unsafe.Sizeof(counters))
	if ok, _, err := getProcessMemory.Call(uintptr(h), uintptr(unsafe.Pointer(&counters)), uintptr(counters.size)); ok == 0 {
		return 0, err
	}
	return int64(counters.working), nil
}

const processSampleAccess = windows.PROCESS_QUERY_LIMITED_INFORMATION | windows.SYNCHRONIZE

func processTicks(h windows.Handle) (uint64, time.Duration, error) {
	var created, exited, kernel, user windows.Filetime
	if err := windows.GetProcessTimes(h, &created, &exited, &kernel, &user); err != nil {
		return 0, 0, err
	}
	// GetProcessTimes leaves the exit timestamp undefined for a live process.
	state, err := windows.WaitForSingleObject(h, 0)
	if err != nil {
		return 0, 0, err
	}
	if state != uint32(windows.WAIT_TIMEOUT) {
		return 0, 0, os.ErrProcessDone
	}
	ticks := func(t windows.Filetime) uint64 { return uint64(t.HighDateTime)<<32 | uint64(t.LowDateTime) }
	return ticks(created), time.Duration(ticks(kernel)+ticks(user)) * 100, nil
}

// Take a short paired sample of Work and its descendants only. Keep each
// handle open across both samples so recycling a PID cannot splice counters.
func (s *AppService) desktopProcesses(ctx context.Context, terminals ...*PTYSession) (map[int]ObservedProcess, error) {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return nil, err
	}
	defer windows.CloseHandle(snap)
	entries := map[int]ObservedProcess{}
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for err = windows.Process32First(snap, &entry); err == nil; err = windows.Process32Next(snap, &entry) {
		entries[int(entry.ProcessID)] = ObservedProcess{Parent: int(entry.ParentProcessID), name: windows.UTF16ToString(entry.ExeFile[:])}
	}
	if !errors.Is(err, windows.ERROR_NO_MORE_FILES) {
		return nil, err
	}
	// A shell or agent helper can exit before its child. Use job membership
	// to keep descendants attached after the parent leaves the snapshot.
	jobs := map[int]*processJob{}
	for _, sess := range terminals {
		if sess.ptmx != nil && sess.Cmd != nil && sess.Cmd.Process != nil {
			jobs[sess.Cmd.Process.Pid] = sess.ptmx.job
		}
	}
	s.activity.mu.Lock()
	for _, turn := range s.activity.turns {
		if pid := int(turn.pid.Load()); pid > 1 {
			jobs[pid] = turn.job.Load()
		}
	}
	s.activity.mu.Unlock()
	for root, job := range jobs {
		for _, id := range job.pids() {
			if p, ok := entries[id]; ok && id != root {
				p.Parent = root
				entries[id] = p
			}
		}
	}
	children := map[int][]int{}
	for id, p := range entries {
		children[p.Parent] = append(children[p.Parent], id)
	}
	type sample struct {
		h       windows.Handle
		started uint64
		cpu     time.Duration
		at      time.Time
	}
	samples := map[int]sample{}
	defer func() {
		for _, s := range samples {
			windows.CloseHandle(s.h)
		}
	}()
	var partial error
	queue := []int{os.Getpid()}
	for len(queue) > 0 {
		if err = ctx.Err(); err != nil {
			return nil, err
		}
		id := queue[0]
		queue = queue[1:]
		if _, seen := samples[id]; seen {
			continue
		}
		h, e := windows.OpenProcess(processSampleAccess, false, uint32(id))
		if e != nil {
			if errors.Is(e, windows.ERROR_ACCESS_DENIED) {
				partial = e
			}
			continue
		}
		started, cpu, e := processTicks(h)
		if e != nil || started < samples[entries[id].Parent].started {
			windows.CloseHandle(h)
			continue
		}
		samples[id] = sample{h, started, cpu, time.Now()}
		queue = append(queue, children[id]...)
	}
	if _, ok := samples[os.Getpid()]; !ok {
		return nil, errors.New("无法读取当前进程")
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(80 * time.Millisecond):
	}
	out := make(map[int]ObservedProcess, len(samples))
	for id, s := range samples {
		if err = ctx.Err(); err != nil {
			return nil, err
		}
		_, cpu, e := processTicks(s.h)
		if e != nil {
			continue
		}
		elapsed := time.Since(s.at)
		memory, e := processWorkingSet(s.h)
		if e != nil {
			partial = e
			continue
		}
		proc := entries[id]
		proc.Usage = ResourceMetrics{CPU: 100 * float64(cpu-s.cpu) / float64(elapsed), Memory: memory}
		out[id] = proc
	}
	return out, partial
}

func foregroundPID(sess *PTYSession) int {
	if sess.ptmx == nil || sess.Cmd == nil || sess.Cmd.Process == nil {
		return 0
	}
	// ConPTY has no POSIX foreground group. Only label a child when there
	// is exactly one. With several, keep the foreground state unknown.
	root := sess.Cmd.Process.Pid
	ids := sess.ptmx.job.pids()
	if !slices.Contains(ids, root) {
		return 0
	}
	if len(ids) == 1 {
		return root
	}
	if len(ids) == 2 {
		for _, id := range ids {
			if id != root {
				return id
			}
		}
	}
	return 0
}

func hangupTerminal(sess *PTYSession) bool {
	return sess.ptmx != nil && sess.ptmx.in.Close() == nil
}

func processDirectories(ctx context.Context, pids []int, terminals ...*PTYSession) map[int]string {
	dirs := map[int]string{}
	for _, sess := range terminals {
		if ctx.Err() != nil {
			break
		}
		if sess.Cmd != nil && sess.Cmd.Process != nil && slices.Contains(pids, sess.Cmd.Process.Pid) && sess.WindowID == workspaceWindowID(ctx) {
			dirs[sess.Cmd.Process.Pid] = verifiedTerminalDirectory(sess.Workspace, terminalDirectoryHint(sess))
		}
	}
	return dirs
}
