package frontend

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"fmt"
	"io"
	"io/fs"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/egoist/mygo/protocol"
)

func fixture(t *testing.T) (string, string) {
	return compressedFixture(t, false)
}

func compressedFixture(t *testing.T, compressEntry bool) (string, string) {
	t.Helper()
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	for name, data := range map[string]string{"index.html": "<!doctype html>", "assets/main.js": "const app = 'Work'", "assets/worker.js": "const worker = true", "pdf/font.woff2": "WOFF", "a": strings.Repeat("a", 5<<20), "b": strings.Repeat("b", 5<<20)} {
		method := uint16(zip.Deflate)
		if name == "index.html" || (name == "assets/main.js" && !compressEntry) {
			method = zip.Store
		}
		w, err := z.CreateHeader(&zip.FileHeader{Name: name, Method: method})
		if err != nil {
			t.Fatal(err)
		}
		if _, err = io.WriteString(w, data); err != nil {
			t.Fatal(err)
		}
	}
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "frontend.zip")
	if err := os.WriteFile(path, b.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	return path, fmt.Sprintf("%x", sha256.Sum256(b.Bytes()))
}
func TestServing(t *testing.T) {
	for _, compressed := range []bool{false, true} {
		t.Run(fmt.Sprint(compressed), func(t *testing.T) { testServing(t, compressed) })
	}
}

func testServing(t *testing.T, compressed bool) {
	path, digest := compressedFixture(t, compressed)
	if _, err := Open(path, "wrong"); err == nil {
		t.Fatal("accepted mismatched archive")
	}
	a, err := Open(path, digest)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	for _, p := range []string{"../index.html", "/index.html", "assets/../index.html", "assets/worker.js"} {
		_, err := fs.Stat(a, p)
		if (err == nil) != (p == "assets/worker.js") {
			t.Fatal(p, err)
		}
	}
	if a.used != 0 {
		t.Fatal("eager inflation")
	}
	h := protocol.FileServer(a)
	for _, tc := range []struct {
		path, span string
		status     int
		body, mime string
	}{
		{"/", "", 200, "<!doctype html>", "text/html"}, {"/settings/profile", "", 200, "<!doctype html>", "text/html"},
		{"/assets/main.js", "bytes=6-8", 206, "app", "javascript"}, {"/assets/worker.js", "bytes=6-11", 206, "worker", "javascript"},
		{"/pdf/font.woff2", "", 200, "WOFF", "woff2"}, {"/missing.js", "", 404, "404 page not found\n", "text/plain"},
	} {
		req := httptest.NewRequest("GET", tc.path, nil)
		if tc.span != "" {
			req.Header.Set("Range", tc.span)
		}
		res := httptest.NewRecorder()
		h.ServeHTTP(res, req)
		if res.Code != tc.status || res.Body.String() != tc.body || !strings.Contains(res.Header().Get("Content-Type"), tc.mime) {
			t.Errorf("%s: %d %q %v", tc.path, res.Code, res.Body.String(), res.Header())
		}
	}
	f, err := a.Open("a")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err = a.Open("b"); err != nil {
		t.Fatal(err)
	}
	if a.used > cacheBudget || a.cached["a"] != nil {
		t.Fatal("LRU not bounded")
	}
	if _, err = f.(io.Seeker).Seek(-1, io.SeekEnd); err != nil {
		t.Fatal(err)
	}
	if b, err := io.ReadAll(f); err != nil || string(b) != "a" {
		t.Fatal("evicted reader", b, err)
	}
}

func TestConcurrentCompressedEntryReads(t *testing.T) {
	path, digest := compressedFixture(t, true)
	a, err := Open(path, digest)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	var readers sync.WaitGroup
	for range 16 {
		readers.Go(func() {
			for range 4 {
				data, err := fs.ReadFile(a, "assets/main.js")
				if err != nil || string(data) != "const app = 'Work'" {
					t.Errorf("concurrent entry read %q: %v", data, err)
				}
			}
		})
	}
	readers.Wait()
	if a.used > cacheBudget {
		t.Fatal("cache exceeded its budget", a.used)
	}
}

func TestArchiveReplacement(t *testing.T) {
	for _, compressed := range []bool{false, true} {
		t.Run(fmt.Sprint(compressed), func(t *testing.T) {
			path, digest := compressedFixture(t, compressed)
			old, err := Open(path, digest)
			if err != nil {
				t.Fatal(err)
			}
			defer old.Close()
			asset, err := old.Open("assets/main.js")
			if err != nil {
				t.Fatal(err)
			}
			defer asset.Close()

			// Match the updater: rename the running build's resource, install the
			// replacement, then remove the backup before the running app exits.
			backup := filepath.Join(filepath.Dir(path), ".frontend.zip.old-123")
			if err := os.Rename(path, backup); err != nil {
				t.Fatalf("updater cannot move the open archive: %v", err)
			}
			var replacement bytes.Buffer
			z := zip.NewWriter(&replacement)
			w, err := z.Create("index.html")
			if err != nil {
				t.Fatal(err)
			}
			if _, err = io.WriteString(w, "updated frontend"); err != nil {
				t.Fatal(err)
			}
			if err = z.Close(); err != nil {
				t.Fatal(err)
			}
			if err = os.WriteFile(path, replacement.Bytes(), 0600); err != nil {
				t.Fatal(err)
			}
			if err = os.Remove(backup); err != nil {
				t.Fatalf("updater cannot remove the old archive: %v", err)
			}
			if data, err := io.ReadAll(asset); err != nil || string(data) != "const app = 'Work'" {
				t.Fatalf("in-flight asset changed: %q, %v", data, err)
			}
			// This compressed entry was not read or cached before replacement.
			if data, err := fs.ReadFile(old, "assets/worker.js"); err != nil || string(data) != "const worker = true" {
				t.Fatalf("running build lost its assets: %q, %v", data, err)
			}
			nextDigest := fmt.Sprintf("%x", sha256.Sum256(replacement.Bytes()))
			next, err := Open(path, nextDigest)
			if err != nil {
				t.Fatal(err)
			}
			defer next.Close()
			if data, err := fs.ReadFile(next, "index.html"); err != nil || string(data) != "updated frontend" {
				t.Fatalf("new build did not get its assets: %q, %v", data, err)
			}
		})
	}
}
