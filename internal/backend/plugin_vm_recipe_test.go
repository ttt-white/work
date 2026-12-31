package backend

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"ttjl/work/internal/plugins"
	"ttjl/work/internal/plugins/protocol"
)

const sampleLanguage = `{"schemaVersion":1,"locale":"en-US","messages":{"workspaces":"Workspaces","pluginFeatures":"Plugin features"}}`
const sampleVMRecipe = `{"schemaVersion":1,"provider":"multipass","image":"24.04","cpus":2,"memoryGiB":3,"diskGiB":10}`

func desktopResourceSource(t *testing.T) plugins.Source {
	t.Helper()
	manifest := fmt.Sprintf(`{"manifestVersion":%d,"pluginApi":%d,"id":"desktop-resources","name":"工作台资源","version":"1.0.0",
      "execution":"declarative","engines":{"work":">=%s"},"contributes":{
       "languagePacks":[{"id":"en","title":"English","path":"en.json"}],
       "vmRecipes":[{"id":"build","title":"Ubuntu","path":"build.json"}]}}`, protocol.Number(), protocol.Number(), protocol.Engine())
	dir := t.TempDir()
	for name, data := range map[string]string{"work-plugin.json": manifest, "en.json": sampleLanguage, "build.json": sampleVMRecipe} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return plugins.Source{Kind: "folder", Path: dir}
}

func TestPluginDesktopResourceValidation(t *testing.T) {
	for _, tc := range []struct{ name, file, content string }{
		{"permission label", "en.json", strings.Replace(sampleLanguage, "workspaces", "permission.accept", 1)},
		{"control marker", "en.json", strings.Replace(sampleLanguage, "Workspaces", `A\u202eb`, 1)},
		{"no translation", "en.json", `{"schemaVersion":1,"locale":"en-US","messages":{}}`},
		{"excessive CPU", "build.json", strings.Replace(sampleVMRecipe, `"cpus":2`, `"cpus":99`, 1)},
		{"arbitrary image", "build.json", strings.Replace(sampleVMRecipe, "24.04", "https://invalid.invalid", 1)},
		{"extra command", "build.json", strings.Replace(sampleVMRecipe, "{", `{"command":"whoami",`, 1)},
		{"guest mount", "build.json", strings.Replace(sampleVMRecipe, "{", `{"mount":"/",`, 1)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			src := desktopResourceSource(t)
			if err := os.WriteFile(filepath.Join(src.Path, tc.file), []byte(tc.content), 0600); err != nil {
				t.Fatal(err)
			}
			if _, _, err := plugins.Inspect(t.Context(), src, nil); err == nil {
				t.Fatal("invalid resource accepted")
			}
		})
	}
}

func TestPluginLanguagePackLifecycle(t *testing.T) {
	s := pluginTestService(t)
	m := pluginInstallSource(t, s, desktopResourceSource(t)).Manifest
	get := func() (string, error) { return s.asset(m.Key, m.Hash, "languagePacks", "en") }
	if len(m.Problems) != 0 {
		t.Fatal(m.Problems)
	}
	if value, err := get(); err != nil || !strings.Contains(value, "Workspaces") {
		t.Fatal(value, err)
	}
	if err := s.setFeatureEnabledLocked(m.Key, m.Hash, "languagePacks", "en", false); err != nil {
		t.Fatal(err)
	}
	if _, err := get(); !errors.Is(err, errPluginFeatureDisabled) {
		t.Fatal("disabled language pack accessible", err)
	}
	if err := s.setFeatureEnabledLocked(m.Key, m.Hash, "languagePacks", "en", true); err != nil {
		t.Fatal(err)
	}
	if err := s.manageLocked(m.Key, m.Hash, "uninstall"); err != nil {
		t.Fatal(err)
	}
	if _, err := get(); !errors.Is(err, errPluginChanged) {
		t.Fatal("removed language pack accessible", err)
	}
}

func TestPluginVMRecipePartialStatus(t *testing.T) {
	s := pluginTestService(t)
	m := pluginInstallSource(t, s, desktopResourceSource(t)).Manifest
	var name string
	var list string
	var writes []string
	run := func(_ context.Context, args ...string) ([]byte, error) {
		if args[0] == "list" {
			return []byte(list), nil
		}
		writes = append(writes, args[0])
		if args[0] == "launch" {
			name = args[3]
			list = fmt.Sprintf(`{"list":[{"name":%q,"state":"Running"}]}`, name)
		}
		return nil, nil
	}
	list = `{"list":[]}`
	call := func(op string) PluginVMStatus {
		t.Helper()
		v, err := s.manageVMRecipe(t.Context(), m.Key, m.Hash, "build", op, run)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	if v := call("launch"); v.State != "running" || v.Name != name {
		t.Fatal(v)
	}
	for _, tc := range []struct{ action, raw string }{
		{"launch", `{"list":[{"state":"Stopped"}]}`},
		{"launch", `{"list":[null]}`},
		{"stop", fmt.Sprintf(`{"list":[{"name":%[1]q,"state":"Running"},{"name":%[1]q,"state":"Stopped"}]}`, name)},
	} {
		list = tc.raw
		if v := call(tc.action); v.State != "unknown" || !strings.Contains(v.Problem, "无法读取 Multipass") {
			t.Errorf("invalid status authorized %s: %+v", tc.action, v)
		}
	}
	list = fmt.Sprintf(`{"list":[{"name":%q,"state":"Suspended"}]}`, name)
	if v := call("status"); v.State != "suspended" || v.Problem != "" || v.Name != name || !slices.Equal(writes, []string{"launch"}) {
		t.Fatal(v, writes)
	}
}

func TestPluginVMRecipeLifecycle(t *testing.T) {
	s := pluginTestService(t)
	m := pluginInstallSource(t, s, desktopResourceSource(t)).Manifest
	ctx := t.Context()
	if _, err := s.ManageVMRecipe(ctx, m.Key, m.Hash, "build", "launch"); !errors.Is(err, errPluginDesktop) {
		t.Fatal("non-desktop caller", err)
	}
	t.Setenv("PATH", t.TempDir())
	v, err := s.manageVMRecipe(ctx, m.Key, m.Hash, "build", "status", multipass)
	if err != nil || v.State != "unknown" || !strings.Contains(v.Problem, "未找到 Multipass") || v.Recipe.CPUs != 2 || v.Name != "" {
		t.Fatal(v, err)
	}
	var name, state string
	var writes int
	run := func(_ context.Context, args ...string) ([]byte, error) {
		switch args[0] {
		case "list":
			if name == "" {
				return []byte(`{"list":[{"name":"user-managed","state":"Running"}]}`), nil
			}
			return fmt.Appendf(nil, `{"list":[{"name":%q,"state":%q}]}`, name, state), nil
		case "launch":
			name = args[3]
			if !vmNamePattern.MatchString(name) || !slices.Equal(args, []string{"launch", "24.04", "--name", name, "--cpus", "2", "--memory", "3G", "--disk", "10G"}) {
				t.Fatal(args)
			}
			state = "Running"
		case "start", "stop":
			if name == "" || len(args) != 2 || args[1] != name {
				t.Fatal("managed wrong instance", args)
			}
			if args[0] == "start" {
				state = "Running"
			} else {
				state = "Stopped"
			}
		default:
			t.Fatal(args)
		}
		writes++
		return nil, nil
	}
	call := func(action, want string) {
		t.Helper()
		v, err := s.manageVMRecipe(ctx, m.Key, m.Hash, "build", action, run)
		if err != nil || v.Problem != "" || v.Name != name || v.State != want {
			t.Fatal(action, v, err)
		}
	}
	call("status", "missing")
	call("launch", "running")
	s.loaded = false
	call("status", "running")
	for _, op := range []string{"launch", "delete", "start"} {
		if _, err := s.manageVMRecipe(ctx, m.Key, m.Hash, "build", op, run); err == nil {
			t.Fatal("accepted", op)
		}
	}
	call("stop", "stopped")
	call("start", "running")
	if _, err := s.manageVMRecipe(ctx, m.Key, "stale", "build", "stop", run); !errors.Is(err, errPluginChanged) {
		t.Fatal(err)
	}
	revoke := func(ctx context.Context, args ...string) ([]byte, error) {
		if err := s.setFeatureEnabledLocked(m.Key, m.Hash, "vmRecipes", "build", false); err != nil {
			t.Fatal(err)
		}
		return run(ctx, args...)
	}
	if _, err := s.manageVMRecipe(ctx, m.Key, m.Hash, "build", "stop", revoke); !errors.Is(err, errPluginFeatureDisabled) {
		t.Fatal(err)
	}
	if err := s.manageLocked(m.Key, m.Hash, "uninstall"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.manageVMRecipe(ctx, m.Key, m.Hash, "build", "stop", run); !errors.Is(err, errPluginChanged) {
		t.Fatal(err)
	}
	if writes != 3 {
		t.Fatal("unexpected side effects", writes)
	}
}
