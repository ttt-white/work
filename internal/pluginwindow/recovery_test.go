package pluginwindow

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"golang.org/x/time/rate"
)

func TestWriteCopyNeverReplacesExistingFile(t *testing.T) {
	dir := t.TempDir()
	dst := filepath.Join(dir, "copy.bin")
	data := []byte{0, 1, 2, 255}
	if err := writeCopy(dst, data); err != nil {
		t.Fatal(err)
	}
	if err := writeCopy(dst, []byte("other")); !errors.Is(err, os.ErrExist) {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link.bin")
	if err := os.Symlink(dst, link); err == nil {
		if err = writeCopy(link, []byte("other")); !errors.Is(err, os.ErrExist) {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(dst)
	if err != nil || !bytes.Equal(got, data) {
		t.Fatal(got, err)
	}
}

func testEditor(readOnly bool) *Editor {
	return &Editor{surface: &surface{files: map[string][]byte{"editor.js": []byte("script")}}, options: Options{ReadOnly: readOnly, FileType: "draw", Save: func([]byte) error { panic("unexpected save") }}, base: []byte("contents"), draft: []byte("contents"), limits: rate.NewLimiter(rate.Inf, 1)}
}
func request(t *testing.T, e *Editor, method, route, body string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	if !e.handle(w, httptest.NewRequest(method, "/__work/"+route, strings.NewReader(body))) {
		t.Errorf("unhandled request %s", route)
	}
	return w
}
func TestReadOnlyAndDetachedDocument(t *testing.T) {
	e := testEditor(true)
	if got := request(t, e, "GET", "content", ""); got.Code != 200 || got.Body.String() != "contents" {
		t.Fatal(got)
	}
	if got := request(t, e, "GET", "document", ""); !strings.Contains(got.Body.String(), `"readOnly":true`) {
		t.Fatal(got)
	}
	for _, route := range []string{"save", "edit", "unknown"} {
		if request(t, e, "POST", route, "new").Code != http.StatusNotFound {
			t.Fatal(route)
		}
	}
	if e.Dirty() {
		t.Fatal("changed read-only bytes")
	}
	e.detach(true)
	if request(t, e, "GET", "content", "").Code != http.StatusGone {
		t.Fatal("reading after detach")
	}
	if _, ok := e.surface.asset("editor.js"); ok || e.options.Save != nil || e.base != nil || e.draft != nil {
		t.Fatal("closed window retained data")
	}
}
func TestDetachKeepsOnlyRecoverableDraft(t *testing.T) {
	e := testEditor(false)
	for _, s := range []string{"nul\x00byte", "\xff", strings.Repeat("z", (2<<20)+1)} {
		if request(t, e, "POST", "edit", s).Code != http.StatusBadRequest || e.Dirty() {
			t.Fatal("accepted invalid text")
		}
	}
	e.draft = []byte{}
	var wg sync.WaitGroup
	for range 12 {
		wg.Go(func() {
			for range 20 {
				e.surface.asset("editor.js")
				e.Dirty()
				request(t, e, "GET", "content", "")
			}
		})
	}
	e.detach(false)
	wg.Wait()
	if !e.Dirty() || e.draft == nil || len(e.draft) != 0 || e.base != nil || e.options.Save != nil {
		t.Fatal("lost a valid empty draft or kept sensitive handles")
	}
	if _, ok := e.surface.asset("editor.js"); ok {
		t.Fatal("package remains available")
	}
	for _, route := range []string{"save", "edit"} {
		if request(t, e, "POST", route, "new").Code != http.StatusGone {
			t.Fatal(route)
		}
	}
	e.detach(true)
	if e.draft != nil || e.Dirty() {
		t.Fatal("draft remained after close")
	}
}
