//go:build roadmap_native && !plugin_native && mygo_updates && arm64

package backend

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo/plugins/updater"
)

// Only a child linked against the ephemeral loopback feed may enable downloads.
var localUpdateFixture string

func TestUpdatesNativeInstall(t *testing.T) {
	if os.Getenv("WORK_AUDIT_UPDATES") != "1" {
		t.Skip("requires local update test bundles")
	}
	if phase := os.Getenv("WORK_UPDATES_PHASE"); phase != "" {
		runUpdateInstallPhase(t, phase)
		return
	}
	pub, key, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	routes := http.NewServeMux()
	server := httptest.NewServer(routes)
	defer server.Close()
	build := func(version string) (string, string) {
		root, file := updateTestBundle(t, version)
		const flag = " -X github.com/egoist/mygo.package"
		flags := "-s -w -X ttjl/work/internal/backend.localUpdateFixture=loopback" +
			flag + "Version=" + version + flag + "Identifier=invalid.example.work-updates-test" +
			flag + "UpdateFeed=" + server.URL + "/manifest.json" + flag + "UpdateTarget=darwin-arm64" +
			flag + "UpdateKey=" + base64.StdEncoding.EncodeToString(pub)
		cmd := exec.CommandContext(t.Context(), "go", "test", "-c", "-o", file, "-tags", "roadmap_native,mygo_updates", "-ldflags", flags, ".")
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("test build: %v %s", err, output)
		}
		return root, file
	}
	root, app := build("0.1.0")
	newer, newApp := build("0.2.0")
	pack := exec.CommandContext(t.Context(), "/usr/bin/tar", "-czf", "-", "-C", newer, "UpdateTest.app")
	pack.Env = append(os.Environ(), "COPYFILE_DISABLE=1")
	archive, err := pack.Output()
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(archive)
	// MyGo update file signature format v2: bind app, target and version to archive.
	statement := fmt.Sprintf("mygo-update-file-2\napp invalid.example.work-updates-test\nkind archive\ntarget darwin-arm64\nversion 0.2.0\nfrom \nsha256 %x\n", digest)
	sign := func(data []byte) string { return base64.StdEncoding.EncodeToString(ed25519.Sign(key, data)) }
	manifest := map[string]any{"version": "0.2.0", "url": server.URL + "/archive", "size": len(archive), "signature": sign(digest[:]), "signature2": sign([]byte(statement))}
	var checked, downloaded atomic.Bool
	routes.HandleFunc("GET /manifest.json", func(w http.ResponseWriter, r *http.Request) {
		checked.Store(true)
		_ = json.NewEncoder(w).Encode(manifest)
	})
	routes.HandleFunc("GET /archive", func(w http.ResponseWriter, r *http.Request) { downloaded.Store(true); _, _ = w.Write(archive) })
	runUpdatesChild(t, app, "install")
	if !checked.Load() || !downloaded.Load() {
		t.Fatal("expected real manifest and archive requests")
	}
	// MyGo stages while the old process runs, swaps after exit, then marks the update.
	mark := filepath.Join(root, ".UpdateTest.app.previous", "update")
	deadline := time.Now().Add(6 * time.Second)
	for {
		got, err := os.ReadFile(mark)
		if err == nil && string(got) == "0.2.0\n" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("no swap marker: %q %v", got, err)
		}
		time.Sleep(40 * time.Millisecond)
	}
	hash := func(path string) [32]byte {
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return sha256.Sum256(data)
	}
	if hash(app) != hash(newApp) {
		t.Fatal("unexpected executable after update")
	}
	t.Logf("temporary bundle replaced after exit with verified archive (%d bytes)", len(archive))
	runUpdatesChild(t, app, "installed")
}

func runUpdateInstallPhase(t *testing.T, phase string) {
	if localUpdateFixture != "loopback" || (phase != "install" && phase != "installed") {
		t.Fatal("expected isolated feed")
	}
	initial := nativeRoadmap.AppUpdateStatus()
	if !initial.Enabled || !initial.AutomaticChecks {
		t.Fatal(initial)
	}
	_, run := updateSettingsWindow(t)
	if phase == "installed" {
		if initial.Version != "0.2.0" || !initial.AutomaticDownloads || initial.LastCheck <= 0 {
			t.Fatal(initial)
		}
		run(`await wait(()=>document.body.innerText.includes('当前版本 0.2.0') && $('[aria-label="自动下载并安装"][aria-checked="true"]'));
        const checks=await wait(()=>$('[aria-label="自动检查 Work 更新"]:not(:disabled)'));
        checks.click();await wait(()=>checks.getAttribute('aria-checked')==='false' && $('[aria-label="自动下载并安装"]:disabled'));`)
		t.Log("new 0.2.0 window loaded persisted automatic downloads; disabling checks disables downloads")
		return
	}
	if initial.Version != "0.1.0" || initial.AutomaticDownloads || initial.LastCheck != 0 {
		t.Fatal(initial)
	}
	staged := make(chan struct{}, 1)
	defer updater.OnInstalled(func() { staged <- struct{}{} })()
	run(`await wait(()=>document.body.innerText.includes('当前版本 0.1.0'));
    const downloads=await wait(()=>$('[aria-label="自动下载并安装"]:not(:disabled)'));
    downloads.click();await wait(()=>downloads.getAttribute('aria-checked')==='true');`)
	select {
	case <-staged:
	case <-time.After(30 * time.Second):
		t.Fatalf("automatic install timed out: %+v", nativeRoadmap.AppUpdateStatus())
	}
	state := nativeRoadmap.AppUpdateStatus()
	if state.Version != "0.1.0" || state.AvailableVersion != "0.2.0" || !state.AutomaticDownloads || state.LastCheck <= 0 {
		t.Fatal(state)
	}
	t.Log("native window enabled automatic download; MyGo verified and staged signed 0.2.0 in background on 0.1.0")
}
