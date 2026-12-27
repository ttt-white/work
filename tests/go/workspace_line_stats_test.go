package backend_test

import (
	"context"
	"reflect"
	"testing"
)

func TestDeferredLineStatsMatchWorkspace(t *testing.T) {
	s, root, git, write := testGitWorkspace(t)
	write("tracked.txt", "before\n")
	git("add", "-A")
	git("commit", "-m", "fixture")
	write("tracked.txt", "after\nstaged\n")
	git("add", "tracked.txt")
	write("tracked.txt", "changed\n")
	write("new.txt", "1\n2\n3")
	write("binary.bin", "\x00\x01")
	full, err := s.Workspace(t.Context(), root)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := s.WorkspaceChangeStats(t.Context(), root, full.Branch, full.Detached)
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) < 4 || full.LineStatsPending {
		t.Fatal(full)
	}
	for i, change := range full.Changes {
		change.ReviewVersion = ""
		if !reflect.DeepEqual(rows[i], change) {
			t.Fatal(rows[i], change)
		}
		if change.Path == "new.txt" && change.Added != 3 {
			t.Fatal(change)
		}
	}
	for _, params := range [][2]string{{t.TempDir(), full.Branch}, {root, "other"}} {
		if _, err := s.WorkspaceChangeStats(t.Context(), params[0], params[1], false); err == nil {
			t.Fatal("stale selection")
		}
	}
	ctx, stop := context.WithCancel(t.Context())
	stop()
	if _, err := s.WorkspaceChangeStats(ctx, root, full.Branch, false); err == nil {
		t.Fatal("canceled read")
	}
}
