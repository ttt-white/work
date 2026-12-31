package backend_test

import (
	"fmt"
	"os"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestGraphSearchAndLocatePinnedHistory(t *testing.T) {
	s, root, git, write := testGitWorkspace(t)
	ctx := t.Context()
	write("[你好].txt", "test\n")
	git("add", ".")
	git("commit", "-m", "标题", "-m", "修复 detail")
	target := git("rev-parse", "HEAD")
	git("tag", "v0.2.0")
	git("commit", "--allow-empty", "-m", "第二次")
	child := git("rev-parse", "HEAD")
	page, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "head"})
	if err != nil {
		t.Fatal(err)
	}
	git("commit", "--allow-empty", "-m", "修复 detail")
	git("tag", "-f", "v0.2.0")
	req := backend.GitHistoryRequest{Mode: "head", Token: page.Token}
	stamp := page.Items[1].Time
	for _, q := range []backend.GitSearchQuery{{Text: "detail 修复", Author: "TEST@", After: stamp, Before: stamp + 1, Merge: "normal", Path: "[你好].txt"}, {Text: target[:12]}, {Text: "v0.2.0"}, {Text: "标题"}} {
		found, err := s.SearchGitHistory(ctx, root, req, q)
		if err != nil || found.Total != 1 || found.Items[0].Hash != target || found.Items[0].Refs[0].Name != "v0.2.0" {
			t.Fatal(q, found, err)
		}
	}
	loc, err := s.LocateGitCommit(ctx, root, req, target)
	if err != nil || loc.Offset != 1 || !slices.Equal(loc.Children, []string{child}) {
		t.Fatal(loc, err)
	}
	loc, err = s.LocateGitCommit(ctx, root, req, git("rev-parse", "HEAD"))
	if err != nil || loc.Offset != -1 {
		t.Fatal(loc, err)
	}
	if _, err := s.SearchGitHistory(ctx, root, req, backend.GitSearchQuery{Path: "../outside"}); err == nil {
		t.Fatal("invalid path")
	}
	if _, err := s.LocateGitCommit(ctx, t.TempDir(), req, target); err == nil {
		t.Fatal("inactive workspace")
	}
	req.FirstParent = true
	found, err := s.SearchGitHistory(ctx, root, req, backend.GitSearchQuery{})
	if err != nil || !found.HistoryChanged {
		t.Fatal(found, err)
	}
}

func TestGraphDisplayOptionsPinHistoryAndNavigation(t *testing.T) {
	s, root, git, _ := testGitWorkspace(t)
	ctx := t.Context()
	// Interleaving two independent histories makes date order differ from topology order.
	var stream strings.Builder
	for i := range 60 {
		ref := "refs/heads/main"
		if i%2 != 0 {
			ref = "refs/remotes/origin/topic"
		}
		fmt.Fprintf(&stream, "commit %s\ncommitter Test <test@example.invalid> %d +0000\ndata 5\n%05d\n", ref, 1800000000+i, i)
		if i < 2 {
			stream.WriteString("from refs/heads/main^0\n")
		}
		stream.WriteString("\n")
	}
	if _, err := backend.GitWithInput(ctx, root, strings.NewReader(stream.String()), "fast-import", "--quiet"); err != nil {
		t.Fatal(err)
	}
	git("update-ref", "refs/remotes/origin/main", "HEAD")
	req := backend.GitHistoryRequest{Mode: "all", DateOrder: true}
	page, err := s.GitHistory(ctx, root, req)
	if err != nil || !page.More || len(page.Items) != 50 || page.GraphVersion < 5 {
		t.Fatal(page, err)
	}
	want := strings.Fields(git("log", "--all", "--date-order", "--format=%H"))
	req.Token = page.Token
	req.Offset = 50
	second, err := s.GitHistory(ctx, root, req)
	if err != nil || second.HistoryChanged || len(second.Items) != len(want)-50 {
		t.Fatal(second, err)
	}
	for i, item := range append(page.Items, second.Items...) {
		if item.Hash != want[i] {
			t.Fatalf("date order mismatch at %d: %v", i, item)
		}
	}
	search, err := s.SearchGitHistory(ctx, root, req, backend.GitSearchQuery{})
	if err != nil || len(search.Items) == 0 || search.Items[0].Hash != want[50] {
		t.Fatal(search, err)
	}
	location, err := s.LocateGitCommit(ctx, root, req, want[51])
	if err != nil || location.Offset != 51 {
		t.Fatal(location, err)
	}
	req.DateOrder = false
	if stale, err := s.GitHistory(ctx, root, req); err != nil || !stale.HistoryChanged {
		t.Fatal(stale, err)
	}
	req.DateOrder, req.HideRemotes = true, true
	if stale, err := s.SearchGitHistory(ctx, root, req, backend.GitSearchQuery{}); err != nil || !stale.HistoryChanged {
		t.Fatal(stale, err)
	}
	req.Token, req.Offset = "", 0
	local, err := s.GitHistory(ctx, root, req)
	if err != nil || len(local.Items) != 31 || local.More || local.Upstream != "" {
		t.Fatal(local, err)
	}
	for _, item := range local.Items {
		for _, ref := range item.Refs {
			if strings.HasPrefix(ref.ID, "refs/remotes/") {
				t.Fatal(ref)
			}
		}
	}
	chosen, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "chosen", Refs: []string{"refs/remotes/origin/topic"}, HideRemotes: true})
	if err != nil || len(chosen.Items) != 0 || !slices.Equal(chosen.ResolvedRefs, []string{"refs/remotes/origin/topic"}) {
		t.Fatal(chosen, err)
	}
}

func TestGraphCompareAndTrace(t *testing.T) {
	s, root, git, write := testGitWorkspace(t)
	ctx := t.Context()
	write("旧名称.txt", "hello\nhello\nhello\n")
	git("add", ".")
	git("commit", "-m", "add")
	base := git("rev-parse", "HEAD")
	git("tag", "-a", "v0.2.0", "-m", "first")
	git("switch", "-c", "side")
	write("side", "side\n")
	git("add", ".")
	git("commit", "-m", "side")
	side := git("rev-parse", "HEAD")
	git("switch", "main")
	git("mv", "旧名称.txt", "[新].txt")
	write("[新].txt", "hello\nhello\nhello\nmore\n")
	git("add", ".")
	git("commit", "-m", "rename")
	right := git("rev-parse", "HEAD")
	direct, err := s.CompareGitCommits(ctx, root, "refs/heads/side", "HEAD", false)
	if err != nil || direct.Base != side || direct.Right != right || direct.MergeBase != base || direct.Added != 1 || direct.Removed != 1 || len(direct.Entries) != 2 {
		t.Fatal(direct, err)
	}
	cmp, err := s.CompareGitCommits(ctx, root, side, right, true)
	if err != nil || cmp.Base != base || len(cmp.Entries) != 1 || cmp.Entries[0].OldPath != "旧名称.txt" || cmp.Removed != 0 {
		t.Fatal(cmp, err)
	}
	tag, err := s.CompareGitCommits(ctx, root, "refs/tags/v0.2.0", right, false)
	if err != nil || tag.Left != base {
		t.Fatal(tag, err)
	}
	git("commit", "--allow-empty", "-m", "after")
	file, err := s.ReadComparedFileDiff(ctx, root, cmp.Base, cmp.Right, "[新].txt", "旧名称.txt")
	if err != nil || file.Kind != "text" || file.Modified != file.Original+"more\n" {
		t.Fatal(file, err)
	}
	history, err := s.GitFileHistory(ctx, root, right, "[新].txt", false, 0)
	if err != nil || len(history.Items) != 2 || history.Items[0].OldPath != "旧名称.txt" || history.Items[1].Path != "旧名称.txt" {
		t.Fatal(history, err)
	}
	refs, err := s.GitCommitReferences(ctx, root, base)
	if err != nil || len(refs) != 3 {
		t.Fatal(refs, err)
	}
	if _, err := s.CompareGitCommits(ctx, root, "--output=unsafe", right, false); err == nil {
		t.Fatal("invalid version")
	}
	if _, err := s.ReadComparedFileDiff(ctx, root, "HEAD", right, "[新].txt", ""); err == nil {
		t.Fatal("mutable file endpoint")
	}
	if _, err := s.ReadComparedFileDiff(ctx, root, base, right, "../tracked", ""); err == nil {
		t.Fatal("unsafe path")
	}
	git("merge", "--no-ff", "--no-edit", "side")
	first, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "head", FirstParent: true})
	if err != nil || len(first.Items[0].Parents) != 2 || slices.ContainsFunc(first.Items, func(i backend.WorkspaceCommit) bool { return i.Hash == side }) {
		t.Fatal(first, err)
	}
	merges, err := s.SearchGitHistory(ctx, root, backend.GitHistoryRequest{Mode: "head", FirstParent: true, Token: first.Token}, backend.GitSearchQuery{Merge: "merge"})
	if err != nil || merges.Total != 1 {
		t.Fatal(merges, err)
	}
	git("switch", "--orphan", "orphan")
	git("commit", "--allow-empty", "-m", "unrelated")
	orphan, err := s.CompareGitCommits(ctx, root, right, "HEAD", true)
	if err != nil || orphan.MergeBase != "" || orphan.Base != right || len(orphan.Entries) < 1 {
		t.Fatal(orphan, err)
	}
	excluded, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "exclude", Refs: []string{"refs/heads/orphan"}})
	if err != nil || slices.ContainsFunc(excluded.Items, func(i backend.WorkspaceCommit) bool { return i.Hash == orphan.Right }) {
		t.Fatal(excluded, err)
	}
}

func TestGraphLargeHistoryWindow(t *testing.T) {
	counts := []int{1000}
	if os.Getenv("WORK_GRAPH_STRESS") == "1" {
		counts = []int{10000, 100000}
	}
	for _, count := range counts {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			s, root, git, _ := testGitWorkspace(t)
			ctx := t.Context()
			target := git("rev-parse", "HEAD")
			var stream strings.Builder
			for i := 1; i < count; i++ {
				fmt.Fprintf(&stream, "commit refs/heads/main\ncommitter Test <test@example.invalid> %d +0000\ndata 5\n%05d\n", 1700000000+i, i)
				if i == 1 {
					stream.WriteString("from refs/heads/main^0\n")
				}
				stream.WriteString("\n")
			}
			if _, err := backend.GitWithInput(ctx, root, strings.NewReader(stream.String()), "fast-import", "--quiet"); err != nil {
				t.Fatal(err)
			}
			stream.Reset()
			runtime.GC()
			var mem runtime.MemStats
			runtime.ReadMemStats(&mem)
			startHeap := mem.HeapAlloc
			start := time.Now()
			first, err := s.GitHistory(ctx, root, backend.GitHistoryRequest{Mode: "head"})
			if err != nil {
				t.Fatal(err)
			}
			req := backend.GitHistoryRequest{Mode: "head", Token: first.Token}
			loc, err := s.LocateGitCommit(ctx, root, req, target)
			if err != nil || loc.Offset != count-1 {
				t.Fatal(loc, err)
			}
			req.Offset = loc.Offset - 24
			last, err := s.GitHistory(ctx, root, req)
			if err != nil || last.More || len(last.Items) != 25 || last.Items[24].Hash != target {
				t.Fatal(last, err)
			}
			elapsed := time.Since(start)
			start = time.Now()
			req.Offset = 50
			matches, err := s.SearchGitHistory(ctx, root, req, backend.GitSearchQuery{Text: "0"})
			if err != nil || len(matches.Items) != 50 || matches.Total < 100 {
				t.Fatal(matches.Total, err)
			}
			runtime.ReadMemStats(&mem)
			t.Logf("3 calls to last row %s, full search %s, Go heap %d KiB -> %d KiB", elapsed, time.Since(start), startHeap/1024, mem.HeapAlloc/1024)
		})
	}
}
