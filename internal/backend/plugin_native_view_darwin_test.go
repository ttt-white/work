//go:build plugin_native && darwin && arm64

package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/egoist/mygo"
	"golang.org/x/sys/unix"
	"ttjl/work/internal/nativeview"
)

// The host fixture starts in an empty registry and project. Invoke with
// WORK_NATIVE_PLUGIN_DIST=/.../终端/dist go test -tags=plugin_native
// -exec '/usr/bin/env HOME=/.../scratch XDG_CONFIG_HOME=/.../scratch/.config SHELL=/bin/zsh'
// -run '^TestPluginNativeView$' ./internal/backend. WORK_NATIVE_CYCLES=100
// checks repeated clean exits in addition to the initial crash test.
func TestPluginNativeView(t *testing.T) {
	dir := os.Getenv("WORK_NATIVE_PLUGIN_DIST")
	if dir == "" {
		t.Skip("set WORK_NATIVE_PLUGIN_DIST for the native terminal integration")
	}
	if os.Getenv("XDG_CONFIG_HOME") != filepath.Join(os.Getenv("HOME"), ".config") || !strings.HasPrefix(os.Getenv("HOME"), os.TempDir()) {
		t.Fatal("launch the test binary via -exec with an isolated scratch HOME and XDG_CONFIG_HOME")
	}
	cycles := 1
	if raw := os.Getenv("WORK_NATIVE_CYCLES"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 100 {
			t.Fatal("invalid WORK_NATIVE_CYCLES")
		}
		cycles = n
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Duration(45+cycles*4)*time.Second)
	defer cancel()
	mygo.SetFrontend(fstest.MapFS{"index.html": {Data: []byte(`<!doctype html><meta charset=utf-8><title>Native view test</title><script>
    window.call=(method,...args)=>mygo.call('PluginService.'+method,...args);
    window.events=[];mygo.on('plugin-signaled',s=>{if(s.type==='native')events.push(JSON.parse(s.data))});
    window.rect={x:24,y:40,width:704,height:408,occlusions:[{x:60,y:60,width:100,height:60}]};
    window.openPage=()=>call('NativeOpen',ref,'terminal','native-test',rect);
    window.expect=async(kind)=>{for(let n=0;n<500;n++){
        if(events.some(e=>e.id===current.id&&e.kind===kind))return;
        await new Promise(r=>setTimeout(r,30));
    }throw Error('expected '+kind+': '+JSON.stringify(events.slice(-4)))};
    </script>`)}})
	w := mygo.NewWindow(mygo.WindowOptions{Title: "Work · 原生插件验证", Width: 760, Height: 480, Hidden: true, Page: mygo.PageOptions{Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff}})
	w.OnClosed(func() { nativePlugins.closeWindow(w.ID()) })
	defer w.Destroy()
	ready := make(chan struct{}, 1)
	w.Page().OnDidFinishLoad(func() {
		select {
		case ready <- struct{}{}:
		default:
		}
	})
	if err := w.Page().LoadURL("/"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-ready:
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	w.Show()
	w.Focus()
	run := func(script string) {
		t.Helper()
		value, err := w.Page().EvalContext(ctx, "(async()=>{"+script+";return true})()")
		if err != nil || value != true {
			t.Fatal(err, value, script)
		}
	}
	path, _ := json.Marshal(dir)
	run(fmt.Sprintf(`const stage=await call('Inspect',{kind:'folder',path:%s},'','');
    await call('Install',stage.id,true);
    const s=await call('List'),{key,hash}=stage.release.manifest;
    window.ref={key,hash,project:s.project,identity:s.identity,epoch:s.epoch};
    if(s.installed.find(i=>i.current.manifest.key===key).running)throw Error('unexpected auto-start');
    if(await openPage().then(()=>true,()=>false))throw Error('opened without native consent');
    await call('Grant',ref,'workspace:read',true);await call('Grant',ref,'native:view',true);`, path))
	open := func() (nativeview.Session, int32, string) {
		t.Helper()
		run(`events.length=0;window.current=await openPage();await expect('presented')`)
		nativePlugins.mu.Lock()
		defer nativePlugins.mu.Unlock()
		for _, v := range nativePlugins.nativeViews {
			if v.window == w && v.view != nil && v.pid > 1 {
				return v.view, v.pid, v.directory
			}
		}
		t.Fatal("missing live native session")
		return nil, 0, ""
	}
	view, pid, cache := open()
	if !nativePlugins.app.hasRunningWork() {
		t.Fatal("native process not included in quit confirmation")
	}
	run(`await call('NativeLayout',current.id,rect,false,false);
    rect.width=660;events.length=0;
    if((await openPage()).id!==current.id) throw Error('remount replaced session');
    await expect('presented');`)
	work := nativePlugins.app.Projects.Current
	if err := os.WriteFile(filepath.Join(work, "output.pl"), []byte(nativeOutputProof), 0600); err != nil {
		t.Fatal(err)
	}
	view.InsertText("/usr/bin/perl ./output.pl\r")
	proof := filepath.Join(work, "proof")
	waitNative(t, 25*time.Second, func() bool { _, err := os.Stat(proof); return err == nil })
	content, err := os.ReadFile(proof)
	if err != nil || !strings.HasPrefix(string(content), "10485760 ") {
		t.Fatalf("output proof: %s (%v)", content, err)
	}
	t.Logf("Shell wrote %s; the terminal answered a cursor status request at end of stream", content)
	children := nativeTestChildren(t, pid)
	// Only signal the exact process created by this test host.
	info, err := unix.SysctlKinfoProc("kern.proc.pid", int(pid))
	if err != nil || info.Proc.P_pid != pid || int(info.Eproc.Ppid) != os.Getpid() || int(info.Eproc.Ucred.Uid) != os.Getuid() {
		t.Fatalf("native test helper identity changed: %d", pid)
	}
	if err = unix.Kill(int(pid), unix.SIGKILL); err != nil {
		t.Fatal(err)
	}
	run(`await expect('crashed');const again=await openPage();
    if(!again.reason||again.id!==current.id)throw Error('crashed command was restarted');
    await call('NativeClose',current.id)`)
	waitNativeExit(t, pid, cache, children)
	t.Log("install, authorization, hide/resume, resize, crash isolation and explicit restart gate passed")
	for n := 1; n <= cycles; n++ {
		_, pid, cache = open()
		children = nativeTestChildren(t, pid)
		run(`await call('NativeClose',current.id)`)
		waitNativeExit(t, pid, cache, children)
		if n == 1 || n%20 == 0 || n == cycles {
			runtime.GC()
			fds, _ := os.ReadDir("/dev/fd")
			rss, _ := exec.Command("/bin/ps", "-o", "rss=", "-p", strconv.Itoa(os.Getpid())).Output()
			t.Logf("%d/%d native lifecycles: host RSS %s KiB, %d file descriptors", n, cycles, strings.TrimSpace(string(rss)), len(fds))
		}
	}
	_, pid, cache = open()
	children = nativeTestChildren(t, pid)
	run(`await call('Grant',ref,'native:view',false);if(await openPage().then(()=>true,()=>false))throw Error('opened after revocation')`)
	waitNativeExit(t, pid, cache, children)
	run(`await call('Manage',ref.key,ref.hash,'uninstall');if((await call('List')).installed.some(i=>i.current.manifest.key===ref.key))throw Error('not removed')`)
	if nativePlugins.hasNativeSessions() {
		t.Fatal("native sessions leaked after uninstall")
	}
}

func waitNative(t *testing.T, timeout time.Duration, check func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for !check() {
		if time.Now().After(deadline) {
			t.Fatal("native plugin condition timed out")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// A clean host registry alone doesn't tell us whether a PTY child survived.
func nativeTestChildren(t *testing.T, pid int32) []int {
	t.Helper()
	var children []int
	waitNative(t, 3*time.Second, func() bool {
		out, err := exec.Command("/usr/bin/pgrep", "-P", strconv.Itoa(int(pid))).Output()
		if err != nil {
			return false
		}
		for _, value := range strings.Fields(string(out)) {
			child, err := strconv.Atoi(value)
			if err != nil || child <= 1 {
				t.Fatal("invalid helper child", value)
			}
			children = append(children, child)
		}
		return len(children) > 0
	})
	return children
}

func waitNativeExit(t *testing.T, pid int32, dir string, children []int) {
	t.Helper()
	waitNative(t, 5*time.Second, func() bool {
		for _, child := range children {
			if !errors.Is(unix.Kill(child, 0), unix.ESRCH) {
				return false
			}
		}
		_, err := os.Stat(dir)
		return errors.Is(unix.Kill(int(pid), 0), unix.ESRCH) && errors.Is(err, os.ErrNotExist)
	})
}

// Use the standard terminal device-status response as a barrier. This verifies
// PTY acceptance and parsing of the tail, not the contents of every scrollback row.
const nativeOutputProof = `use strict;
use Time::HiRes 'time';
my $line = ("x" x 62) . "\r\n";
my $chunk = $line x 1024;
my $remaining = 10 * 1024 * 1024;
my $settings = qx(stty -g);
chomp $settings;
system("stty", "raw", "-echo")==0 or die;
END { system("stty", $settings) if $settings; }
my $start=time();
while ($remaining > 0) {
  my $n=syswrite(STDOUT, $chunk, $remaining<length($chunk)?$remaining:length($chunk));
  die unless $n;
  $remaining-=$n;
}
syswrite(STDOUT,"\e[6n");
$SIG{ALRM}=sub{die "timeout"};alarm 8;
my $answer="";
while (length($answer)<1024 && $answer !~ /\e\[\d+;\d+R/) {
  sysread(STDIN, my $cursor, 64) or die;
  $answer.=$cursor;
}
alarm 0;
die unless $answer =~ /\e\[\d+;\d+R/;
open(my $proof, '>', 'proof.tmp') or die;
printf $proof "10485760 bytes in %.3f seconds", time()-$start;
close($proof); rename 'proof.tmp','proof';
`
