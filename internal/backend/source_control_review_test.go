package backend

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestReviewedIndexRejectsPartialSuccess(t *testing.T) {
	ctx, root := t.Context(), t.TempDir()
	if _, err := Git(ctx, root, "init"); err != nil {
		t.Fatal(err)
	}
	paths := []string{"left", "[right]"}
	for _, name := range paths {
		if err := os.WriteFile(filepath.Join(root, name), []byte("before"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := updateGitIndex(ctx, root, paths, true); err != nil {
		t.Fatal(err)
	}
	index := filepath.Join(root, ".git", "index")
	before, err := os.ReadFile(index)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range paths {
		if err := os.WriteFile(filepath.Join(root, name), []byte("after"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	for _, stage := range []bool{true, false} {
		err = withReviewedIndex(ctx, root, true, func(private string) error {
			entries, err := reviewedEntries(ctx, root, private, paths)
			if err != nil {
				t.Fatal(err)
			}
			// Simulate Git returning success while only processing one path.
			if err := updateGitIndexAt(ctx, root, private, paths[:1], stage); err != nil {
				t.Fatal(err)
			}
			return verifyReviewedIndex(ctx, root, private, paths, entries, stage)
		})
		if !errors.Is(err, errReviewChanged) {
			t.Fatalf("partial index accepted: stage=%t, err=%v", stage, err)
		}
		if got, err := os.ReadFile(index); err != nil || !bytes.Equal(before, got) {
			t.Fatal("a partial index was published", err)
		}
		if _, err := os.Stat(index + ".lock"); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("index lock leaked", err)
		}
	}
}
