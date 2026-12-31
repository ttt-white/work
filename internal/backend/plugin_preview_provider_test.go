package backend

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"ttjl/work/internal/plugins"
)

func TestPreviewProviderFeatureAndAsset(t *testing.T) {
	s := pluginTestService(t)
	dir := t.TempDir()
	for name, content := range map[string]string{
		"work-plugin.json": `{"manifestVersion":0,"pluginApi":0,"id":"previews","name":"预览扩展","version":"1.0.0","execution":"sandboxed-ui","engines":{"work":">=0.1.0"},
			"contributes":{"previewProviders":[{"id":"office","entry":"view.html","extensions":[".docx"],"defaultEnabled":false},{"id":"image","entry":"image.html","extensions":[".psd"]}]}}`,
		"view.html":  `<script src="./view.js"></script>`,
		"view.js":    `document.title='Office'`,
		"image.html": "<main>PSD</main>",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	const kind = "previewProviders"
	if _, err := s.asset(m.Key, m.Hash, kind, "office"); !errors.Is(err, errPluginFeatureDisabled) {
		t.Fatal("disabled asset", err)
	}
	if err := s.setFeatureEnabledLocked(m.Key, m.Hash, kind, "office", true); err != nil {
		t.Fatal(err)
	}
	if html, err := s.asset(m.Key, m.Hash, kind, "office"); err != nil || !strings.Contains(html, "<script>document.title='Office'</script>") {
		t.Fatal(html, err)
	}
	if _, err := s.methodsLocked(1, pluginTestRef(s, 1, m.Key), kind, "office", "preview-instance"); err == nil {
		t.Fatal("preview frame received ordinary host methods")
	}
	if _, err := s.asset(m.Key, m.Hash, "customEditors", "office"); err == nil {
		t.Fatal("preview loaded as an editor")
	}
	if err := s.setFeatureEnabledLocked(m.Key, m.Hash, kind, "office", false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.asset(m.Key, m.Hash, kind, "office"); !errors.Is(err, errPluginFeatureDisabled) {
		t.Fatal("disabled provider still accessible", err)
	}
	if html, err := s.asset(m.Key, m.Hash, kind, "image"); err != nil || html != "<main>PSD</main>" {
		t.Fatal(html, err)
	}
}
