package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func rewindFixture(t *testing.T) (*AppService, WorkspaceFileScope) {
	t.Helper()
	path := t.TempDir()
	return &AppService{Projects: &ProjectStore{Current: path, Paths: []string{path}}}, WorkspaceFileScope{Path: path}
}

func rewindWrite(t *testing.T, path, name, value string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(path, name), []byte(value), 0600); err != nil {
		t.Fatal(err)
	}
}

func rewindRead(t *testing.T, path, name, want string) {
	t.Helper()
	if data, err := os.ReadFile(filepath.Join(path, name)); err != nil || string(data) != want {
		t.Fatalf("%s=%q wanted %q: %v", name, data, want, err)
	}
}

func editTurn(t *testing.T, s *AppService, scope WorkspaceFileScope, id, prev string, edit func(context.Context)) {
	t.Helper()
	capture := s.Projects.startChatCheckpoint(t.Context(), TurnRequest{Path: scope.Path, Branch: scope.Branch, TabID: "chat", MessageID: id, PreviousMessageID: prev}, scope.Detached)
	if capture == nil {
		t.Fatal("no checkpoint")
	}
	defer capture.finish()
	edit(context.WithValue(t.Context(), remoteChangeKey{}, capture))
}

func TestChatRewindPreservesWorktreeAndIndex(t *testing.T) {
	s, scope := rewindFixture(t)
	project := scope.Path
	git := func(args ...string) string {
		t.Helper()
		v, err := Git(t.Context(), project, args...)
		if err != nil {
			t.Fatal(args, err)
		}
		return v
	}
	git("init", "-b", "main")
	scope.Branch = "main"
	rewindWrite(t, project, "base.txt", "staged")
	git("add", "base.txt")
	rewindWrite(t, project, "base.txt", "original\r\n")
	rewindWrite(t, project, "gone.txt", "")
	editTurn(t, s, scope, "first", "", func(ctx context.Context) {
		rewindWrite(t, project, "base.txt", "intermediate")
		recordCodexChange(ctx, "change1", filepath.Join(project, "base.txt"), "modified", "")
		rewindWrite(t, project, "new.txt", "agent")
		recordCodexChange(ctx, "change1", "new.txt", "added", "")
		rewindWrite(t, project, "unrelated.txt", "not reported")
		if err := os.Remove(filepath.Join(project, "gone.txt")); err != nil {
			t.Fatal(err)
		}
		recordCodexChange(ctx, "change1", "gone.txt", "deleted", "")
	})
	editTurn(t, s, scope, "second", "first", func(ctx context.Context) {
		rewindWrite(t, project, "base.txt", "newest")
		recordRemoteChange(ctx, "change2", "base.txt", "modified", "")
	})
	ids := []string{"first", "second"}
	plan, err := s.PreviewChatRewind(t.Context(), scope, "chat", ids)
	if err != nil || !slices.Equal(plan.Files, []ChatRewindFile{{"base.txt", "还原内容"}, {"gone.txt", "恢复已删文件"}, {"new.txt", "移除新增文件"}}) {
		t.Fatal(plan, err)
	}
	// A single stale file cancels the entire batch before any publication.
	rewindWrite(t, project, "new.txt", "external")
	if err := s.RestoreChatFiles(t.Context(), scope, "chat", ids, plan.Version); err == nil {
		t.Fatal("overwriting an external edit")
	}
	rewindRead(t, project, "base.txt", "newest")
	rewindRead(t, project, "new.txt", "external")
	if _, err := os.Stat(filepath.Join(project, "gone.txt")); !os.IsNotExist(err) {
		t.Fatal("partial restore", err)
	}
	rewindWrite(t, project, "new.txt", "agent")
	if err := s.RestoreChatFiles(t.Context(), scope, "chat", ids, plan.Version); err != nil {
		t.Fatal(err)
	}
	rewindRead(t, project, "base.txt", "original\r\n")
	rewindRead(t, project, "gone.txt", "")
	rewindRead(t, project, "unrelated.txt", "not reported")
	if _, err := os.Stat(filepath.Join(project, "new.txt")); !os.IsNotExist(err) {
		t.Fatal("created file was not removed", err)
	}
	if git("show", ":base.txt") != "staged" {
		t.Fatal("changed index")
	}
	if err := s.RestoreChatFiles(t.Context(), scope, "chat", ids, plan.Version); !errors.Is(err, errRewindUnavailable) {
		t.Fatal("replayed consumed receipt", err)
	}
}

func TestChatRewindRejectsStaleTurns(t *testing.T) {
	s, scope := rewindFixture(t)
	write := func(value string) { rewindWrite(t, scope.Path, "story.txt", value) }
	turn := func(id, prev, text string) {
		editTurn(t, s, scope, id, prev, func(ctx context.Context) { write(text); recordRemoteChange(ctx, id, "story.txt", "modified", "") })
	}
	write("before")
	turn("m1", "", "agent")
	write("manual edit")
	turn("m2", "m1", "second")
	for _, ids := range [][]string{{"m1", "m2"}, {"missing", "m2"}, {"m2", "m1"}, {"m2", "m2"}} {
		if _, err := s.PreviewChatRewind(t.Context(), scope, "chat", ids); err == nil {
			t.Fatal("accepted unsafe chain", ids)
		}
	}
	ids := []string{"m2"}
	preview, err := s.PreviewChatRewind(t.Context(), scope, "chat", ids)
	if err != nil {
		t.Fatal(err)
	}
	for _, x := range []struct {
		ctx          context.Context
		tab, version string
	}{
		{context.WithValue(t.Context(), executionCallerKey{}, executionCaller{window: 14}), "chat", preview.Version},
		{t.Context(), "other", preview.Version}, {t.Context(), "chat", "other"},
	} {
		if err := s.RestoreChatFiles(x.ctx, scope, x.tab, ids, x.version); err == nil {
			t.Fatal("accepted foreign receipt")
		}
	}
	s.Projects.Turns = map[string]int{scope.Path: 1}
	if err := s.RestoreChatFiles(t.Context(), scope, "chat", ids, preview.Version); err == nil {
		t.Fatal("restored while busy")
	}
	s.Projects.Turns = nil
	rewindRead(t, scope.Path, "story.txt", "second")
	if err := s.RestoreChatFiles(t.Context(), scope, "chat", ids, preview.Version); err != nil {
		t.Fatal(err)
	}
	rewindRead(t, scope.Path, "story.txt", "manual edit")
}

func TestChatRewindRefusesUnknownFiles(t *testing.T) {
	for _, name := range []string{"../outside", ".git/config", "binary", "link"} {
		t.Run(name, func(t *testing.T) {
			s, scope := rewindFixture(t)
			rewindWrite(t, scope.Path, "text", "original")
			rewindWrite(t, scope.Path, "binary", "a\x00b")
			if name == "link" {
				if runtime.GOOS == "windows" {
					t.Skip("symlink requires privileges")
				}
				if err := os.Symlink("text", filepath.Join(scope.Path, name)); err != nil {
					t.Fatal(err)
				}
			}
			editTurn(t, s, scope, "m", "", func(ctx context.Context) {
				rewindWrite(t, scope.Path, "text", "after")
				recordRemoteChange(ctx, "call", "text", "modified", "")
				recordRemoteChange(ctx, "call", name, "added", "")
			})
			if _, err := s.PreviewChatRewind(t.Context(), scope, "chat", []string{"m"}); !errors.Is(err, errRewindUnavailable) {
				t.Fatal("unsafe partial restore allowed", err)
			}
		})
	}
}

func TestChatRewindDiscardsOverlappingSnapshots(t *testing.T) {
	s, scope := rewindFixture(t)
	rewindWrite(t, scope.Path, "text", "original")
	p := s.Projects
	first := TurnRequest{Path: scope.Path, TabID: "chat", MessageID: "first"}
	finish, err := p.beginTurn(t.Context(), first, nil)
	if err != nil {
		t.Fatal(err)
	}
	editTurn(t, s, scope, "first", "", func(ctx context.Context) {
		second := TurnRequest{Path: scope.Path, TabID: "other", MessageID: "second"}
		done, e := p.beginTurn(t.Context(), second, nil)
		if e != nil {
			t.Fatal(e)
		}
		if capture := p.startChatCheckpoint(ctx, second, false); capture != nil {
			t.Fatal("concurrent turn obtained checkpoint")
		}
		rewindWrite(t, scope.Path, "text", "other editor")
		done(true)
		recordRemoteChange(ctx, "one", "text", "modified", "")
	})
	finish(true)
	if _, err := s.PreviewChatRewind(t.Context(), scope, "chat", []string{"first"}); !errors.Is(err, errRewindUnavailable) {
		t.Fatal("concurrent edit offered for undo", err)
	}
}

func TestChatRewindRollbackLateConflict(t *testing.T) {
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	rewindWrite(t, dir, "first", "changed")
	rewindWrite(t, dir, "second", "manual edit")
	after, err := readRewindText(root, "first")
	if err != nil {
		t.Fatal(err)
	}
	edit := rewindEdit{rewindText{"original", after.mode, true}, after}
	err = restoreChatEdits(root, []ChatRewindFile{{Path: "first"}, {Path: "second"}}, map[string]rewindEdit{"first": edit, "second": edit})
	if err == nil || !strings.Contains(err.Error(), "second") {
		t.Fatal(err)
	}
	rewindRead(t, dir, "first", "changed")
	rewindRead(t, dir, "second", "manual edit")
	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 2 {
		t.Fatal(entries, err)
	}
}
