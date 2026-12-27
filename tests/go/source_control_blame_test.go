package backend_test

import "testing"

func TestEditorBlamePinnedLiteralFile(t *testing.T) {
	s, root, git, write := testGitWorkspace(t)
	ctx := t.Context()
	name := "[a] 中文.txt"
	write(name, "一\n二\n三\n四\n")
	write("a 中文.txt", "其他文件")
	write("bin.dat", "\x00")
	git("add", "-A")
	git("commit", "-m", "原始行")
	old := git("rev-parse", "HEAD")
	base := "一\n新行\n三\n四\n"
	write(name, base)
	git("add", "-A")
	git("commit", "--author=作者 <author@example.invalid>", "-m", "修改第二行")
	head := git("rev-parse", "HEAD")
	write(name, "独立的暂存内容")
	git("add", "-A")
	write(name, "独立的未暂存内容")
	b, err := s.ReadEditorBlame(ctx, root, name)
	if err != nil || b.Text != base || len(b.Lines) != 4 || len(b.Commits) != 2 {
		t.Fatalf("%+v %v", b, err)
	}
	for i, want := range []string{old, head, old, old} {
		if got := b.Commits[b.Lines[i]]; got.Hash != want || got.Time == 0 || (i == 1 && (got.Author != "作者" || got.Email != "author@example.invalid" || got.Subject != "修改第二行")) {
			t.Fatalf("%d: %+v", i, got)
		}
	}
	write("new.txt", "new")
	if untracked, err := s.ReadEditorBlame(ctx, root, "new.txt"); err != nil || len(untracked.Lines) > 0 {
		t.Fatal(untracked, err)
	}
	for _, p := range []string{"../sibling", "bin.dat", ".git/config", "/tmp/other"} {
		if _, err := s.ReadEditorBlame(ctx, root, p); err == nil {
			t.Error(p)
		}
	}
	if _, err := s.ReadEditorBlame(ctx, t.TempDir(), name); err == nil {
		t.Fatal("unregistered folder")
	}
}
