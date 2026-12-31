package backend

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/plugins"
)

func TestTrialSandboxGrant(t *testing.T) {
	dir := t.TempDir()
	for file, body := range map[string]string{"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"id":"test-trial","publisher":"local","name":"网页试跑","version":"0.1.1","execution":"sandboxed-ui","engines":{"work":">=0.1.0"},"capabilities":["testing:trial","workspace:read","chat:read"],"contributes":{"panels":[{"id":"trial","title":"侧栏","entry":"panel.html","frame":"iframe"}]},"leftSidebar":[{"panel":"trial","title":"整页","entry":"page.html"}]}`, "page.html": "<body>page</body>", "panel.html": "<body>panel</body>"} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	s := pluginTestService(t)
	release := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir})
	ref := pluginTestRef(s, 3, release.Manifest.Key)
	if !s.db.Installed[ref.Key].authorized(trialCapability) {
		t.Fatal("trial permission was not enabled by default")
	}
	for _, capability := range []string{trialCapability, "chat:read"} {
		if err := s.grantLocked(3, ref, capability, false); err != nil {
			t.Fatal(err)
		}
	}
	scope := s.scope(3)
	const page = "trial-page-instance"
	const panel = "trial-panel-instance"
	methods, err := s.methodsLocked(3, ref, "leftSidebar", "trial", page)
	if err != nil || !slices.Contains(methods, "testing.runs.preview") {
		t.Fatal(methods, err)
	}
	sidebar, err := s.methodsLocked(3, ref, "panels", "trial", panel)
	if err != nil {
		t.Fatal(err)
	}
	for _, method := range []string{"testing.runs.start", "testing.models.select", "testing.assets.list", "testing.runs.preview"} {
		if slices.Contains(sidebar, method) {
			t.Fatal(method)
		}
	}
	call := func(method string) (any, error) {
		return s.host(t.Context(), scope, ref.Key, ref.Hash, "leftSidebar", page, method, []byte("{}"), nil)
	}
	for _, method := range []string{"testing.runs.preview", "testing.runtime.status", "testing.assets.list", "testing.desktop.status", "testing.schedule.set", "work.reviewWebTest"} {
		if _, e := call(method); e == nil {
			t.Fatal(method)
		}
	}
	if s.webTests.cmd != nil {
		t.Fatal("unapproved runtime")
	}
	status := func() bool {
		result, e := call("testing.trial.status")
		if e != nil {
			t.Fatal(e)
		}
		return result.(map[string]bool)["granted"]
	}
	if status() {
		t.Fatal("unexpected grant")
	}
	grant := func(allowed bool) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if e := s.grantLocked(3, ref, trialCapability, allowed); e != nil {
			t.Fatal(e)
		}
	}
	grant(true)
	if !status() {
		t.Fatal("grant did not reach live frame")
	}
	if _, e := call("testing.drafts.importSelection"); e == nil {
		t.Fatal("missing chat grant")
	}
	owner, e := s.webOwnerLocked(page, s.frames[page], s.db.Installed[ref.Key])
	if e != nil {
		t.Fatal(e)
	}
	s.webReviews["test"] = webTicket{owner: owner, expires: time.Now().Add(time.Minute)}
	grant(false)
	if status() || len(s.webReviews) != 0 || s.webValidLocked(owner) {
		t.Fatal("revoked review remained usable")
	}
	if _, e := call("testing.runs.start"); e == nil {
		t.Fatal("start after revoke")
	}
	grant(true)
	if s.webValidLocked(owner) {
		t.Fatal("old review survived regrant")
	}
}

type webMap = map[string]any

func webRaw(t *testing.T, v any) json.RawMessage {
	t.Helper()
	b, e := json.Marshal(v)
	if e != nil {
		t.Fatal(e)
	}
	return b
}
func TestWebTestingRejectsMismatchedComponents(t *testing.T) {
	dir := t.TempDir()
	meta := webRaw(t, webMap{"schema": 1, "protocol": "work.testing/0", "target": webTarget(), "web": true})
	pin := webDigest(meta)
	root := filepath.Join(dir, webTarget(), pin)
	if e := os.MkdirAll(root, 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(filepath.Join(root, "integrity.json"), meta, 0600); e != nil {
		t.Fatal(e)
	}
	if _, e := verifyWebPackage(t.Context(), dir, pin); e == nil {
		t.Fatal("incompatible package accepted")
	}
	if _, e := verifyWebPackage(t.Context(), dir, strings.Repeat("b", 64)); e == nil {
		t.Fatal("missing package accepted")
	}
}
func TestWebTestingPipeIsolation(t *testing.T) {
	cmd, in := io.Pipe()
	out, res := io.Pipe()
	defer cmd.Close()
	defer in.Close()
	defer out.Close()
	defer res.Close()
	pipe := connectWebPipe(in, out)
	decoder := json.NewDecoder(cmd)
	enc := json.NewEncoder(res)
	type output struct {
		raw json.RawMessage
		err error
	}
	call := func(ctx context.Context, id uint64) chan output {
		done := make(chan output, 1)
		go func() { data, err := pipe.roundTrip(ctx, webEnvelope{Seq: id}, nil); done <- output{data, err} }()
		var p webEnvelope
		if err := decoder.Decode(&p); err != nil || p.Seq != id {
			t.Fatal(id, err)
		}
		return done
	}
	answer := func(id uint64) {
		if err := enc.Encode(webResult{Seq: id, Data: webRaw(t, id)}); err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	early := call(ctx, 1)
	second := call(t.Context(), 2)
	third := call(t.Context(), 3)
	cancel()
	if (<-early).err == nil {
		t.Fatal("未取消本次等待")
	}
	answer(3)
	answer(1)
	answer(2)
	if result := <-third; result.err != nil || string(result.raw) != "3" {
		t.Fatal(result)
	}
	if result := <-second; result.err != nil || string(result.raw) != "2" {
		t.Fatal(result)
	}
	fourth := call(t.Context(), 4)
	answer(4)
	if result := <-fourth; result.err != nil || string(result.raw) != "4" {
		t.Fatal(result)
	}
	pending := call(t.Context(), 5)
	_ = res.Close()
	if result := <-pending; result.err != errWebRestart {
		t.Fatal(result)
	}
	t.Log("单个请求取消不影响其他项目，乱序回复正确关联，断开后结束等待")
}
