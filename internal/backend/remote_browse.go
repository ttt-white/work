package backend

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

type RemoteDirectoryEntry struct {
	Name      string `json:"name"`
	Path      string `json:"path"`
	Directory bool   `json:"directory"`
}
type RemoteDirectory struct {
	Path    string                 `json:"path"`
	Parent  string                 `json:"parent"`
	Roots   []RemoteDirectoryEntry `json:"roots"`
	Entries []RemoteDirectoryEntry `json:"entries"`
	Next    int                    `json:"next"`
}

// Only the authenticated remote router exposes this browser. A paired device
// already has the current account's terminal permission. No project allowlist,
// hidden-file filter or desktop file picker limits this explicit browsing.
func browseRemoteDirectory(ctx context.Context, path string, offset int) (RemoteDirectory, error) {
	out := RemoteDirectory{Roots: remoteRoots(), Entries: []RemoteDirectoryEntry{}, Next: -1}
	if offset < 0 || offset > 1_000_000 {
		return out, errors.New("目录分页参数无效")
	}
	if path == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return out, err
		}
		path = home
	}
	if !filepath.IsAbs(path) {
		return out, errors.New("请填写远程主机上的绝对路径")
	}
	path, err := CanonicalPath(path)
	if err != nil {
		return out, fmt.Errorf("无法访问远程路径：%w", err)
	}
	f, err := os.Open(path)
	if err != nil {
		return out, fmt.Errorf("远程账户无法读取此目录：%w", err)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return out, err
	}
	if !info.IsDir() {
		return out, errors.New("请选择远程目录；文件可在添加所在目录后打开")
	}
	out.Path = path
	out.Parent = filepath.Dir(path)
	for skip := 0; skip < offset; {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		count := min(offset-skip, 200)
		batch, e := f.ReadDir(count)
		skip += len(batch)
		if e != nil {
			if errors.Is(e, io.EOF) {
				return out, nil
			}
			return out, e
		}
	}
	entries, err := f.ReadDir(201)
	if err != nil && !errors.Is(err, io.EOF) {
		return out, err
	}
	if len(entries) > 200 {
		out.Next = offset + 200
		entries = entries[:200]
	}
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		full := filepath.Join(path, entry.Name())
		directory := entry.IsDir()
		if entry.Type()&os.ModeSymlink != 0 {
			if target, e := os.Stat(full); e == nil {
				directory = target.IsDir()
			}
		}
		out.Entries = append(out.Entries, RemoteDirectoryEntry{Name: entry.Name(), Path: full, Directory: directory})
	}
	slices.SortFunc(out.Entries, func(a, b RemoteDirectoryEntry) int {
		if a.Directory != b.Directory {
			if a.Directory {
				return -1
			}
			return 1
		}
		return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
	})
	return out, nil
}
func remoteRoots() []RemoteDirectoryEntry {
	roots := []RemoteDirectoryEntry{}
	if home, err := os.UserHomeDir(); err == nil {
		roots = append(roots, RemoteDirectoryEntry{Name: "用户目录", Path: home, Directory: true})
	}
	for _, path := range remoteVolumeRoots() {
		roots = append(roots, RemoteDirectoryEntry{Name: path, Path: path, Directory: true})
	}
	return roots
}
