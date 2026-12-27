package backend_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestGraphRefFiltersAndMessages(t *testing.T) {
	s, root, git, write := testGitWorkspace(t)
	ctx := t.Context()
	base := git("rev-parse", "HEAD")
	git("tag", "-a", "release,one", "-m", "release")
	git("tag", "-a", "nested", "-m", "nested", "refs/tags/release,one")
	git("tag", "tree", "HEAD^{tree}")
	git("update-ref", "refs/remotes/origin/dev", base)
	git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/dev")
	git("switch", "dev")
	git("commit", "--allow-empty", "-m", "branch only")
	dev := git("rev-parse", "HEAD")
	git("switch", "main")
	write("tracked", "one\n")
	git("add", ".")
	git("commit", "-m", "title", "-m", "more detail\n中文 😸")
	refs, err := s.GitHistoryRefs(ctx, root, "")
	if err != nil || len(refs) != 5 {
		t.Fatal(refs, err)
	}
	for _, ref := range refs {
		if strings.HasPrefix(ref.ID, "refs/tags/") && ref.Revision != base || ref.Name == "origin/HEAD" || ref.Name == "tree" {
			t.Fatal(ref)
		}
	}
	if found, err := s.GitHistoryRefs(ctx, root, "DEV"); err != nil || len(found) != 2 {
		t.Fatal(found, err)
	}
	head, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "head"})
	if err != nil || len(head.Items) != 2 || head.CurrentRef != "refs/heads/main" || head.Items[0].AuthorEmail != "test@example.invalid" || head.Items[0].Message != "title\n\nmore detail\n中文 😸" || len(head.Items[1].Refs) != 3 {
		t.Fatal(head, err)
	}
	all, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "all"})
	if err != nil || len(all.Items) != 3 || all.More {
		t.Fatal(all, err)
	}
	names := []string{"refs/heads/missing", "refs/heads/dev", "refs/heads/dev", "refs/tags/tree"}
	chosen, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "chosen", Refs: names})
	if err != nil || !slices.Equal(chosen.ResolvedRefs, []string{"refs/heads/dev"}) || len(chosen.Items) != 2 || chosen.Items[0].Hash != dev {
		t.Fatal(chosen, err)
	}
	missing, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "chosen", Refs: names[:1]})
	if err != nil || len(missing.ResolvedRefs) != 0 || !slices.EqualFunc(missing.Items, head.Items, func(a, b backend.WorkspaceCommit) bool { return a.Hash == b.Hash }) {
		t.Fatal(missing, err)
	}
	for _, ref := range []string{"HEAD", "refs/heads/-a..b", "refs/notes/main", "--all", "refs/heads/hello\nworld", "refs/tags/name^{commit}", "refs/remotes/", "refs/tags/x.lock", "refs/heads/hello world", "refs/heads/x\\test"} {
		if _, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "chosen", Refs: []string{ref}}); err == nil {
			t.Fatal(ref)
		}
	}
	if _, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "chosen", Refs: make([]string, 1001)}); err == nil {
		t.Fatal("accepted excessive refs")
	}
	if _, err := s.GitHistoryRefs(ctx, t.TempDir(), ""); err == nil {
		t.Fatal("unregistered directory")
	}
}

func TestGraphEmptySubjectKeepsOriginalMessage(t *testing.T) {
	s, root, git, _ := testGitWorkspace(t)
	git("commit", "--allow-empty", "--allow-empty-message", "-m", "")
	page, err := s.GitHistory(t.Context(), root, backend.GitHistoryRequest{Mode: "head"})
	if err != nil || len(page.Items) != 2 || page.Items[0].Subject != "（无提交信息）" || page.Items[0].Message != "" || page.Items[1].Subject != "initial" {
		t.Fatal(page, err)
	}
}

func TestGraphPinnedPages(t *testing.T) {
	s, root, git, _ := testGitWorkspace(t)
	ctx := t.Context()
	var stream strings.Builder
	for i := range 105 {
		fmt.Fprintf(&stream, "commit refs/heads/main\ncommitter Test <test@example.invalid> %d +0000\ndata 5\n%05d\n", 1700000000+i, i)
		if i == 0 {
			stream.WriteString("from refs/heads/main^0\n")
		}
		stream.WriteString("\n")
	}
	if _, err := backend.GitWithInput(ctx, root, strings.NewReader(stream.String()), "fast-import", "--quiet"); err != nil {
		t.Fatal(err)
	}
	first, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "all"})
	if err != nil || !first.More || len(first.Items) != 50 {
		t.Fatal(len(first.Items), err)
	}
	git("commit", "--allow-empty", "-m", "newer")
	req := backend.GitHistoryRequest{Mode: "all", Offset: 50, Token: first.Token}
	second, err := s.GitHistory(ctx, root, req)
	if err != nil || len(second.Items) != 50 || !second.More || first.Items[49].Parents[0] != second.Items[0].Hash {
		t.Fatal(err, second)
	}
	req.Offset = 100
	third, err := s.GitHistory(ctx, root, req)
	if err != nil || len(third.Items) != 6 || third.More || second.Items[49].Parents[0] != third.Items[0].Hash || third.Items[5].Subject != "initial" {
		t.Fatal(err, third)
	}
	req.Mode = "head"
	if changed, err := s.GitHistory(ctx, root, req); err != nil || !changed.HistoryChanged {
		t.Fatal(changed, err)
	}
	req.Mode = "all"
	s.History.Entries[0].Touched = time.Now().Add(-time.Hour)
	if changed, err := s.GitHistory(ctx, root, req); err != nil || !changed.HistoryChanged {
		t.Fatal(changed, err)
	}
}

func TestGraphDetachedAndUnborn(t *testing.T) {
	s, root, git, _ := testGitWorkspace(t)
	ctx := t.Context()
	git("switch", "--detach")
	git("commit", "--allow-empty", "-m", "detached")
	page, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "all"})
	if err != nil || len(page.Items) != 2 || page.CurrentRef != "" || page.Head != page.Items[0].Hash {
		t.Fatal(page, err)
	}
	git("switch", "--orphan", "empty")
	page, err = s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "head"})
	if err != nil || len(page.Items) != 0 || page.More || page.Head != "" {
		t.Fatal(page, err)
	}
}
