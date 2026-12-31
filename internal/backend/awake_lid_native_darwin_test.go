//go:build darwin && !ios && roadmap_native && !plugin_native

package backend

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestAwakeNativeLidRecovery(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires production renderer")
	}
	project := filepath.Join(t.TempDir(), "projects.json")
	a := NewAwakeController(project)
	a.Acquire = func(string, bool) func() { return func() {} }
	a.detectLid()
	if a.runLid == nil {
		t.Skip("requires Mac notebook")
	}
	// Keep the controller and IPC. Both the power assertion and the
	// privileged helper are simulated; no authorization or pmset writes.
	var attempts atomic.Int32
	reject := make(chan struct{})
	commands := make(chan string, 1)
	a.runLid = func(ctx context.Context, changes <-chan bool, report func(bool)) error {
		if attempts.Add(1) == 1 {
			select {
			case <-ctx.Done():
				return nil
			case <-reject:
				return errors.New("测试授权未通过")
			}
		}
		client, helper := net.Pipe()
		defer client.Close()
		go func() {
			defer helper.Close()
			var commandsSent string
			defer func() { commands <- commandsSent }()
			var one [1]byte
			for {
				if _, err := io.ReadFull(helper, one[:]); err != nil {
					return
				}
				commandsSent += string(one[:])
				if _, err := helper.Write(one[:]); err != nil {
					return
				}
			}
		}()
		return controlLid(ctx, client, changes, report, nil)
	}
	s := nativeRoadmap
	orig := s.awake
	mygo.RunOnMain(func() { s.awake = a })
	t.Cleanup(func() { mygo.RunOnMain(func() { a.Stop(); s.awake = orig }) })
	_, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "AppService.GetAwakeStatus", "AppService.SetAwakeMode", "AppService.SetAwakeLid":
			return true
		}
		return false
	})
	run(`(await wait(()=>$('[data-app-rail-item=account]'))).click();
 (await wait(()=>$('[data-settings-nav=agents]'))).click();
 window.lid=()=>$('[aria-label="合盖保持联网"]');
 window.awakeMode=label=>[...document.querySelectorAll('[aria-label="防止电脑休眠"] button:not(:disabled)')].find(el=>el.innerText.trim()===label);
 await wait(()=>lid()?.disabled);(await wait(()=>awakeMode('智能体'))).click();
 (await wait(()=>!lid().disabled&&lid())).click();
 await wait(()=>lid().disabled&&document.body.innerText.includes('正在申请授权'));`)
	close(reject)
	run(`await wait(()=>!lid().disabled&&lid().getAttribute('aria-checked')==='false'&&document.body.innerText.includes('测试授权未通过'));
 lid().click();await wait(()=>!lid().disabled&&lid().getAttribute('aria-checked')==='true'&&document.body.innerText.includes('等待智能体开始工作'));`)
	s.agentRunning(1)
	run(`await wait(()=>!lid().disabled&&document.body.innerText.includes('已生效，请注意电量和散热'));`)
	if state := s.GetAwakeStatus(); !state.Active || !state.LidActive || state.LidError != "" {
		t.Fatal(state)
	}
	s.agentRunning(-1)
	run(`await wait(()=>!lid().disabled&&document.body.innerText.includes('等待智能体开始工作'));`)
	s.agentRunning(1)
	run(`await wait(()=>!lid().disabled&&document.body.innerText.includes('已生效，请注意电量和散热'));
 awakeMode('关闭').click();await wait(()=>lid().disabled&&lid().getAttribute('aria-checked')==='false'&&!document.body.innerText.includes('正在恢复休眠设置'));`)
	s.agentRunning(-1)
	select {
	case states := <-commands:
		if states != "01010" {
			t.Fatalf("helper received %q", states)
		}
	case <-time.After(time.Second):
		t.Fatal("helper not released")
	}
	if state := s.GetAwakeStatus(); state.LidActive || state.LidEnabled || state.LidPending || state.Active || state.Mode != "off" || state.LidError != "" {
		t.Fatal(state)
	}
	if state := NewAwakeController(project).Status(); state.LidEnabled || state.Mode != "off" {
		t.Fatal("persisted lid permission")
	}
	t.Log("detected Mac lid; simulated administrator denial/retry and helper acknowledgements 01010; agent work and shutdown restored state without real lid closure or sleep writes")
}

// A failed read may still have printed the header. Treating that as the
// default SleepDisabled=0 would acknowledge a restore that never took effect.
func TestAwakeNativeLidReadbackFailure(t *testing.T) {
	if os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires production renderer")
	}
	dir, err := os.MkdirTemp("/tmp", "work-lid-test-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	addr := &net.UnixAddr{Name: filepath.Join(dir, "socket"), Net: "unix"}
	listener, err := net.ListenUnix("unix", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	// Run the embedded shell logic directly as the current user. Simulate
	// a silent first restore failure followed by a truncated readback.
	script := `
value=0
retry=0
logfile=$1.log
fake_pmset() {
  if [[ $1 == -g ]]; then
    print 'Currently in use:'
    if (( retry && value )); then return 1; fi
    print "SleepDisabled $value"
  else
    [[ $1 == -a && $2 == disablesleep ]] || exit 2
    print -rn -- "$3" >> "$logfile"
    if [[ $3 == 0 && $retry == 0 ]]; then retry=1; else value=$3; fi
  fi
}
` + strings.ReplaceAll(lidScript, "/usr/bin/pmset", "fake_pmset")
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/bin/zsh", "-f", "-c", script, "work", addr.Name)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait(); listener.Close() }()
	conn, err := listener.AcceptUnix()
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	a := NewAwakeController(filepath.Join(dir, "projects.json"))
	a.Acquire = func(string, bool) func() { return func() {} }
	a.runLid = func(ctx context.Context, changes <-chan bool, report func(bool)) error {
		defer conn.Close()
		return controlLid(ctx, conn, changes, report, nil)
	}
	s := nativeRoadmap
	orig := s.awake
	mygo.RunOnMain(func() { s.awake = a })
	t.Cleanup(func() { mygo.RunOnMain(func() { a.Stop(); s.awake = orig }) })
	_, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		return c.Method == "AppService.GetAwakeStatus" || c.Method == "AppService.SetAwakeMode" || c.Method == "AppService.SetAwakeLid"
	})
	run(`(await wait(()=>$('[data-app-rail-item=account]'))).click();
 (await wait(()=>$('[data-settings-nav=agents]'))).click();
 const lid=()=>$('[aria-label="合盖保持联网"]');
 const mode=label=>[...document.querySelectorAll('[aria-label="防止电脑休眠"] button:not(:disabled)')].find(el=>el.innerText.trim()===label);
 (await wait(()=>mode('开启'))).click();
 (await wait(()=>!lid()?.disabled&&lid())).click();
 await wait(()=>!lid().disabled&&document.body.innerText.includes('已生效，请注意电量和散热'));
 mode('关闭').click();await wait(()=>lid().disabled&&lid().getAttribute('aria-checked')==='false'&&!document.body.innerText.includes('正在恢复休眠设置'));`)
	select {
	case <-done:
	case <-ctx.Done():
		t.Fatal("helper did not exit")
	}
	writes, err := os.ReadFile(addr.Name + ".log")
	state := s.GetAwakeStatus()
	if err != nil || string(writes) != "100" || state.LidPending || state.LidActive || state.LidEnabled || !strings.Contains(state.LidError, "无法确认已恢复系统睡眠") {
		t.Fatalf("restore writes %q (%v), state %+v", writes, err, state)
	}
	run(`await wait(()=>document.body.innerText.includes('无法确认已恢复系统睡眠'));`)
	t.Log("failed partial readback rejected; visible recovery warning and helper retried restore on exit")
}
