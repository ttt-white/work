package backend_test

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func reviewedWorkspace(t *testing.T, s *backend.AppService, root string) backend.Workspace {
	t.Helper()
	w, err := s.Workspace(t.Context(), root)
	if err != nil || w.GitWarning != "" {
		t.Fatal(w.GitWarning, err)
	}
	return w
}

func stageEntries(w backend.Workspace, stage bool) []backend.GitStageEntry {
	var entries []backend.GitStageEntry
	for _, c := range w.Changes {
		if c.Staged != stage && c.Conflict == "" {
			entries = append(entries, backend.GitStageEntry{Path: c.Path, ReviewVersion: c.ReviewVersion})
		}
	}
	return entries
}

func TestStagedDiscardPreservesHiddenEdits(t *testing.T) {
	for _, flag := range []string{"assume-unchanged", "skip-worktree", "ignoreStat", "ordinary"} {
		t.Run(flag, func(t *testing.T) {
			s, root, run, write := testGitWorkspace(t)
			ctx := t.Context()
			name := "[file] with spaces.txt"
			write(name, "base")
			run("add", "-A")
			run("commit", "-m", "base")
			if flag == "ignoreStat" {
				run("config", "core.ignoreStat", "true")
			}
			write(name, "staged-A")
			run("add", "-A")
			if flag == "assume-unchanged" || flag == "skip-worktree" {
				run("update-index", "--"+flag, name)
			}
			write(name, "newer-B")
			w, err := s.Workspace(ctx, root)
			if err != nil || len(w.Changes) < 1 || !w.Changes[0].Staged {
				t.Fatal(w, err)
			}
			action := backend.GitChangeAction{Operation: "discard", Entries: w.Changes[:1]}
			v, err := s.ReviewGitChanges(ctx, root, action)
			if err != nil {
				t.Fatal(err)
			}
			_, err = backend.ApplyGitChanges(s, ctx, root, action, v, func(string) error { t.Fatal("unexpected trash"); return nil })
			if err != nil {
				t.Fatal(err)
			}
			if b, err := os.ReadFile(filepath.Join(root, name)); err != nil || string(b) != "newer-B" || run("show", ":"+name) != "base" {
				t.Fatal(string(b), err)
			}
		})
	}
}

func TestDiscardRechecksIndexFlagsAndKeepsSelectedRenames(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	write("one", "initial")
	write("old", "original")
	run("add", "-A")
	run("commit", "-m", "base")
	run("mv", "old", "new")
	write("one", "staged")
	run("add", "one")
	w, err := s.Workspace(ctx, root)
	if err != nil || len(w.Changes) != 2 {
		t.Fatal(w, err)
	}
	action := backend.GitChangeAction{Operation: "discard", Entries: w.Changes}
	review := func() string {
		v, err := s.ReviewGitChanges(ctx, root, action)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	apply := func(v string) error {
		_, err := backend.ApplyGitChanges(s, ctx, root, action, v, func(string) error { t.Fatal("unexpected trash"); return nil })
		return err
	}
	v := review()
	run("update-index", "--assume-unchanged", "new")
	if apply(v) == nil || run("show", ":one") != "staged" {
		t.Fatal("flag changed during confirmation")
	}
	write("new", "newer-B")
	if err := apply(review()); err != nil {
		t.Fatal(err)
	}
	for name, expected := range map[string]string{"new": "newer-B", "old": "original", "one": "initial"} {
		if data, err := os.ReadFile(filepath.Join(root, name)); err != nil || string(data) != expected {
			t.Fatal(name, string(data), err)
		}
	}
}

func TestUntrackedDiffReportsGitMode(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires POSIX execute bits")
	}
	s, root, run, write := testGitWorkspace(t)
	for _, tc := range []struct {
		name, trust, want string
		mode              os.FileMode
	}{{"tool.sh", "true", "100755", 0755}, {"plain", "true", "100644", 0644}, {"ignored.sh", "false", "100644", 0755}} {
		run("config", "core.filemode", tc.trust)
		write(tc.name, "contents\n")
		if err := os.Chmod(filepath.Join(root, tc.name), tc.mode); err != nil {
			t.Fatal(err)
		}
		d, err := s.ReadWorkspaceDiff(t.Context(), root, tc.name, false)
		if err != nil {
			t.Fatal(err)
		}
		run("add", tc.name)
		if !strings.Contains(d.Patch, "new file mode "+tc.want+"\n") || !strings.HasPrefix(run("ls-files", "--stage", "--", tc.name), tc.want+" ") {
			t.Fatal(tc.name, d.Patch)
		}
	}
}

func TestCommitRequiresReviewedBranchAndIndex(t *testing.T) {
	for _, change := range []string{"content", "late path", "mode", "same head", "detached", "moved head", "missing proof", "locked"} {
		t.Run(change, func(t *testing.T) {
			s, root, run, write := testGitWorkspace(t)
			write("a", "A\n")
			run("add", "a")
			w := reviewedWorkspace(t, s, root)
			if w.IndexVersion == "" {
				t.Fatal("no review version")
			}
			switch change {
			case "content":
				write("a", "B\n")
				run("add", "a")
			case "late path":
				write("late.txt", "unreviewed")
				run("add", "late.txt")
			case "mode":
				run("update-index", "--chmod=+x", "a")
			case "same head":
				run("switch", "dev")
			case "detached":
				run("switch", "--detach", "HEAD")
			case "moved head":
				run("commit", "--allow-empty", "--only", "-m", "unrelated")
			case "missing proof":
				w.IndexVersion = ""
			case "locked":
				write(".git/index.lock", "other writer")
			}
			head, index := run("rev-parse", "HEAD"), run("ls-files", "--stage")
			if _, err := s.CommitChanges(t.Context(), root, "unreviewed", w.IndexVersion); err == nil {
				t.Fatal("committed stale selection")
			}
			if run("rev-parse", "HEAD") != head || run("ls-files", "--stage") != index {
				t.Fatal("changed repo on rejection")
			}
			if change == "locked" {
				if data, _ := os.ReadFile(filepath.Join(root, ".git/index.lock")); string(data) != "other writer" {
					t.Fatal("foreign lock touched")
				}
			}
		})
	}
}

func TestStageUsesReviewedFiles(t *testing.T) {
	for _, change := range []string{"content", "chmod", "late path", "rename", "batch", "missing proof", "locked", "unstage", "branch", "path swap", "selected only"} {
		t.Run(change, func(t *testing.T) {
			s, root, run, write := testGitWorkspace(t)
			ctx := t.Context()
			write("a", "A\n")
			write("b", "B\n")
			stage := change != "unstage"
			if !stage {
				run("add", "a")
			}
			w := reviewedWorkspace(t, s, root)
			list := stageEntries(w, stage)
			d, err := s.ReadWorkspaceDiff(ctx, root, "a", !stage)
			if err != nil || d.ReviewVersion == "" || d.ReviewVersion != list[0].ReviewVersion {
				t.Fatal(d, err, list)
			}
			switch change {
			case "content":
				write("a", "C\n")
			case "chmod":
				if runtime.GOOS == "windows" {
					t.Skip("needs execute bit")
				}
				if err := os.Chmod(filepath.Join(root, "a"), 0700); err != nil {
					t.Fatal(err)
				}
			case "late path", "selected only":
				write("late.txt", "new")
			case "rename":
				if err := os.Rename(filepath.Join(root, "a"), filepath.Join(root, "new")); err != nil {
					t.Fatal(err)
				}
			case "batch":
				write("b", "C\n")
			case "missing proof":
				d.ReviewVersion = ""
			case "locked":
				write(".git/index.lock", "other writer")
			case "unstage":
				write("a", "C\n")
				run("add", "a")
			case "branch":
				run("switch", "dev")
			case "path swap":
				d.Path = "b"
			}
			before := run("ls-files", "--stage")
			switch change {
			case "late path":
				_, err = s.StageAllChanges(ctx, root, stage, list)
			case "batch":
				_, err = s.StageSelectedChanges(ctx, root, list, stage)
			case "selected only":
				if _, err = s.StageSelectedChanges(ctx, root, list, stage); err != nil || run("diff", "--cached", "--name-only") != "a\nb" {
					t.Fatal(err)
				}
				return
			default:
				_, err = s.StageChange(ctx, root, d.Path, stage, d.ReviewVersion)
			}
			if err == nil || run("ls-files", "--stage") != before {
				t.Fatal("stale or partial write", err)
			}
		})
	}
}

func TestReviewedFirstCommitAndDetachedCommit(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	run("switch", "--orphan", "fresh")
	for _, detached := range []bool{false, true} {
		if detached {
			run("switch", "--detach", "HEAD")
		}
		write("a", map[bool]string{false: "first", true: "second"}[detached])
		run("add", "a")
		w := reviewedWorkspace(t, s, root)
		if w.Detached != detached || w.IndexVersion == "" {
			t.Fatal(w)
		}
		write("a", "keep me")
		if _, err := s.CommitChanges(t.Context(), root, "reviewed", w.IndexVersion); err != nil {
			t.Fatal(err)
		}
		if run("show", "HEAD:a") == "keep me" || run("diff", "--name-only") != "a" {
			t.Fatal("worktree edits leaked into commit")
		}
	}
}

func TestReviewedStageHonorsModeConfigAndIndexPermissions(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires POSIX modes")
	}
	s, root, run, write := testGitWorkspace(t)
	write("task.sh", "echo hello")
	if err := os.Chmod(filepath.Join(root, "task.sh"), 0755); err != nil {
		t.Fatal(err)
	}
	index := filepath.Join(root, ".git", "index")
	if err := os.Chmod(index, 0600); err != nil {
		t.Fatal(err)
	}
	run("config", "core.filemode", "true")
	d, err := s.ReadWorkspaceDiff(t.Context(), root, "task.sh", false)
	if err != nil {
		t.Fatal(err)
	}
	run("config", "core.filemode", "false")
	if _, err := s.StageChange(t.Context(), root, "task.sh", true, d.ReviewVersion); err == nil || run("diff", "--cached", "--name-only") != "" {
		t.Fatal("reviewed executable staged as non-executable")
	}
	entries := stageEntries(reviewedWorkspace(t, s, root), true)
	if _, err := s.StageAllChanges(t.Context(), root, true, entries); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Stat(index); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("index permissions changed", info, err)
	}
	if !strings.HasPrefix(run("ls-files", "--stage", "task.sh"), "100644 ") {
		t.Fatal("mode did not follow refreshed preview")
	}
}

func TestReviewedBatchRacyClean(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	run("config", "core.trustctime", "false")
	run("config", "core.checkstat", "minimal")
	stamp := time.Unix(time.Now().Unix()-60, 0)
	setTime := func(name string) {
		if err := os.Chtimes(filepath.Join(root, name), stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	batch := func(content string) {
		for i := range 67 {
			name := fmt.Sprintf("same-%02d.txt", i)
			write(name, content)
			setTime(name)
		}
	}
	batch("before")
	run("add", "-A")
	run("commit", "-m", "base")
	setTime(".git/index")
	batch("edited")
	entries := stageEntries(reviewedWorkspace(t, s, root), true)
	if len(entries) != 67 {
		t.Fatalf("wanted 67 edits, got %d", len(entries))
	}
	write("late.txt", "outside batch")
	w, err := s.StageSelectedChanges(t.Context(), root, entries, true)
	if err != nil {
		t.Fatal(err)
	}
	staged := stageEntries(w, false)
	if len(staged) != 67 || len(stageEntries(w, true)) != 1 || run("ls-files", "late.txt") != "" || run("show", ":same-66.txt") != "edited" {
		t.Fatalf("incomplete batch: %d", len(staged))
	}
	if _, err = s.StageSelectedChanges(t.Context(), root, staged, false); err != nil {
		t.Fatal(err)
	}
	if run("diff", "--cached", "--name-only") != "" {
		t.Fatal("still staged")
	}
	for i := range 67 {
		if b, err := os.ReadFile(filepath.Join(root, fmt.Sprintf("same-%02d.txt", i))); err != nil || string(b) != "edited" {
			t.Fatal(i, string(b), err)
		}
	}
}

func TestReviewedIntentAndRestoreToHEAD(t *testing.T) {
	s, root, run, write := testGitWorkspace(t)
	ctx := t.Context()
	write("initial", "base")
	write("old", "rename me")
	write("gone", "remove me")
	run("add", "-A")
	run("commit", "-m", "base")
	write("initial", "partial")
	run("add", "initial")
	write("initial", "base")
	run("mv", "old", "new")
	write("empty", "")
	run("add", "-N", "empty")
	if err := os.Remove(filepath.Join(root, "gone")); err != nil {
		t.Fatal(err)
	}
	changes := stageEntries(reviewedWorkspace(t, s, root), true)
	if len(changes) != 3 {
		t.Fatal(changes)
	}
	staged, err := s.StageSelectedChanges(ctx, root, changes, true)
	if err != nil || len(stageEntries(staged, true)) != 0 || run("show", ":initial") != "base" || run("ls-files", "empty") != "empty" {
		t.Fatal(staged.Changes, err)
	}
	restored, err := s.StageSelectedChanges(ctx, root, stageEntries(staged, false), false)
	if err != nil || len(stageEntries(restored, false)) != 0 || run("diff", "--cached", "--name-only") != "" {
		t.Fatal(restored.Changes, err)
	}
	if data, err := os.ReadFile(filepath.Join(root, "new")); err != nil || string(data) != "rename me" {
		t.Fatal(err)
	}
}
