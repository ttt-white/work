package backend

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

var errReviewChanged = errors.New("工作区、分支或文件内容已变化，请刷新后重新核对更改")

// The same proof travels with either a change list row or a loaded patch.
// It is never minted in response to a write request.
type GitStageEntry struct {
	Path          string `json:"path"`
	ReviewVersion string `json:"reviewVersion"`
}

func changeVersion(ctx context.Context, root *os.Root, index string, change FileChange) (string, error) {
	if index == "" || ctx.Err() != nil {
		return "", errReviewChanged
	}
	name, err := validateRelativeGitPath(change.Path)
	if err != nil {
		return "", err
	}
	h := sha256.New()
	fmt.Fprintf(h, "%s %q %q %t %q\n", index, name, change.OldPath, change.Staged, change.Status)
	// Unstaging reviews the index only. Edits made on disk must remain untouched.
	if !change.Staged {
		info, err := root.Lstat(name)
		switch {
		case errors.Is(err, os.ErrNotExist):
			if change.Status != "deleted" {
				return "", errReviewChanged
			}
		case err != nil:
			return "", err
		case info.Mode().IsRegular():
			f, err := root.Open(name)
			if err != nil {
				return "", err
			}
			defer f.Close()
			opened, err := f.Stat()
			if err != nil || !os.SameFile(info, opened) {
				return "", errReviewChanged
			}
			fmt.Fprintf(h, "%d %d\n", info.Mode(), info.Size())
			if change.Status == "untracked" && info.Mode()&0100 != 0 {
				// A core.fileMode change can alter what Git stages without touching the file.
				mode := newFileMode(ctx, root.Name(), name)
				if mode == "" {
					return "", errReviewChanged
				}
				fmt.Fprintln(h, mode)
			}
			written, err := io.Copy(h, io.LimitReader(contextFileReader{ctx, f}, info.Size()+1))
			if err != nil || written != info.Size() {
				return "", errReviewChanged
			}
			after, err := f.Stat()
			if err != nil || after.Size() != info.Size() || after.Mode() != info.Mode() || !after.ModTime().Equal(info.ModTime()) {
				return "", errReviewChanged
			}
		case info.Mode()&os.ModeSymlink != 0:
			target, err := root.Readlink(name)
			if err != nil {
				return "", err
			}
			fmt.Fprintf(h, "link %q", target)
		case info.IsDir():
			// Never let a path that became a directory expand to unrelated files.
			if _, err := root.Lstat(filepath.Join(name, ".git")); err != nil {
				return "", errReviewChanged
			}
			oid, err := Git(ctx, filepath.Join(root.Name(), name), "rev-parse", "--verify", "HEAD")
			if err != nil {
				return "", errReviewChanged
			}
			fmt.Fprintf(h, "gitlink %s", oid)
		default:
			return "", errReviewChanged
		}
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func workspaceReview(ctx context.Context, w *Workspace) {
	if len(w.Changes) == 0 {
		return
	}
	index, err := stagedMessageVersion(ctx, w.Path, w)
	if err != nil {
		w.GitWarning = "无法核对 Git 索引，请刷新后重试"
		return
	}
	// Reject an index/status race instead of associating an earlier file list
	// with a new commit proof.
	if current, err := WorkspaceChanges(ctx, w.Path); err != nil || !slices.Equal(current, w.Changes) {
		w.GitWarning = errReviewChanged.Error()
		return
	}
	root, err := os.OpenRoot(w.Path)
	if err != nil {
		w.GitWarning = errReviewChanged.Error()
		return
	}
	defer root.Close()
	for i, c := range w.Changes {
		if c.Staged || c.Conflict != "" {
			w.IndexVersion = index
		}
		if c.Conflict == "" {
			w.Changes[i].ReviewVersion, _ = changeVersion(ctx, root, index, c)
		}
	}
}

func diffVersion(ctx context.Context, path string, change FileChange) (string, error) {
	index, err := StagedMessageVersion(ctx, path)
	if err != nil {
		return "", err
	}
	root, err := os.OpenRoot(path)
	if err != nil {
		return "", err
	}
	defer root.Close()
	return changeVersion(ctx, root, index, change)
}

// Use Git's own lock name so an external add/checkout cannot swap the index
// after verification. Git writes to the private copy, then a single rename
// publishes a successful stage. A plain commit advances HEAD via git commit
// (including signing) and never needs to replace the original index.
func withReviewedIndex(ctx context.Context, path string, publish bool, apply func(string) error) error {
	name, err := Git(ctx, path, "rev-parse", "--git-path", "index")
	if err != nil || name == "" {
		return errReviewChanged
	}
	if !filepath.IsAbs(name) {
		name = filepath.Join(path, name)
	}
	lock := name + ".lock"
	tmp, err := os.OpenFile(lock, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0666)
	if err != nil {
		return errors.New("暂存区正在使用或不可写，请稍后重试")
	}
	// Do not remove the next writer's lock after a successful rename.
	defer func() {
		if lock != "" {
			_ = os.Remove(lock)
		}
	}()
	var originalMode os.FileMode
	var originalTime time.Time
	f, openErr := os.Open(name)
	if openErr == nil {
		info, statErr := f.Stat()
		if statErr != nil || !info.Mode().IsRegular() {
			err = errReviewChanged
		} else {
			originalMode = info.Mode().Perm()
			originalTime = info.ModTime()
			err = tmp.Chmod(originalMode)
			if err == nil {
				_, err = io.Copy(tmp, contextFileReader{ctx, f})
			}
		}
		_ = f.Close()
	} else if !errors.Is(openErr, os.ErrNotExist) {
		err = openErr
	}
	if closeErr := tmp.Close(); err != nil || closeErr != nil {
		return errReviewChanged
	}
	if openErr == nil {
		// Git uses the index mtime as its racy-clean boundary. A newer copy
		// can hide same-size edits whose stat fields still match the index.
		if err := os.Chtimes(lock, originalTime, originalTime); err != nil {
			return errReviewChanged
		}
	} else {
		if err := runWithIndex(ctx, path, lock, "read-tree", "--empty"); err != nil {
			return errReviewChanged
		}
	}
	if err := apply(lock); err != nil {
		return err
	}
	if publish {
		if err := ctx.Err(); err != nil {
			return err
		}
		if openErr == nil {
			if err := os.Chmod(lock, originalMode); err != nil {
				return errReviewChanged
			}
		}
		if err := os.Rename(lock, name); err != nil {
			return errors.New("无法写入暂存区，请刷新后重试")
		}
		lock = ""
	}
	return nil
}

func runWithIndex(ctx context.Context, path, index string, args ...string) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := workspaceGitCommand(ctx, path, args...)
	if index != "" {
		cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+index)
	}
	_, err := cmd.Output()
	return err
}

// Compare blob IDs and modes, not status counts. A partially staged file
// may legitimately return to HEAD, and a rename has two index entries.
func reviewedEntries(ctx context.Context, path, index string, paths []string) (map[string]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := workspaceGitCommand(ctx, path, append([]string{"--literal-pathspecs", "ls-files", "--stage", "-z", "--"}, paths...)...)
	cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+index)
	out, err := cmd.Output()
	if err != nil {
		return nil, errReviewChanged
	}
	entries := make(map[string]string, len(paths))
	for line := range strings.SplitSeq(string(out), "\x00") {
		if line == "" {
			continue
		}
		value, name, ok := strings.Cut(line, "\t")
		if !ok || !strings.HasSuffix(value, " 0") {
			return nil, errReviewChanged
		}
		entries[name] = value
	}
	return entries, nil
}

func verifyReviewedIndex(ctx context.Context, path, index string, paths []string, before map[string]string, stage bool) error {
	after, err := reviewedEntries(ctx, path, index, paths)
	if err != nil {
		return err
	}
	for _, name := range paths {
		if before[name] == after[name] {
			return errReviewChanged
		}
	}
	args := []string{"--literal-pathspecs", "diff", "--quiet", "--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty"}
	if !stage {
		args = append(args, "--cached")
	}
	if err := runWithIndex(ctx, path, index, append(append(args, "--"), paths...)...); err != nil {
		return errReviewChanged
	}
	return nil
}
