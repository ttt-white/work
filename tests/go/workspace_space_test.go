package backend_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"ttjl/work/internal/backend"
)

func TestWorkspaceSpaceScopeAndCancellation(t *testing.T) {
	dir := t.TempDir()
	sub := filepath.Join(dir, "src")
	if err := os.Mkdir(sub, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sub, "hello"), []byte("hello"), 0600); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "large"), make([]byte, 8<<20), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "linked")); err != nil {
		t.Skip(err)
	}
	svc := backend.AppService{Projects: &backend.ProjectStore{Paths: []string{dir}}}
	if _, err := svc.InspectWorkspaceSpace(t.Context(), outside, "", true); err == nil {
		t.Fatal("unregistered path")
	}
	if _, err := svc.InspectWorkspaceSpace(t.Context(), dir, "invalid", true); err == nil {
		t.Fatal("unknown worktree")
	}
	row, err := svc.InspectWorkspaceSpace(t.Context(), dir, "", true)
	if err != nil || row.Bytes >= 8<<20 || row.Partial || row.Files != 3 || len(row.Items) != 2 {
		t.Fatalf("%+v %v", row, err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := svc.InspectWorkspaceSpace(ctx, dir, "", true); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}
