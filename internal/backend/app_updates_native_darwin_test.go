//go:build roadmap_native && !plugin_native && mygo_updates && arm64

package backend

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

// Opt-in only: use release metadata in scripts/release/updates.json for the
// feed, public key and target linker flags, and set WORK_AUDIT_UPDATES=1.
// The only self-updatable processes are copies inside a temporary .app.
func init() {
	if os.Getenv("WORK_AUDIT_UPDATES") != "1" {
		return
	}
	mygo.App.SetActivationPolicy(mygo.ActivationPolicyProhibited)
	if os.Getenv("WORK_UPDATES_PHASE") == "" {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		panic(err)
	}
	tmp, _ := filepath.EvalSymlinks(os.TempDir())
	exe, _ = filepath.EvalSymlinks(exe)
	root := filepath.Dir(filepath.Dir(filepath.Dir(filepath.Dir(exe))))
	if !strings.HasSuffix(exe, "/UpdateTest.app/Contents/MacOS/UpdateTest") || tmp == "" || !strings.HasPrefix(root, tmp+"/") || !strings.HasPrefix(filepath.Base(filepath.Dir(root)), "TestUpdatesNative") {
		panic("expected the temporary updater executable")
	}
	mygo.App.SetPath(mygo.PathUserData, filepath.Join(root, "profile"))
	switch os.Getenv("WORK_UPDATES_PHASE") {
	case "manual", "automatic":
		// The version comes from the temporary app's Info.plist.
	case "install", "installed":
		if localUpdateFixture != "loopback" {
			panic("automatic download requires isolated test feed")
		}
	default:
		panic("unexpected update test phase")
	}
	mygo.App.OnWindowCreated(func(w *mygo.Window) {
		if w.Page() == nil {
			w.SetOpacity(0)
		}
	})
	registerAppUpdates()
}

func updateSettingsWindow(t *testing.T) (*mygo.Window, func(string)) {
	t.Helper()
	if os.Getenv("WORK_AUDIT_UPDATES") != "1" {
		t.Skip("set WORK_AUDIT_UPDATES=1 to read public release metadata")
	}
	w, run := offlineWorkWindow(t, func(c mygo.CallInfo) bool {
		switch c.Method {
		case "AppService.AppUpdateStatus", "AppService.CheckForAppUpdates", "AppService.SetAppUpdateChecks", "AppService.SetAppUpdateDownloads":
			return true
		}
		return false
	})
	run(`(await wait(()=>$('[data-app-rail-item="account"]'))).click();
 (await wait(()=>$('[data-settings-nav="general"]'))).click();
 await wait(()=>document.body.innerText.includes('检查更新'));`)
	return w, run
}

func TestUpdatesNativeReleaseNotes(t *testing.T) {
	w, run := updateSettingsWindow(t)
	run(`await wait(()=>document.body.innerText.includes('当前安装无法自行更新'));
 if($('[aria-label="自动下载并安装"], [aria-label="自动检查 Work 更新"]'))throw Error('disabled channel allowed automatic updates')`)
	opened := make(chan string, 1)
	w.Page().SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions { opened <- req.URL; return nil })
	run(`const link=[...document.querySelectorAll('a')].find(a=>a.innerText.trim()==='更新日志');
 if(!link || link.target!=='_blank' || !link.relList.contains('noreferrer'))throw Error('release link');
 link.click()`)
	var url string
	select {
	case url = <-opened:
	case <-time.After(3 * time.Second):
		t.Fatal("link did not open")
	}
	if url != "https://github.com/ttt-white/work/releases" {
		t.Fatal("unexpected release target")
	}
	external := mygo.NewWindow(mygo.WindowOptions{Hidden: true, DisableFocus: true, Page: mygo.PageOptions{Untrusted: true, Session: mygo.NewEphemeralSession(), BackgroundThrottling: mygo.ThrottlingOff}})
	defer external.Destroy()
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	if err := external.Page().LoadURL(url); err != nil {
		t.Fatal(err)
	}
	for ctx.Err() == nil {
		got, err := external.Page().EvalContext(ctx, `location.href==='https://github.com/ttt-white/work/releases' && !!document.querySelector('a[href^="/ttt-white/work/releases/tag/"]')`)
		if err == nil && got == true {
			t.Log("production release link opened, public GitHub release entries rendered in isolated WebKit")
			return
		}
		time.Sleep(250 * time.Millisecond)
	}
	t.Fatal("release page did not render")
}

func TestUpdatesNativeLaunch(t *testing.T) {
	if os.Getenv("WORK_AUDIT_UPDATES") != "1" {
		t.Skip("requires public update feed")
	}
	if phase := os.Getenv("WORK_UPDATES_PHASE"); phase != "" {
		launchCheck(t, phase)
		return
	}
	_, file := updateTestBundle(t, "0.1.0")
	copyUpdateTestExecutable(t, file)
	for _, phase := range []string{"manual", "automatic"} {
		runUpdatesChild(t, file, phase)
	}
}

func updateTestBundle(t *testing.T, version string) (string, string) {
	t.Helper()
	root := t.TempDir()
	file := filepath.Join(root, "UpdateTest.app", "Contents", "MacOS", "UpdateTest")
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, "profile"), 0700); err != nil {
		t.Fatal(err)
	}
	const info = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>invalid.example.work-updates-test</string>
<key>CFBundleExecutable</key><string>UpdateTest</string>
<key>CFBundleVersion</key><string>%[1]s</string>
<key>CFBundleShortVersionString</key><string>%[1]s</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSBackgroundOnly</key><true/>
</dict></plist>`
	if err := os.WriteFile(filepath.Join(root, "UpdateTest.app", "Contents", "Info.plist"), []byte(fmt.Sprintf(info, version)), 0600); err != nil {
		t.Fatal(err)
	}
	return root, file
}

func copyUpdateTestExecutable(t *testing.T, file string) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	source, err := os.Open(self)
	if err != nil {
		t.Fatal(err)
	}
	defer source.Close()
	dest, err := os.OpenFile(file, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0700)
	if err != nil {
		t.Fatal(err)
	}
	_, err = io.Copy(dest, source)
	if closeErr := dest.Close(); closeErr != nil || err != nil {
		t.Fatal(err, closeErr)
	}
}

func runUpdatesChild(t *testing.T, file, phase string) {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), file, "-test.run=^"+t.Name()+"$", "-test.v", "-test.timeout=60s")
	cmd.Env = append(os.Environ(), "WORK_UPDATES_PHASE="+phase, "MYGO_ENV=production")
	out, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(out), "PASS: "+t.Name()) {
		t.Fatalf("%s %v: %s", phase, err, out)
	}
	t.Logf("%s: %s", phase, out)
}

func launchCheck(t *testing.T, phase string) {
	initial := nativeRoadmap.AppUpdateStatus()
	if initial.Version != "0.1.0" || !initial.Enabled || initial.AutomaticDownloads || !initial.AutomaticChecks {
		t.Fatalf("unexpected initial state %+v", initial)
	}
	_, run := updateSettingsWindow(t)
	manual := phase == "manual"
	if manual {
		run(`const checks=await wait(()=>$('[aria-label="自动检查 Work 更新"]:not(:disabled)'));
 checks.click();await wait(()=>checks.getAttribute('aria-checked')==='false');
 const button=await wait(()=>[...document.querySelectorAll('button:not(:disabled)')].find(b=>b.innerText.trim()==='检查更新'));
 button.click();`)
	} else if initial.LastCheck == 0 {
		t.Fatal("failed to reload first check at next launch")
	}
	var opened *mygo.Window
	deadline := time.Now().Add(42 * time.Second)
	for time.Now().Before(deadline) {
		for _, candidate := range mygo.Windows() {
			if candidate.Page() == nil && candidate.Title() == "软件更新" {
				opened = candidate
			}
		}
		status := nativeRoadmap.AppUpdateStatus()
		if status.LastCheck > initial.LastCheck && status.AvailableVersion != "" && opened != nil {
			if status.AutomaticChecks == manual || status.AutomaticDownloads {
				t.Fatal(status)
			}
			run(fmt.Sprintf(`await wait(()=>document.body.innerText.includes(%q))`, "新版本 "+status.AvailableVersion+" 可用"))
			width, _ := opened.ContentSize()
			if width < 600 {
				time.Sleep(80 * time.Millisecond)
				continue
			}
			opened.Close()
			if manual {
				run(`const checks=await wait(()=>$('[aria-label="自动检查 Work 更新"]:not(:disabled)'));
 checks.click();await wait(()=>checks.getAttribute('aria-checked')==='true');`)
			}
			t.Logf("native update window and settings agree: available=%s automatic=%v, last check advanced", status.AvailableVersion, !manual)
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("check did not complete: popup=%v status=%+v", opened != nil, nativeRoadmap.AppUpdateStatus())
}
