package backend

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"unsafe"

	"golang.org/x/sys/windows"
)

func defaultInteractiveShell() string {
	for _, name := range []string{"pwsh.exe", "powershell.exe", "cmd.exe"} {
		if path, err := exec.LookPath(name); err == nil {
			return path
		}
	}
	return "cmd.exe"
}
func interactiveShellArgs(shell, command string) []string {
	if strings.EqualFold(filepath.Base(shell), "cmd.exe") {
		if command == "" {
			return []string{"/d"}
		}
		return []string{"/d", "/s", "/c", command}
	}
	if command == "" {
		// Report the current filesystem directory without replacing the user's
		// prompt text or changing the PowerShell profile on disk.
		const prompt = `$global:__workPrompt=$function:prompt; function global:prompt { $text=& $global:__workPrompt; if ($PWD.Provider.Name -eq 'FileSystem') { [Console]::Write(('{0}]9;9;"{1}"{2}' -f [char]27,$PWD.ProviderPath,[char]7)) }; $text }`
		return []string{"-NoLogo", "-NoExit", "-Command", prompt}
	}
	return []string{"-NoLogo", "-Command", command}
}

// ConPTY has separate input/output pipes. ClosePseudoConsole may wait for its
// output to drain, so the process waiter and output reader must be independent.
type terminalDevice struct {
	in, out *os.File
	job     *processJob
	report  directoryReport
	cwd     atomic.Pointer[string]
	mu      sync.Mutex
	console windows.Handle
	done    chan struct{}
}

func (d *terminalDevice) Read(b []byte) (int, error) {
	n, err := d.out.Read(b)
	if path := d.report.read(b[:n]); path != "" {
		d.cwd.Store(&path)
	}
	return n, err
}

func terminalDirectoryHint(sess *PTYSession) string {
	if sess.ptmx != nil {
		if dir := sess.ptmx.cwd.Load(); dir != nil {
			return *dir
		}
	}
	if sess.Cmd != nil {
		return sess.Cmd.Dir
	}
	return ""
}
func (d *terminalDevice) Write(b []byte) (int, error) { return d.in.Write(b) }
func (d *terminalDevice) resize(cols, rows uint16) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.console == 0 {
		return os.ErrClosed
	}
	if cols > 32767 || rows > 32767 {
		return errors.New("终端尺寸超出范围")
	}
	return windows.ResizePseudoConsole(d.console, windows.Coord{X: int16(cols), Y: int16(rows)})
}
func (d *terminalDevice) closeConsole() {
	d.mu.Lock()
	h := d.console
	d.console = 0
	d.mu.Unlock()
	if h != 0 {
		windows.ClosePseudoConsole(h)
	}
}
func (d *terminalDevice) Close() error {
	d.job.close()
	_ = d.in.Close()
	err := d.out.Close()
	d.closeConsole()
	return err
}
func (d *terminalDevice) wait(*exec.Cmd) { <-d.done }

func openTerminal(cmd *exec.Cmd, workspace string, cols, rows uint16) (*terminalDevice, error) {
	if cmd.Err != nil {
		return nil, cmd.Err
	}
	if cols > 32767 || rows > 32767 {
		return nil, errors.New("终端尺寸超出范围")
	}
	if err := windows.NewLazySystemDLL("kernel32.dll").NewProc("CreatePseudoConsole").Find(); err != nil {
		return nil, errors.New("内置终端需要 Windows 10 1809 或更高版本")
	}
	input, writer, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	defer input.Close()
	reader, output, err := os.Pipe()
	if err != nil {
		writer.Close()
		return nil, err
	}
	defer output.Close()
	d := &terminalDevice{in: writer, out: reader, done: make(chan struct{})}
	started := false
	defer func() {
		if !started {
			d.Close()
		}
	}()
	err = windows.CreatePseudoConsole(windows.Coord{X: int16(cols), Y: int16(rows)}, windows.Handle(input.Fd()), windows.Handle(output.Fd()), 0, &d.console)
	if err != nil {
		return nil, err
	}
	d.job, err = newProcessJob(workspace)
	if err != nil {
		return nil, err
	}
	attrs, err := windows.NewProcThreadAttributeList(2)
	if err != nil {
		return nil, err
	}
	defer attrs.Delete()
	// PROC_THREAD_ATTRIBUTE_JOB_LIST assigns the job before any code in
	// the shell can spawn a child. lpValue points to an array of handles.
	const jobList = 0x0002000d
	job := d.job.handle
	if err = attrs.Update(jobList, unsafe.Pointer(&job), unsafe.Sizeof(job)); err != nil {
		return nil, err
	}
	// The API expects the HPCON value itself in lpValue, not its address.
	if err = attrs.Update(windows.PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE, *(*unsafe.Pointer)(unsafe.Pointer(&d.console)), unsafe.Sizeof(d.console)); err != nil {
		return nil, err
	}
	var si windows.StartupInfoEx
	si.Cb = uint32(unsafe.Sizeof(si))
	// Explicitly leave the standard handles empty so Windows binds them to
	// ConPTY instead of inheriting a CLI or host process's redirected streams.
	si.Flags = windows.STARTF_USESTDHANDLES
	si.ProcThreadAttributeList = attrs.List()
	path, err := windows.UTF16PtrFromString(cmd.Path)
	if err != nil {
		return nil, err
	}
	commandLine := windows.ComposeCommandLine(cmd.Args)
	if cmd.SysProcAttr != nil && cmd.SysProcAttr.CmdLine != "" {
		commandLine = cmd.SysProcAttr.CmdLine
	}
	line, err := windows.UTF16PtrFromString(commandLine)
	if err != nil {
		return nil, err
	}
	var cwd *uint16
	if cmd.Dir != "" {
		cwd, err = windows.UTF16PtrFromString(cmd.Dir)
		if err != nil {
			return nil, err
		}
	}
	env := cmd.Environ()
	if strings.EqualFold(filepath.Base(cmd.Path), "cmd.exe") && len(cmd.Args) == 2 && cmd.Args[1] == "/d" {
		prompt := "$P$G"
		env = slices.DeleteFunc(env, func(pair string) bool {
			key, value, _ := strings.Cut(pair, "=")
			if !strings.EqualFold(key, "PROMPT") {
				return false
			}
			if value != "" {
				prompt = value
			}
			return true
		})
		env = append(env, `PROMPT=$E]9;9;"$P"$E\`+prompt)
	}
	slices.SortFunc(env, func(a, b string) int { return strings.Compare(strings.ToUpper(a), strings.ToUpper(b)) })
	var block []uint16
	for _, kv := range env {
		p, e := windows.UTF16FromString(kv)
		if e != nil {
			return nil, e
		}
		block = append(block, p...)
	}
	block = append(block, 0)
	var pi windows.ProcessInformation
	err = windows.CreateProcess(path, line, nil, nil, false, windows.EXTENDED_STARTUPINFO_PRESENT|windows.CREATE_UNICODE_ENVIRONMENT, &block[0], cwd, &si.StartupInfo, &pi)
	if err != nil {
		return nil, err
	}
	windows.CloseHandle(pi.Thread)
	defer windows.CloseHandle(pi.Process)
	cmd.Process, err = os.FindProcess(int(pi.ProcessId))
	if err != nil {
		_ = windows.TerminateProcess(pi.Process, 1)
		return nil, err
	}
	started = true
	go func() {
		cmd.ProcessState, _ = cmd.Process.Wait()
		d.job.close()
		d.closeConsole()
		close(d.done)
	}()
	return d, nil
}
