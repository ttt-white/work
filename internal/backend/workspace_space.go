package backend

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

type WorkspaceSpaceItem struct {
	Name      string `json:"name"`
	Bytes     int64  `json:"bytes"`
	Directory bool   `json:"directory"`
}
type WorkspaceSpace struct {
	Life       *WorktreeLife        `json:"life,omitempty"`
	Path       string               `json:"path"`
	Bytes      int64                `json:"bytes"`
	Files      int                  `json:"files"`
	Partial    bool                 `json:"partial"`
	Items      []WorkspaceSpaceItem `json:"items"`
	LastCommit int64                `json:"lastCommit"`
	Merged     bool                 `json:"merged"`
}

// Resolve a checkout from the registered repository, never from a caller's
// absolute worktree path. Run only on demand and respect cancellation per page.
func (s *AppService) InspectWorkspaceSpace(ctx context.Context, repository, worktreeID string, measure bool) (WorkspaceSpace, error) {
	var row WorkspaceSpace
	p := s.Projects
	p.Mu.Lock()
	registered := slices.Contains(p.Paths, repository)
	p.Mu.Unlock()
	if !registered {
		return row, errors.New("工作区已不可用，请刷新后重试")
	}
	path, err := CanonicalPath(repository)
	if err != nil {
		return row, err
	}
	if worktreeID != "" {
		board, err := readWorktreeDetails(s, ctx, repository, worktreeID, !measure)
		if err != nil || len(board.Worktrees) != 1 {
			return row, errors.New("工作树已变化，请刷新后重试")
		}
		tree := board.Worktrees[0]
		if !tree.Primary && !measure {
			life := s.worktreeLife(ctx, tree)
			row.Life = &life
		}
		path = tree.Path
		if !tree.Primary && path != board.RootPath {
			if head, err := Git(ctx, board.RootPath, "rev-parse", "--verify", "HEAD"); err == nil && head != "" {
				_, err = Git(ctx, path, "merge-base", "--is-ancestor", "HEAD", head)
				row.Merged = err == nil
			}
		}
		if stamp, err := Git(ctx, path, "log", "-1", "--format=%ct"); err == nil {
			v, _ := strconv.ParseInt(strings.TrimSpace(stamp), 10, 64)
			row.LastCommit = v * 1000
		}
	}
	row.Path = path
	row.Items = []WorkspaceSpaceItem{}
	if !measure {
		return row, ctx.Err()
	}
	lookup, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	err = row.scan(lookup)
	if errors.Is(err, context.DeadlineExceeded) {
		return row, errors.New("工作区扫描超时，请重试")
	}
	return row, err
}

const workspaceEntryLimit = 1_000_000

func (r *WorkspaceSpace) scan(ctx context.Context) error {
	root, err := os.OpenRoot(r.Path)
	if err != nil {
		return errors.New("无法打开工作区目录")
	}
	defer root.Close()
	var read func(string, int, *WorkspaceSpaceItem) error
	read = func(dir string, depth int, parent *WorkspaceSpaceItem) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if depth > 128 || r.Files >= workspaceEntryLimit {
			r.Partial = true
			return nil
		}
		file, err := root.Open(dir)
		if err != nil {
			if depth == 0 {
				return err
			}
			r.Partial = true
			return nil
		}
		defer file.Close()
		for {
			entries, readErr := file.ReadDir(256)
			for _, entry := range entries {
				if err := ctx.Err(); err != nil {
					return err
				}
				if r.Files >= workspaceEntryLimit {
					r.Partial = true
					return nil
				}
				r.Files++
				path := filepath.Join(dir, entry.Name())
				info, err := root.Lstat(path)
				if err != nil {
					r.Partial = true
					continue
				}
				size := workspaceEntryBytes(info)
				r.Bytes += size
				item := parent
				if item == nil {
					item = &WorkspaceSpaceItem{Name: entry.Name(), Directory: info.IsDir()}
				}
				item.Bytes += size
				if info.IsDir() && info.Mode()&os.ModeSymlink == 0 {
					if err := read(path, depth+1, item); err != nil {
						return err
					}
				}
				if parent == nil {
					r.Items = append(r.Items, *item)
					if len(r.Items) == 256 {
						r.retainLargest(96)
					}
				}
			}
			if readErr != nil {
				if readErr != io.EOF {
					r.Partial = true
				}
				return nil
			}
		}
	}
	if err := read(".", 0, nil); err != nil {
		return err
	}
	r.retainLargest(80)
	return nil
}
func (r *WorkspaceSpace) retainLargest(limit int) {
	slices.SortFunc(r.Items, func(a, b WorkspaceSpaceItem) int {
		if a.Bytes > b.Bytes {
			return -1
		}
		if a.Bytes < b.Bytes {
			return 1
		}
		return strings.Compare(a.Name, b.Name)
	})
	if len(r.Items) > limit {
		r.Items = r.Items[:limit]
	}
}
