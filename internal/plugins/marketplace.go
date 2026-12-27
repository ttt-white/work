package plugins

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
)

const maxPreviewSize = 5 << 20
const maxPreviewCache = 96 << 20

func matchesImage(b []byte, img Image) bool {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:]) == img.SHA256
}

// Only a catalog pin can address the cache. Check the bytes on every read,
// including offline reads. A corrupt or evicted file is just a cache miss.
func CachedPreview(ctx context.Context, root string, s Source, img Image) (string, error) {
	if !safePath(img.Path) || !digestPattern.MatchString(img.SHA256) || !commitPattern.MatchString(s.Commit) || s.validateGit() != nil {
		return "", errors.New("缺少固定截图摘要")
	}
	if b := readPreview(root, img); b != nil {
		return imageURL(img.Path, b, false)
	}
	b, err := githubFile(ctx, s, img.Path, maxPreviewSize)
	if err != nil {
		return "", err
	}
	if !matchesImage(b, img) {
		return "", errors.New("截图校验失败")
	}
	url, err := imageURL(img.Path, b, false)
	if err == nil && root != "" {
		cachePreview(root, img.SHA256, b)
	}
	return url, err
}
func readPreview(root string, img Image) []byte {
	if root == "" || !digestPattern.MatchString(img.SHA256) {
		return nil
	}
	info, err := os.Lstat(root)
	if err != nil || !info.IsDir() {
		return nil
	}
	dir, err := os.OpenRoot(root)
	if err != nil {
		return nil
	}
	defer dir.Close()
	stat, err := dir.Lstat(img.SHA256)
	if err != nil || !stat.Mode().IsRegular() || stat.Size() > maxPreviewSize {
		return nil
	}
	f, err := dir.Open(img.SHA256)
	if err != nil {
		return nil
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, maxPreviewSize+1))
	if err != nil || len(b) > maxPreviewSize || !matchesImage(b, img) {
		return nil
	}
	return b
}
func cachePreview(root, digest string, b []byte) {
	if root == "" || !digestPattern.MatchString(digest) || len(b) > maxPreviewSize || os.MkdirAll(root, 0700) != nil {
		return
	}
	path := filepath.Join(root, digest)
	if info, err := os.Lstat(root); err != nil || !info.IsDir() {
		return
	}
	file, e := os.CreateTemp(root, ".preview-*")
	if e != nil {
		return
	}
	defer os.Remove(file.Name())
	_, e = file.Write(b)
	if file.Close() != nil || e != nil {
		return
	}
	if os.Rename(file.Name(), path) != nil {
		return
	}
	prunePreviews(root, maxPreviewCache)
}

// Only evict regular files owned by this content-addressed cache.
func prunePreviews(root string, limit int64) {
	entries, _ := os.ReadDir(root)
	var cached []os.FileInfo
	for _, entry := range entries {
		if digestPattern.MatchString(entry.Name()) && entry.Type().IsRegular() {
			if info, e := entry.Info(); e == nil {
				cached = append(cached, info)
			}
		}
	}
	slices.SortFunc(cached, func(a, b os.FileInfo) int { return b.ModTime().Compare(a.ModTime()) })
	var size int64
	for _, info := range cached {
		size += info.Size()
		if size > limit {
			_ = os.Remove(filepath.Join(root, info.Name()))
		}
	}
}
