//go:build roadmap_native && !plugin_native && !windows

package backend

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"ttjl/work/internal/remote"
)

// Limit the device to this test's one project and tool-free loopback Pi profile.
// Keep an independent record of the task IDs used to submit and read answers.
type inferenceHost struct {
	*mobileFixture
	mu                    sync.Mutex
	startsByID, readsByID map[string]int
}

func (f *inferenceHost) Handle(ctx context.Context, peer, method string, body json.RawMessage) (any, error) {
	switch method {
	case "catalog", "selectWorkspace", "workspaceDetails", "workspace", "watchTaskStates", "tasks", "readTaskChanges", "desktopChats":
	case "startTurn", "readTurn":
		var args []json.RawMessage
		var key string
		if json.Unmarshal(body, &args) != nil || len(args) != 2 || json.Unmarshal(args[0], &key) != nil || key == "" {
			return nil, errors.New("unexpected task arguments")
		}
		if method == "startTurn" {
			var req remoteChatRequest
			if json.Unmarshal(args[1], &req) != nil || req.Agent != "pi" || req.Model != "worktest/qwen" || req.Path != f.project || req.Resume != nil || req.Session != nil {
				return nil, errors.New("unexpected mobile model or workspace")
			}
			f.mu.Lock()
			f.startsByID[key]++
			f.mu.Unlock()
		} else {
			f.mu.Lock()
			f.readsByID[key]++
			f.mu.Unlock()
		}
	default:
		return nil, errRemoteUnsupported
	}
	return f.mobileFixture.Handle(ctx, peer, method, body)
}

func TestMobileNativeInference(t *testing.T) {
	root := os.Getenv("WORK_MOBILE_TEST_SITE")
	if root == "" || os.Getenv("WORK_AUDIT_DIST") == "" {
		t.Skip("requires the production mobile and desktop builds")
	}
	if _, err := os.Stat(filepath.Join(root, "index.html")); err != nil {
		t.Fatal(err)
	}
	models := localInference(t)
	ctx, cancel := context.WithTimeout(t.Context(), 80*time.Second)
	defer cancel()
	base, err := CanonicalPath(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	project := filepath.Join(base, "MobileProject")
	if err = os.Mkdir(project, 0700); err != nil {
		t.Fatal(err)
	}
	app := &AppService{Projects: &ProjectStore{Current: project, Paths: []string{project}, File: filepath.Join(base, "projects.json")}, Models: &ModelCatalog{Models: models}, Commands: NewCommandCatalog(), Terminals: NewTerminalManager()}
	t.Cleanup(func() { StopAutomations(app) })
	probe := &inferenceHost{mobileFixture: &mobileFixture{remoteRouter: newRemoteRouter(app), project: project}, startsByID: map[string]int{}, readsByID: map[string]int{}}
	host, route := nativeRelayHost(t, ctx, probe)
	mux := http.NewServeMux()
	site := httptest.NewUnstartedServer(mux)
	t.Cleanup(site.Close)
	origin := "https://" + site.Listener.Addr().String()
	gateway, err := remote.NewMobileGateway(origin, route, 12, 2<<20)
	if err != nil {
		t.Fatal(err)
	}
	mux.Handle(remote.MobilePath, gateway)
	mux.Handle("/mobile/", http.StripPrefix("/mobile", http.FileServer(http.Dir(root))))
	site.StartTLS()
	invite, err := host.Invite()
	if err != nil {
		t.Fatal(err)
	}
	// A non-persistent WKWebView still asks the macOS login Keychain for
	// "backend.test WebCrypto Master Key" when the H5 worker stores a CryptoKey.
	// Keep the real desktop approval in MyGo, and run the unmodified phone site
	// in Chromium's disposable context. Send the one-use invite over stdin only.
	desktop := nativeMobileDesktop(t, host)
	cmd := exec.CommandContext(ctx, "node", "../../tests/browser/mobile/native-inference.mjs")
	cmd.Stderr = os.Stderr
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() {
		_ = input.Close()
		if cmd.ProcessState == nil {
			_ = cmd.Wait()
		}
	}()
	send := json.NewEncoder(input)
	fingerprint := sha256.Sum256(site.Certificate().RawSubjectPublicKeyInfo)
	if err = send.Encode(map[string]string{"url": origin + "/mobile/", "invite": strings.TrimPrefix(invite, "work://pair/v1#"), "pin": base64.StdEncoding.EncodeToString(fingerprint[:])}); err != nil {
		t.Fatal(err)
	}
	events := bufio.NewScanner(output)
	next := func() string {
		t.Helper()
		if !events.Scan() {
			t.Fatalf("phone stopped before completing inference: %v", events.Err())
		}
		return events.Text()
	}
	if next() != "pair" {
		t.Fatal("expected a pairing request")
	}
	pending := host.Status().Pending
	for end := time.Now().Add(8 * time.Second); pending == nil && time.Now().Before(end); {
		time.Sleep(40 * time.Millisecond)
		pending = host.Status().Pending
	}
	if pending == nil {
		t.Fatal("no pending phone")
	}
	if err = desktop.Decide(pending.Device.ID, true); err != nil {
		t.Fatal(err)
	}
	var stream struct{ Samples, FirstMS, TotalMS int }
	if err = json.Unmarshal([]byte(next()), &stream); err != nil || stream.Samples < 2 || stream.TotalMS < stream.FirstMS {
		t.Fatal("invalid streamed reply", stream, err)
	}
	if status := host.Status(); status.Pending != nil || len(status.Authorized) != 1 || status.Authorized[0].Device.ID != pending.Device.ID {
		t.Fatal("phone identity changed after reload")
	}
	t.Logf("native desktop approved once; isolated Chromium reconnected after reload; first answer: %+v", stream)
	probe.hideTasks.Store(true)
	probe.dropReceipt.Store(true)
	if err = send.Encode("drop"); err != nil {
		t.Fatal(err)
	}
	if next() != "recover" || probe.dropReceipt.Load() {
		t.Fatal("expected lost second receipt")
	}
	probe.hideTasks.Store(false)
	if err = send.Encode("recover"); err != nil {
		t.Fatal(err)
	}
	_ = input.Close()
	if events.Scan() || events.Err() != nil {
		t.Fatal("unexpected mobile browser output", events.Err())
	}
	if err = cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if err = desktop.Revoke(pending.Device.ID); err != nil {
		t.Fatal(err)
	}
	probe.mu.Lock()
	defer probe.mu.Unlock()
	if len(probe.startsByID) != 2 || probe.starts.Load() != 2 || len(probe.readsByID) != 2 || probe.dropReceipt.Load() {
		t.Fatal("expected two starts and two distinct recovered readings")
	}
	for key, count := range probe.startsByID {
		if count != 1 || probe.readsByID[key] == 0 {
			t.Fatal("resubmission or mismatched task receipt")
		}
	}
	t.Log("two real Pi answers; exactly one submission each, including recovery by original ID after a lost receipt")
}
