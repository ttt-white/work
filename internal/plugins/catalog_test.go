package plugins

import (
	"os"
	"strings"
	"testing"
)

func TestLiveCatalog(t *testing.T) {
	url := os.Getenv("WORK_TEST_PLUGIN_CATALOG")
	if url == "" {
		t.Skip("network opt-in")
	}
	list, commit, err := FetchCatalog(t.Context(), url, "main")
	if err != nil {
		t.Fatal(err)
	}
	if len(list) == 0 || !commitPattern.MatchString(commit) {
		t.Fatal("empty catalog")
	}
	for _, r := range list {
		if len(r.Manifest.Problems) > 0 {
			continue
		}
		actual, tr, err := Inspect(t.Context(), r.Source, &r)
		if err != nil {
			t.Fatal(err)
		}
		if actual.Manifest.Hash != tr.Hash {
			t.Fatal("hash")
		}
		t.Log(actual.Source, actual.Manifest.Version, tr.Hash)
		if len(r.Manifest.Images) > 0 {
			img, e := Preview(t.Context(), Source{Kind: "catalog", URL: url, Commit: commit}, r.Manifest.Images[0])
			if e != nil || !strings.HasPrefix(img, "data:image/") {
				t.Fatal(e)
			}
		}
		return
	}
	t.Fatal("no supported Work release")
}
func TestSources(t *testing.T) {
	for _, u := range []string{"http://example.org/a/b.git", "file:///tmp/foo", "git@example.com:a/b", "https://u:p@example.com/a/b", "https://example.com/../b", "https://example.com/a/b?access=123"} {
		if ValidateCatalog(u, "main") == nil {
			t.Error(u)
		}
	}
	for _, ref := range []string{"--help", "a..b", "a@{0}", "\\b"} {
		if ValidateCatalog("https://example.org/team/catalog.git", ref) == nil {
			t.Error(ref)
		}
	}
}
