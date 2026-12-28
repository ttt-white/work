package plugins

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func pluginProxyHome(t *testing.T) string {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", home)
	for _, key := range []string{"HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"} {
		t.Setenv(key, "")
	}
	return filepath.Join(home, ".gitconfig")
}

func TestPluginProxyOnlyUsesMatchingGlobalSetting(t *testing.T) {
	config := pluginProxyHome(t)
	const repo = "https://github.com/team/tool.git"
	const proxy = "http://127.0.0.1:9000"
	set := func(text string) {
		t.Helper()
		if err := os.WriteFile(config, []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	set("[http \"https://github.com/\"]\n proxy = " + proxy + "\n")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_COUNT", "1")
	t.Setenv("GIT_CONFIG_KEY_0", "http.proxy")
	t.Setenv("GIT_CONFIG_VALUE_0", "https://ignored.invalid")
	if p := pluginProxy(t.Context(), repo); p == nil || p.String() != proxy {
		t.Fatal("Git proxy not resolved")
	}
	for _, target := range []string{"ssh://git@github.com/team/tool.git", "https://other.example/team/tool.git"} {
		if pluginProxy(t.Context(), target) != nil {
			t.Fatal("applied proxy to unrelated destination", target)
		}
	}
	for _, value := range []string{"http://name:pass@proxy.invalid", "file:///tmp/config", "https://proxy.invalid/token", "http://proxy.invalid?key=value"} {
		set("[http]\n proxy = " + value + "\n")
		if pluginProxy(t.Context(), repo) != nil {
			t.Fatal("unexpected proxy setting accepted")
		}
	}
	set("[http]\n proxy = " + proxy + "\n")
	t.Setenv("HTTPS_PROXY", "https://override.invalid")
	if pluginProxy(t.Context(), repo) != nil {
		t.Fatal("overrode the process proxy")
	}
}

func TestPluginCatalogGitAndPreviewsUseProxy(t *testing.T) {
	config := pluginProxyHome(t)
	seen := make(chan string, 8)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodConnect {
			select {
			case seen <- r.Host:
			default:
			}
		}
		w.WriteHeader(http.StatusBadGateway)
	}))
	defer proxy.Close()
	if err := os.WriteFile(config, []byte("[http]\n proxy = "+proxy.URL+"\n[url \"https://wrong.invalid/\"]\n insteadOf = https://github.com/\n"), 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	s := Source{Kind: "catalog", URL: "https://github.com/example/catalog.git", Ref: "main"}
	if p := pluginProxy(ctx, s.URL); p == nil || p.String() != proxy.URL {
		t.Fatal("missing test proxy")
	}
	if _, err := resolvePluginRef(ctx, s); err == nil {
		t.Fatal("unexpected response from test proxy")
	}
	s.Commit = strings.Repeat("a", 40)
	if _, err := githubFile(ctx, s, "work-catalog.json", 1024); err == nil {
		t.Fatal("unexpected file from test proxy")
	}
	hosts := map[string]bool{}
	for len(seen) > 0 {
		hosts[<-seen] = true
	}
	if !hosts["github.com:443"] || !hosts["raw.githubusercontent.com:443"] || len(hosts) != 2 {
		t.Fatal("expected both original destinations through the local proxy", hosts)
	}
}
