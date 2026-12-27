package backend

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPreviewTicketScope(t *testing.T) {
	var p previewTransfers
	data := []byte("%PDF-test")
	ctx := context.WithValue(t.Context(), previewKey{}, previewTarget{&p, 2})
	path := previewContent(ctx, "application/pdf", data)
	if !strings.HasPrefix(path, previewPrefix) || strings.Contains(path, "PDF") {
		t.Fatal(path)
	}
	fetch := func(window int, method string, code int) {
		t.Helper()
		response := httptest.NewRecorder()
		p.serve(response, httptest.NewRequest(method, path, nil), window)
		if response.Code != code || response.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatal(response.Code, response.Header())
		}
		if code == 200 && (response.Body.String() != string(data) || response.Header().Get("Content-Type") != "application/pdf") {
			t.Fatal(response.Body.String())
		}
	}
	fetch(3, "GET", 404)
	fetch(2, "POST", 404)
	fetch(2, "GET", 200)
	fetch(2, "GET", 404)
	path = p.issue(2, "application/pdf", data)
	p.pending[path].expires = time.Now().Add(-time.Second)
	fetch(2, "GET", 404)
	p.closeWindow(2)
	if len(p.pending) != 0 || p.bytes != 0 {
		t.Fatal("leaked ticket")
	}
	path = p.issue(3, "application/pdf", data)
	p.closeWindow(3)
	fetch(3, "GET", 404)
	if got := previewContent(t.Context(), "image/png", []byte("abc")); got != "data:image/png;base64,YWJj" {
		t.Fatal(got)
	}
	s := &AppService{}
	remote := context.WithValue(t.Context(), remoteWindowKey{}, -2)
	if _, err := s.ReadEditorPreview(remote, "", "", ""); err != errRemoteUnsupported {
		t.Fatal(err)
	}
	if _, err := s.ReadInlineImage(remote, "", ""); err != errRemoteUnsupported {
		t.Fatal(err)
	}
}

func TestPreviewTransferBounded(t *testing.T) {
	var p previewTransfers
	data := make([]byte, editorMediaLimit)
	for range previewBudget / editorMediaLimit {
		if p.issue(3, "image/png", data) == "" {
			t.Fatal("failed before budget")
		}
	}
	if p.issue(3, "image/png", data) != "" {
		t.Fatal("over budget")
	}
	p.closeWindow(3)
}
