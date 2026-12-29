package main

import (
	"archive/zip"
	"bytes"
	"testing"
	"testing/fstest"
)

func TestStoredImportsAndDeferredAssets(t *testing.T) {
	dist := fstest.MapFS{".vite/manifest.json": {Data: []byte("{\"index.html\":{\"file\":\"main.js\",\"imports\":[\"shared\"],\"css\":[\"main.css\"]},\"shared\":{\"file\":\"shared.js\",\"imports\":[\"index.html\"]}}")}}
	for _, name := range []string{"index.html", "main.js", "shared.js", "main.css", "font.woff2", "lazy.js", "lazy.js.map"} {
		dist[name] = &fstest.MapFile{Data: []byte(name)}
	}
	var b bytes.Buffer
	if err := packWithEntryCompression(dist, &b, false); err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(b.Bytes()), int64(b.Len()))
	if err != nil {
		t.Fatal(err)
	}
	if len(z.File) != 6 {
		t.Fatal(len(z.File))
	}
	for _, e := range z.File {
		if (e.Method == zip.Deflate) != (e.Name == "lazy.js") {
			t.Fatal(e.Name, e.Method)
		}
	}
}

func TestCompressedEntryKeepsHTMLAndFontsStored(t *testing.T) {
	dist := fstest.MapFS{
		".vite/manifest.json": {Data: []byte(`{"index.html":{"file":"main.js","imports":["shared"],"css":["main.css"]},"shared":{"file":"shared.mjs"}}`)},
	}
	for _, name := range []string{"index.html", "main.js", "shared.mjs", "main.css", "font.woff2", "font.woff", "lazy.js"} {
		dist[name] = &fstest.MapFile{Data: bytes.Repeat([]byte(name), 100)}
	}
	var b bytes.Buffer
	if err := packWithEntryCompression(dist, &b, true); err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(b.Bytes()), int64(b.Len()))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range z.File {
		stored := e.Name == "index.html" || e.Name == "font.woff2" || e.Name == "font.woff"
		if (e.Method == zip.Store) != stored {
			t.Fatal(e.Name, e.Method)
		}
	}
}
