package plugins

import (
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestPreviewProviderDeclaration(t *testing.T) {
	const base = `{"manifestVersion":0,"pluginApi":0,"engines":{"work":">=0.1.0"},"name":"预览扩展","id":"preview-extension","version":"1.0.0","execution":"sandboxed-ui","contributes":{"previewProviders":[{"id":"archive","extensions":[".TGZ",".tar.gz"],"entry":"view.html"}]}}`
	tree := Tree{Files: map[string][]byte{"view.html": []byte("<main></main>"), "view.js": []byte("void 0")}}
	parse := func(raw string) (Manifest, error) {
		tree.Files["work-plugin.json"] = []byte(raw)
		return Parse(&tree, "")
	}
	m, err := parse(base)
	if err != nil || len(m.Problems) != 0 || len(m.Items) != 1 || !slices.Equal(m.Kinds, []string{"previewProviders"}) {
		t.Fatal(m, err)
	}
	c, err := m.FindAsset("previewProviders", "archive")
	if err != nil || c.Frame != "iframe" || c.Title != "archive" || !slices.Equal(c.Extensions, []string{".tgz", ".tar.gz"}) {
		t.Fatal(c, err)
	}
	for _, change := range [][2]string{
		{`"sandboxed-ui"`, `"trusted-ui"`},
		{`"sandboxed-ui"`, `"trusted-worker","main":"view.js"`},
		{`"entry"`, `"frame":"react","entry"`},
		{`"entry"`, `"contentKind":"bytes","entry"`},
		{`"entry"`, `"defaultEnabled":null,"entry"`},
		{`"view.html"`, `"../view.html"`},
		{`"view.html"`, `"view.js"`},
		{`"view.html"`, `"missing.html"`},
		{`[".TGZ",".tar.gz"]`, `[]`},
		{`".TGZ"`, `".TAR.GZ"`},
		{`".TGZ"`, `"*"`},
		{`".TGZ"`, `".zip/path"`},
	} {
		if _, err := parse(strings.Replace(base, change[0], change[1], 1)); err == nil {
			t.Errorf("accepted invalid change %v", change)
		}
	}
}

func TestPreviewCatalogIsNotExecutable(t *testing.T) {
	const url = "https://example.org/demo/catalog.git"
	data := fmt.Sprintf(`{"catalogVersion":0,"plugins":[{"id":"demo.preview","source":{"kind":"git","url":"https://example.org/demo/preview.git"},"releases":[
		{"version":"1.0.0","minimumWork":"0.1.0","pluginApi":0,"execution":"sandboxed-ui","commit":"%s","contentHash":"%s",
		"contributes":[{"kind":"previewProviders","name":"Office","entry":"view.html"}],"fileTypes":["docx",".XLSX"]}]}]}`, strings.Repeat("a", 40), strings.Repeat("b", 64))
	for _, execution := range []string{"sandboxed-ui", "trusted-worker"} {
		rows, err := ParseCatalog([]byte(strings.Replace(data, "sandboxed-ui", execution, 1)), url, "main")
		if err != nil || len(rows) != 1 {
			t.Fatal(err, rows)
		}
		m := rows[0].Manifest
		if (execution == "sandboxed-ui") != (len(m.Problems) == 0) || len(m.Items) != 0 || !slices.Contains(m.Kinds, "previewProviders") || !slices.Equal(m.Listing.FileTypes, []string{"docx", ".XLSX"}) {
			t.Fatal(m)
		}
	}
}
