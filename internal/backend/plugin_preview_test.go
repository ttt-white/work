package backend

import (
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
)

func pluginPreviewFixture(t *testing.T) (*PluginService, context.Context, PluginRef, PluginRef) {
	t.Helper()
	s := pluginTestService(t)
	install := func(manifest string) PluginRef {
		t.Helper()
		dir := t.TempDir()
		for name, body := range map[string]string{"work-plugin.json": manifest, "page.html": "<main>Preview</main>"} {
			if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0600); err != nil {
				t.Fatal(err)
			}
		}
		r := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir})
		return pluginTestRef(s, 7, r.Manifest.Key)
	}
	consumer := install(`{"manifestVersion":0,"pluginApi":0,"engines":{"work":">=0.1.0"},
		"execution":"sandboxed-ui","id":"library","name":"Library","version":"1.0.0","capabilities":["workspace:read"],
		"contributes":{"panels":[{"id":"docs","title":"Documents","entry":"page.html"}]},
		"leftSidebar":[{"panel":"docs","title":"Documents"}]}`)
	provider := install(`{"manifestVersion":0,"pluginApi":0,"engines":{"work":">=0.1.0"},
		"execution":"sandboxed-ui","id":"reader","name":"Reader","version":"1.0.0",
		"contributes":{"previewProviders":[{"id":"art","extensions":[".psd"],"entry":"page.html"}]}}`)
	s.windows[7] = &mygo.Window{}
	ctx := context.WithValue(t.Context(), executionCallerKey{}, executionCaller{window: 7, native: s.windows[7]})
	return s, ctx, consumer, provider
}

func TestPluginPreviewConsumer(t *testing.T) {
	s, ctx, consumer, provider := pluginPreviewFixture(t)
	const path, instance = "文档.txt", "docs-page-instance"
	location := filepath.Join(consumer.Project, path)
	if err := os.WriteFile(location, []byte("可预览"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.methodsLocked(7, consumer, "leftSidebar", "docs", instance); err != nil {
		t.Fatal(err)
	}
	doc, err := s.previewFile(ctx, consumer, "leftSidebar", instance, path, "")
	if err != nil || doc.Content != "可预览" || doc.Version == "" || doc.Kind != "text" {
		t.Fatal(doc, err)
	}
	if cached, err := s.previewFile(ctx, consumer, "leftSidebar", instance, path, doc.Version); err != nil || cached.Content != "" {
		t.Fatal("revalidation must not fetch content", cached, err)
	}
	for _, tc := range []struct {
		ref                  PluginRef
		surface, nonce, file string
	}{
		{consumer, "panels", instance, path}, {consumer, "leftSidebar", "different-instance", path},
		{provider, "leftSidebar", instance, path}, {consumer, "leftSidebar", instance, "../文档.txt"},
		{consumer, "leftSidebar", instance, location}, {consumer, "leftSidebar", instance, ".git/config"},
	} {
		if got, err := s.previewFile(ctx, tc.ref, tc.surface, tc.nonce, tc.file, ""); err == nil || got.Content != "" {
			t.Fatalf("unexpected read %+v: %v", tc, got)
		}
	}
	if err := os.Symlink(location, filepath.Join(consumer.Project, "link.txt")); err == nil {
		if _, err := s.previewFile(ctx, consumer, "leftSidebar", instance, "link.txt", ""); err == nil {
			t.Fatal("previewed symlink")
		}
	}
	if err := os.WriteFile(location, []byte("updated"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.previewFile(ctx, consumer, "leftSidebar", instance, path, doc.Version); !errors.Is(err, ErrWorkspaceFileStale) {
		t.Fatal("version changed", err)
	}
	if err := s.grantLocked(7, consumer, "workspace:read", false); err != nil {
		t.Fatal(err)
	}
	if got, err := s.previewFile(ctx, consumer, "leftSidebar", instance, path, ""); err == nil || got.Content != "" {
		t.Fatal("revoked grant", got, err)
	}
}

func TestPluginPreviewChunk(t *testing.T) {
	s, ctx, _, provider := pluginPreviewFixture(t)
	const path = "大图.PSD"
	location := filepath.Join(provider.Project, path)
	f, err := os.Create(location)
	if err != nil {
		t.Fatal(err)
	}
	const start = 12 << 20
	if _, err := f.WriteAt([]byte("tail"), start); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	doc, err := s.app.ReadEditorDocument(ctx, provider.Project, path, "")
	if err != nil || doc.Size != start+4 || doc.Kind != "binary" {
		t.Fatal(doc.Kind, doc.Size, err)
	}
	read := func(offset, length int64) (string, error) {
		return s.readPreviewChunk(ctx, provider, "art", path, doc.Version, offset, length)
	}
	for _, tc := range []struct {
		offset, length int64
		want           string
	}{
		{start, 1 << 20, "tail"}, {start + 1, 2, "ai"}, {doc.Size, 5, ""},
	} {
		got, err := read(tc.offset, tc.length)
		if err != nil || got != base64.StdEncoding.EncodeToString([]byte(tc.want)) {
			t.Fatal(tc, got, err)
		}
	}
	for _, bounds := range [][2]int64{{-1, 1}, {0, 0}, {0, -1}, {0, 1<<20 + 1}, {1<<63 - 1, 2}} {
		if got, err := read(bounds[0], bounds[1]); !errors.Is(err, errPreviewRange) || got != "" {
			t.Fatal("out of bounds", bounds, err)
		}
	}
	if _, err := s.readPreviewChunk(ctx, provider, "unknown", path, doc.Version, 0, 1); err == nil {
		t.Fatal("unregistered provider")
	}
	if _, err := s.readPreviewChunk(ctx, provider, "art", "other.xlsx", doc.Version, 0, 1); !errors.Is(err, errPluginChanged) {
		t.Fatal("provider accepted unrelated format", err)
	}
	if err := s.setFeatureEnabledLocked(provider.Key, provider.Hash, "previewProviders", "art", false); err != nil {
		t.Fatal(err)
	}
	if _, err := read(0, 1); err == nil {
		t.Fatal("disabled provider")
	}
	if err := s.setFeatureEnabledLocked(provider.Key, provider.Hash, "previewProviders", "art", true); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(location, []byte("changed"), 0600); err != nil {
		t.Fatal(err)
	}
	if got, err := read(0, 1); !errors.Is(err, ErrWorkspaceFileStale) || got != "" {
		t.Fatal("changed file", got, err)
	}
	s.app.Projects.bumpSelection(7)
	if _, err := read(0, 1); !errors.Is(err, errPluginChanged) {
		t.Fatal("expired project", err)
	}
	stopped, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := s.readPreviewChunk(stopped, provider, "art", path, doc.Version, 0, 1); !errors.Is(err, context.Canceled) {
		t.Fatal("cancelled read", err)
	}
}
