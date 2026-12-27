package backend_test

import (
	"bytes"
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"

	"ttjl/work/internal/backend"
)

func TestPreviewImageActionValidation(t *testing.T) {
	png := makeTestPNG(t, 12, 8)
	encode := base64.StdEncoding.EncodeToString
	valid := "data:image/png;base64," + encode(png)
	data, mime, err := backend.ImageActionBytes(valid)
	if err != nil || mime != "image/png" || !bytes.Equal(data, png) {
		t.Fatalf("valid preview was rejected or changed: %s, %v", mime, err)
	}
	for _, input := range []string{
		"https://example.test/example.png",
		"data:image/svg+xml;base64," + encode([]byte("<svg/>")),
		"data:image/jpeg;base64," + encode(png),
		"data:image/png;base64," + encode(png[:len(png)/2]),
		"data:image/png;base64,!invalid",
	} {
		if _, _, err := backend.ImageActionBytes(input); err == nil {
			t.Fatal("accepted unsupported image data")
		}
	}
	if backend.TranscriptRasterExtensionMatches("photo.pdf", "image/png") || backend.TranscriptRasterExtensionMatches("photo.JPG", "image/png") || !backend.TranscriptRasterExtensionMatches("photo.PNG", "image/png") {
		t.Fatal("system image open must match file extension to raster MIME")
	}
}

func TestWritePreviewImageDoesNotFollowFinalSymlink(t *testing.T) {
	root := t.TempDir()
	target := filepath.Join(root, "original.png")
	export := filepath.Join(root, "export.png")
	original := makeTestPNG(t, 4, 4)
	updated := makeTestPNG(t, 8, 8)
	if err := os.WriteFile(target, original, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, export); err != nil {
		t.Skipf("cannot create symlink: %v", err)
	}
	if err := backend.WritePreviewImage(export, updated); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string][]byte{target: original, export: updated} {
		got, err := os.ReadFile(name)
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("unexpected bytes in %s: %v", name, err)
		}
	}
	matches, err := filepath.Glob(filepath.Join(root, ".work-image-*"))
	if err != nil || len(matches) != 0 {
		t.Fatalf("temporary data left behind: %v, %v", matches, err)
	}
}
