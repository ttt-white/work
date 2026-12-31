package plugins

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMarketplaceOfflineCatalogFixture(t *testing.T) {
	data, err := os.ReadFile("official/orca-catalog.json")
	if err != nil {
		t.Fatal(err)
	}
	const digest = "b5bf81f6f96e95c83461a4a3ff7a8e36191004ef8dcade0303a7726bea06f085"
	if fmt.Sprintf("%x", sha256.Sum256(data)) != digest {
		t.Fatal("unexpected catalog fixture")
	}
	rows, err := ParseCatalog(data, "https://example.org/team/plugins.git", "main")
	if err == nil || len(rows) != 0 {
		t.Fatal(len(rows), err)
	}
}

func TestLegacyOrcaCatalogURLs(t *testing.T) {
	for _, url := range []string{Official, Community, "https://github.com/STABLYAI/orca-plugins", "ssh://git@github.com/stablyai/orca-community-plugins.git"} {
		if !IsOrcaCatalog(url) {
			t.Error("missed preset", url)
		}
	}
	for _, url := range []string{"", "https://example.org/stablyai/orca-plugins.git", "https://github.com/team/orca-plugins", Official + ".mirror", "https://github.com/stablyai/other"} {
		if IsOrcaCatalog(url) {
			t.Error("matched user source", url)
		}
	}
}

func TestMarketplaceGitRefsAndSSH(t *testing.T) {
	stable, pre, branch, tag := strings.Repeat("1", 40), strings.Repeat("2", 40), strings.Repeat("3", 40), strings.Repeat("4", 40)
	refs := branch + "\tHEAD\n" + pre + "\trefs/tags/v3.0.0-beta.1\n" + branch + "\trefs/heads/v2.0.0\n" + tag + "\trefs/tags/v2.0.0\n" + stable + "\trefs/tags/v2.0.0^{}\n"
	for _, tt := range []struct {
		data, ref, want string
		catalog         bool
	}{
		{refs, "", stable, false}, {refs, "v2.0.0", stable, false}, {refs, "v2.0.0", branch, true}, {refs, "refs/tags/v2.0.0", stable, true}, {refs, "refs/heads/v2.0.0", branch, false},
		{refs, "missing", "", false}, {pre + "\trefs/tags/3.0.0-beta.1", "", pre, false}, {branch + "\tHEAD\nabc\trefs/tags/1.2.3", "", branch, false},
	} {
		if got := remoteCommit(tt.data, tt.ref, tt.catalog); got != tt.want {
			t.Errorf("%s %v got %s", tt.ref, tt.catalog, got)
		}
	}
	src := Source{Kind: "catalog", Catalog: "ssh://git@host.example/org/list.git", URL: "ssh://git@host.example/dev/tool.git", Ref: "main"}
	if src.validateGit() != nil || src.Owner() != "dev" {
		t.Fatal(src)
	}
	for _, u := range []string{Official, "ssh://git@host.example:22/org/list.git", "ssh://git@elsewhere.example/org/list.git", "ssh://other@host.example/org/list"} {
		src.Catalog = u
		if src.validateGit() == nil {
			t.Fatal(u)
		}
	}
	for _, u := range []string{"ssh://host.example/dev/plugin", "ssh://root@host.example/dev/plugin", "ssh://git:pw@host.example/dev/plugin", "ssh://git@host.example/dev/../plugin"} {
		if ValidateCatalog(u, "main") == nil {
			t.Fatal(u)
		}
	}
}

func TestMarketplaceReleaseNotesAndDate(t *testing.T) {
	const origin = "https://example.org/demo/list.git"
	release := func(version, date string) string {
		return fmt.Sprintf(`{"name":"Tool","version":%q,"execution":"data","minimumWork":"0.1.0","pluginApi":0,"commit":"%s","contentHash":"%s","changelog":"New preview","updatedAt":%q}`, version, strings.Repeat("a", 40), strings.Repeat("b", 64), date)
	}
	input := `{"catalogVersion":0,"name":"Example","plugins":[{"id":"demo.tool","source":{"kind":"git","url":"https://example.org/demo/tool.git"},"categories":["official","themes"],"releases":[` + release("2.0.0", "2026-12-25T10:20:00Z") + "," + release("1.0.0", "2026-11-24") + "," + release("1.0.0", "2025-11-24") + `]}]}`
	rows, err := ParseCatalog([]byte(input), origin, "main")
	if err != nil || len(rows) != 2 {
		t.Fatal(err, len(rows))
	}
	for _, field := range []string{`"catalogVersion":0,`, `"pluginApi":0,`} {
		missing := strings.ReplaceAll(input, field, "")
		if releases, _ := ParseCatalog([]byte(missing), origin, "main"); len(releases) != 0 {
			t.Fatal("catalog advertised a package with missing protocol", field)
		}
	}
	for _, r := range rows {
		l := r.Manifest.Listing
		if l.Name != "Example" || l.AddedAt != time.Date(2026, 11, 24, 0, 0, 0, 0, time.UTC).UnixMilli() || l.ReleaseNotes != "New preview" || len(l.Categories) != 1 || l.Categories[0] != "themes" {
			t.Fatal(l)
		}
	}
}

func TestMarketplacePanelIconsArePresentationOnly(t *testing.T) {
	const origin = "https://example.org/demo/catalog.git"
	input := fmt.Sprintf(`{"catalogVersion":0,"plugins":[{"id":"demo.tool", "source":{"kind":"git","url":"https://example.org/demo/tool.git"},
		"releases":[{"version":"1.0.0","execution":"trusted-worker","minimumWork":"0.1.0","pluginApi":0,"commit":"%s","contentHash":"%s",
		"contributes":[{"kind":"panels","icon":"tapd"},{"kind":"panels","icon":"calendar"},{"kind":"panels"},
			{"kind":"panels","icon":"https://example.org/icon.png"},{"kind":"panels","icon":"../icon.png"},
			{"kind":"panels","icon":"constructor"},{"kind":"chat","icon":"dingtalk"}]}]}]}`,
		strings.Repeat("a", 40), strings.Repeat("b", 64))
	rows, err := ParseCatalog([]byte(input), origin, "main")
	if err != nil || len(rows) != 1 {
		t.Fatal(err, len(rows))
	}
	m := rows[0].Manifest
	if len(m.Items) != 0 || m.Listing == nil || len(m.Listing.Contributes) != 7 {
		t.Fatal("catalog icons must stay in the listing", m)
	}
	for i, want := range []string{"tapd", "calendar", "", "", "", "", ""} {
		if got := m.Listing.Contributes[i].Icon; got != want {
			t.Errorf("contribution %d: got %q, want %q", i, got, want)
		}
	}
}

func TestMarketplaceOfflinePreview(t *testing.T) {
	root := t.TempDir()
	b := editorSamples(t)["demo.png"]
	img := Image{Path: "assets/example.png", SHA256: fmt.Sprintf("%x", sha256.Sum256(b))}
	s := Source{Kind: "catalog", URL: "ssh://git@example.org/demo/repo.git", Commit: strings.Repeat("a", 40)}
	cachePreview(root, img.SHA256, b)
	if got, err := CachedPreview(t.Context(), root, s, img); err != nil || !strings.HasPrefix(got, "data:image/png;base64,") {
		t.Fatal(err)
	}
	for _, bad := range []Image{{Path: "../other.png", SHA256: img.SHA256}, {Path: img.Path, SHA256: "../file"}, {Path: img.Path, SHA256: strings.Repeat("a", 64)}} {
		if _, err := CachedPreview(t.Context(), root, s, bad); err == nil {
			t.Fatal(bad)
		}
	}
	path := filepath.Join(root, img.SHA256)
	if err := os.WriteFile(path, []byte("corruption"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := CachedPreview(t.Context(), root, s, img); err == nil {
		t.Fatal("accepted corrupt image")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	unrelated := filepath.Join(root, "ordinary")
	if err := os.WriteFile(unrelated, b, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(unrelated, path); err == nil {
		if _, err := CachedPreview(t.Context(), root, s, img); err == nil {
			t.Fatal("accepted symlink")
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
	}
	cachePreview(root, img.SHA256, b)
	if !bytes.Equal(readPreview(root, img), b) {
		t.Fatal("missing preview")
	}
	old := filepath.Join(root, strings.Repeat("f", 64))
	if err := os.WriteFile(old, b, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(old, time.Unix(100, 0), time.Unix(100, 0)); err != nil {
		t.Fatal(err)
	}
	prunePreviews(root, int64(len(b)))
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatal("did not evict old preview")
	}
	files, err := os.ReadDir(root)
	if err != nil || len(files) != 2 || readPreview(root, img) == nil {
		t.Fatal(files, err)
	}
	if got, err := os.ReadFile(unrelated); err != nil || !bytes.Equal(b, got) {
		t.Fatal("unrelated file changed")
	}
}

func TestMarketplaceGitPreviewBatch(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("no git")
	}
	repo, cache := t.TempDir(), t.TempDir()
	run := func(in string, args ...string) string {
		t.Helper()
		b, err := gitOutput(t.Context(), repo, 1024, in, args...)
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(string(b))
	}
	run("", "init", "--bare", "--quiet", "--template=")
	b := editorSamples(t)["demo.png"]
	id := run(string(b), "hash-object", "-w", "--stdin")
	tree := run("100644 blob "+id+"\tcover.png\n120000 blob "+id+"\tlink.png\n100644 blob "+id+"\tother.png\n", "mktree")
	img := Image{Path: "cover.png", SHA256: fmt.Sprintf("%x", sha256.Sum256(b))}
	link := Image{Path: "link.png", SHA256: img.SHA256}
	wrong := Image{Path: "other.png", SHA256: strings.Repeat("a", 64)}
	seed := func(images ...Image) {
		cacheGitPreviews(t.Context(), repo, tree, cache, []Release{{Manifest: Manifest{Images: images}}})
	}
	seed(link, wrong)
	if files, _ := os.ReadDir(cache); len(files) != 0 {
		t.Fatal("cached symlink or digest mismatch")
	}
	seed(img, img, wrong)
	if !bytes.Equal(readPreview(cache, img), b) {
		t.Fatal("missing image in pinned Git tree")
	}
}
