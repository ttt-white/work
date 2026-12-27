package backend_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestEditorDocumentFormatsAndIdentity(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	png := makeTestPNG(t, 40, 32)
	for _, c := range []struct {
		name, kind string
		data       []byte
	}{
		{"图 100%.png", "image", png},
		{"无扩展名", "image", png},
		{"fake.png", "text", []byte("这不是图片")},
		{"mock.txt", "text", []byte("ID3 tag index")},
		{"zero", "text", nil},
		{"report.pdf", "pdf", []byte("%PDF-1.7\n%%EOF")},
		{"live.svg", "text", []byte("<svg><script>alert(1)</script></svg>")},
		{"octets", "binary", []byte{0, 255, 0}},
		{"truncated.png", "binary", png[:12]},
		{"sound.wav", "audio", []byte("RIFF\x00\x00\x00\x00WAVEfmt \x00\x00")},
		{"huge.png", "oversized", append(bytes.Clone(png), make([]byte, 8<<20)...)},
	} {
		path := filepath.Join(root, c.name)
		if err := os.WriteFile(path, c.data, 0600); err != nil {
			t.Fatal(err)
		}
		doc, err := s.ReadEditorDocument(ctx, root, c.name, "")
		if err != nil || doc.Kind != c.kind || doc.Size != int64(len(c.data)) || doc.Version == "" {
			t.Fatalf("%s as %s (%d): %v", c.name, doc.Kind, doc.Size, err)
		}
		again, err := s.ReadEditorDocument(ctx, root, c.name, doc.Version)
		if err != nil || again.Kind != "unchanged" || again.Content != "" {
			t.Fatalf("%s transferred twice: %v", c.name, err)
		}
		text, err := s.ReadFile(ctx, root, c.name)
		if c.kind == "text" {
			if err != nil || text != string(c.data) || text != doc.Content {
				t.Errorf("text corrupted: %s", c.name)
			}
		} else if err == nil || text != "" {
			t.Errorf("binary opened as text: %s", c.name)
		}
		if c.kind == "image" && doc.Content != "data:image/png;base64,"+base64.StdEncoding.EncodeToString(png) {
			t.Errorf("image did not round-trip")
		}
		if (c.kind == "oversized" || c.kind == "binary") && doc.Content != "" {
			t.Errorf("raw data in fallback: %s", c.name)
		}
		if err := os.WriteFile(path, []byte("新版本！"+c.name), 0600); err != nil {
			t.Fatal(err)
		}
		replacement, err := s.ReadEditorDocument(ctx, root, c.name, doc.Version)
		if err != nil || replacement.Kind != "text" || replacement.Content != "新版本！"+c.name {
			t.Fatalf("replacement not refreshed: %s %v", c.name, err)
		}
	}
}

func TestEditorDocumentBoundaries(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	path := filepath.Join(root, "long.txt")
	long := strings.Repeat("中", 800000)
	if err := os.WriteFile(path, []byte(long), 0600); err != nil {
		t.Fatal(err)
	}
	doc, err := s.ReadEditorDocument(ctx, root, "long.txt", "")
	if err != nil || doc.Kind != "excerpt" || !utf8.ValidString(doc.Content) || len(doc.Content) != (128<<10)/3*3 || !strings.HasPrefix(long, doc.Content) {
		t.Fatalf("truncated UTF-8: %s, %d, %v", doc.Kind, len(doc.Content), err)
	}
	if err := s.WriteFile(ctx, root, "long.txt", doc.Content, "replacement"); err == nil {
		t.Fatal("permitted an excerpt to overwrite full content")
	}
	if got, _ := os.ReadFile(path); string(got) != long {
		t.Fatal("large file changed")
	}
	if _, err := s.ReadFile(ctx, root, "long.txt"); err == nil {
		t.Fatal("text-only reader accepted excerpt")
	}
	outside := t.TempDir()
	dest := filepath.Join(outside, "other.png")
	if err := os.WriteFile(dest, makeTestPNG(t, 1, 1), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ReadEditorDocument(ctx, outside, "other.png", ""); err == nil {
		t.Fatal("unregistered project")
	}
	if err := os.Symlink(dest, filepath.Join(root, "link")); err == nil {
		if _, err := s.ReadEditorDocument(ctx, root, "link", ""); err == nil {
			t.Fatal("foreign symlink opened")
		}
	}
	for _, item := range []string{"..", "../other.png", ".git/config", path, "./.git/HEAD"} {
		if _, err := s.ReadEditorDocument(ctx, root, item, ""); err == nil {
			t.Fatalf("accepted %q", item)
		}
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := s.ReadEditorDocument(canceled, root, "long.txt", doc.Version); err == nil {
		t.Fatal("cancel ignored")
	}
}
