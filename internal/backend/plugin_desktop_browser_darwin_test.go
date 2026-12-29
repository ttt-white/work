package backend

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"ttjl/work/internal/desktoptest"
	"ttjl/work/internal/desktoptest/testdata/fixture"
	"ttjl/work/internal/plugins"
)

// This opt-in integration test uses the production workbench, frame shell,
// plugin loader and Accessibility driver. Only MyGo transport is simulated.
// The subprocess has no generic Go RPC. Only the freshly created fixture is
// offered in the picker, and the native test plan is an exact allowlist.
func TestDesktopBrowserFixture(t *testing.T) {
	dir := os.Getenv("WORK_DESKTOP_PLUGIN")
	if dir == "" || os.Getenv("WORK_DESKTOP_TEST_FIXTURE") != "1" || os.Getenv("WORK_DESKTOP_BROWSER_TEST") != "1" {
		t.Skip("requires desktop plugin, fixture and browser opt-in")
	}
	s := pluginTestService(t)
	installed := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir})
	normalizeCachedManifest(&installed.Manifest)
	if installed.Manifest.Key != "local.test-desktop" || installed.Manifest.Execution != "sandboxed-ui" || len(installed.Manifest.Problems) > 0 {
		t.Fatal("invalid fixture plugin")
	}
	ref := pluginTestRef(s, 3, installed.Manifest.Key)
	scope := s.scope(3)
	for _, capability := range []string{desktopTestCapability, "chat:read"} {
		if err := s.grantLocked(3, ref, capability, "", true); err != nil {
			t.Fatal(err)
		}
	}
	_, tree, err := installed.Verify(s.versions)
	if err != nil {
		t.Fatal(err)
	}
	item, err := installed.Manifest.FindAsset("leftSidebar", "desktop")
	if err != nil {
		t.Fatal(err)
	}
	html, err := tree.Asset(item)
	if err != nil {
		t.Fatal(err)
	}
	status, err := s.desktopTests.Call(t.Context(), desktoptest.Owner{Scope: "fixture", Frame: "fixtureStatus"}, "testing.desktop.status", []byte(`{"kind":"desktop"}`))
	if err != nil || status.(map[string]any)["authorized"] != true {
		t.Skip("requires existing Accessibility permission")
	}
	name, _ := fixture.Open(t, "../desktoptest/testdata/computer.swift")
	ctx, cancel := context.WithTimeout(t.Context(), 42*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", filepath.Join("tests", "browser", "support", "desktop-window.mjs"))
	cmd.Dir = "../.."
	cmd.Stderr = os.Stderr
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	encoder := json.NewEncoder(input)
	if err := encoder.Encode(map[string]any{"release": installed, "html": html, "name": name}); err != nil {
		t.Fatal(err)
	}
	var instance, eligible string
	var approvals int
	allowed := []desktoptest.Step{{Action: "fill", Name: "测试名称", Value: "样例", Line: 1}, {Action: "down", Name: "纵向滚动条", Line: 2}, {Action: "right", Name: "横向滚动条", Line: 3}, {Action: "press", Name: "提交测试", Line: 4}, {Action: "check", Name: "操作通过", Line: 5}}
	type request struct {
		Op, Instance, Method, Raw, Ticket, Choice string
		Approved                                  bool
	}
	rpc := func(p request) (any, error) {
		if p.Op == "methods" {
			s.mu.Lock()
			defer s.mu.Unlock()
			instance = p.Instance
			return s.methodsLocked(3, ref, "leftSidebar", "desktop", instance)
		}
		if instance == "" || p.Instance != instance {
			return nil, errPluginChanged
		}
		switch p.Op {
		case "hide", "detach":
			s.mu.Lock()
			defer s.mu.Unlock()
			if f, ok := s.frames[instance]; ok {
				s.invalidateDesktopLocked(instance, f)
				if p.Op == "detach" {
					delete(s.frames, instance)
				}
			}
			return true, nil
		case "resolve":
			if p.Approved && p.Choice != "" && (eligible == "" || p.Choice != eligible) {
				return nil, errPluginChanged
			}
			if p.Approved && p.Choice == "" {
				approvals++
				if approvals > 2 {
					return nil, errPluginChanged
				}
			}
			return s.resolveDesktopReview(3, instance, p.Ticket, p.Choice, p.Approved)
		case "call":
			if !desktopTestMethod("leftSidebar", p.Method) {
				return nil, errPluginChanged
			}
			if p.Method == "testing.runs.preview" {
				var v struct{ Steps []desktoptest.Step }
				if json.Unmarshal([]byte(p.Raw), &v) != nil || !slices.Equal(v.Steps, allowed) {
					return nil, errors.New("fixture only accepts the five sample steps")
				}
			}
			result, e := s.host(ctx, scope, ref.Key, ref.Hash, "leftSidebar", instance, p.Method, []byte(p.Raw), nil)
			if e != nil {
				return nil, e
			}
			if p.Method == "testing.desktop.select" {
				pick := result.(map[string]any)
				choices := slices.DeleteFunc(pick["choices"].([]map[string]any), func(c map[string]any) bool { return c["name"] != name })
				if len(choices) != 1 {
					return nil, errors.New("专用测试窗口不存在或不唯一")
				}
				eligible = choices[0]["id"].(string)
				pick["choices"] = choices
			}
			b, e := json.Marshal(result)
			return string(b), e
		}
		return nil, errPluginChanged
	}
	scanner := bufio.NewScanner(out)
	scanner.Buffer(nil, 256<<10)
	for scanner.Scan() {
		var p request
		if json.Unmarshal(scanner.Bytes(), &p) != nil {
			t.Fatal("invalid renderer test request")
		}
		result, e := rpc(p)
		response := map[string]any{"result": result}
		if e != nil {
			response["error"] = e.Error()
		}
		if e := encoder.Encode(response); e != nil {
			t.Fatal(e)
		}
	}
	if err := scanner.Err(); err != nil {
		t.Fatal(err)
	}
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
	if approvals != 2 {
		t.Fatalf("unexpected number of approvals: %d", approvals)
	}
}
