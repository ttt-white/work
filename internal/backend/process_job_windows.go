package backend

import (
	"errors"
	"os"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Each task has a private, non-inheritable job. Closing its last handle also
// reaps descendants which outlived the shell or still hold a pipe open.
type processJob struct {
	mu          sync.Mutex
	handle      windows.Handle
	workspaceID string
}

// A different checkout may later occupy the same name. Only the original
// directory can supply port ownership. Jobs still work if it is unreadable.
func jobWorkspaceID(workspace string) string {
	if workspace == "" {
		return ""
	}
	dir, err := os.Open(workspace)
	if err != nil {
		return ""
	}
	defer dir.Close()
	info, err := dir.Stat()
	if err != nil || !info.IsDir() {
		return ""
	}
	return sessionFileID(dir, info)
}

func (j *processJob) ownsWorkspace(workspace string) bool {
	return j != nil && j.workspaceID != "" && jobWorkspaceID(workspace) == j.workspaceID
}

func newProcessJob(workspace string) (*processJob, error) {
	h, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}
	var info windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err = windows.SetInformationJobObject(h, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		windows.CloseHandle(h)
		return nil, err
	}
	return &processJob{handle: h, workspaceID: jobWorkspaceID(workspace)}, nil
}

func (j *processJob) close() {
	if j == nil {
		return
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.handle != 0 {
		windows.CloseHandle(j.handle)
		j.handle = 0
	}
}

// Query the kernel membership list, including grandchildren with a departed
// parent. Parent PID alone cannot establish ownership on Windows.
func (j *processJob) pids() []int {
	if j == nil {
		return nil
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.handle == 0 {
		return nil
	}
	const headerSize = 8 // NumberOfAssignedProcesses, NumberOfProcessIdsInList
	const word = int(unsafe.Sizeof(uintptr(0)))
	for n := 16; n <= 1<<16; n *= 2 {
		buf := make([]uintptr, headerSize/word+n)
		var used uint32
		err := windows.QueryInformationJobObject(j.handle, windows.JobObjectBasicProcessIdList, uintptr(unsafe.Pointer(&buf[0])), uint32(len(buf)*word), &used)
		if errors.Is(err, windows.ERROR_MORE_DATA) {
			continue
		}
		if err != nil || used < headerSize {
			return nil
		}
		header := *(*[2]uint32)(unsafe.Pointer(&buf[0]))
		count := int(header[1])
		if header[0] > header[1] {
			continue
		}
		if count > n || count > int(used-headerSize)/word {
			return nil
		}
		pids := make([]int, 0, count)
		for _, id := range buf[headerSize/word : headerSize/word+count] {
			pids = append(pids, int(id))
		}
		return pids
	}
	return nil
}

var isProcessInJob = windows.NewLazySystemDLL("kernel32.dll").NewProc("IsProcessInJob")

func (j *processJob) contains(process windows.Handle) bool {
	if j == nil {
		return false
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.handle == 0 {
		return false
	}
	var member int32
	ok, _, _ := isProcessInJob.Call(uintptr(process), uintptr(j.handle), uintptr(unsafe.Pointer(&member)))
	return ok != 0 && member != 0
}
