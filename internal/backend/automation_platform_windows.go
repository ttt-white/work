package backend

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

func lockAutomationOwner(file *os.File) error {
	return windows.LockFileEx(windows.Handle(file.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &windows.Overlapped{})
}

func backgroundCommand(cmd *exec.Cmd) {
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_NO_WINDOW
	// cmd /s /c consumes its own surrounding quotes. Do not apply the
	// backslash quoting rules of CommandLineToArgvW to the script body.
	if len(cmd.Args) == 5 && strings.EqualFold(filepath.Base(cmd.Path), "cmd.exe") && cmd.Args[1] == "/d" && cmd.Args[2] == "/s" && cmd.Args[3] == "/c" {
		cmd.SysProcAttr.CmdLine = windows.ComposeCommandLine(cmd.Args[:4]) + ` "` + cmd.Args[4] + `"`
	}
}

func isolateAutomationCommand(cmd *exec.Cmd) { backgroundCommand(cmd) }

// os/exec owns the pipe setup and the process wait. Start suspended so the
// shell cannot create untracked grandchildren between Start and assignment.
func startAgentProcess(cmd *exec.Cmd, turn *ActiveTurn) error {
	var workspace string
	if turn != nil {
		workspace = turn.workspace
	}
	job, err := newProcessJob(workspace)
	if err != nil {
		return err
	}
	backgroundCommand(cmd)
	cmd.SysProcAttr.CreationFlags |= windows.CREATE_SUSPENDED
	if err = cmd.Start(); err != nil {
		job.close()
		return err
	}
	pid := uint32(cmd.Process.Pid)
	proc, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE|windows.SYNCHRONIZE, false, pid)
	if err == nil {
		err = windows.AssignProcessToJobObject(job.handle, proc)
	}
	if err == nil {
		err = resumeNewCommand(pid)
	}
	if err != nil {
		job.close()
		if proc != 0 {
			windows.CloseHandle(proc)
		}
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return err
	}
	if turn != nil {
		turn.job.Store(job)
	}
	// Waiting for cmd.Wait here would deadlock when a grandchild holds a
	// redirected pipe. A separate handle observes exit even on cancellation.
	go func() {
		defer windows.CloseHandle(proc)
		_, _ = windows.WaitForSingleObject(proc, windows.INFINITE)
		if turn != nil {
			turn.job.CompareAndSwap(job, nil)
		}
		job.close()
	}()
	return nil
}

var threadProcessID = windows.NewLazySystemDLL("kernel32.dll").NewProc("GetProcessIdOfThread")

func resumeNewCommand(pid uint32) error {
	snap, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPTHREAD, 0)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(snap)
	var t windows.ThreadEntry32
	t.Size = uint32(unsafe.Sizeof(t))
	for err = windows.Thread32First(snap, &t); err == nil; err = windows.Thread32Next(snap, &t) {
		if t.OwnerProcessID != pid {
			continue
		}
		thread, err := windows.OpenThread(windows.THREAD_SUSPEND_RESUME|windows.THREAD_QUERY_LIMITED_INFORMATION, false, t.ThreadID)
		if err != nil {
			return err
		}
		defer windows.CloseHandle(thread)
		if owner, _, _ := threadProcessID.Call(uintptr(thread)); uint32(owner) != pid {
			return os.ErrProcessDone
		}
		if n, err := windows.ResumeThread(thread); err != nil {
			return err
		} else if n == 1 {
			return nil
		}
	}
	return errors.New("无法启动受管理的进程")
}

func startWorkerCommand(cmd *exec.Cmd) error { return startAgentProcess(cmd, nil) }
