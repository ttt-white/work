// Package plugins handles Work plugin packages without executing their code.
package plugins

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

const (
	maxEntries  = 2000
	maxBytes    = 50 << 20
	maxManifest = 512 << 10
)

var device = regexp.MustCompile(`(?i)^(con|prn|aux|nul|clock\$|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(\..*)?$`)
var digestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

func safePath(name string) bool {
	if name == "." || len(name) > 1024 || !fs.ValidPath(name) || strings.ContainsAny(name, `\<>:"|?*`) || strings.IndexFunc(name, func(c rune) bool { return c < 32 }) >= 0 {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if device.MatchString(part) || strings.HasSuffix(part, ".") || strings.HasSuffix(part, " ") || strings.EqualFold(part, ".git") {
			return false
		}
	}
	return true
}

// A snapshot is used for parsing, verifying and copying. A changing source
// cannot swap one file between those steps. It never contains symlinks.
type Tree struct {
	Hash  string
	Files map[string][]byte
}

func ReadTree(dir string, development bool) (*Tree, error) {
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return nil, errors.New("插件来源必须是普通目录")
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	return readTree(root.FS(), development)
}
func readTree(fsys fs.FS, development bool) (*Tree, error) {
	hash := sha256.New()
	hash.Write([]byte("work-plugin-tree-v1\x00"))
	tree := &Tree{Files: map[string][]byte{}}
	entries, total := 0, 0
	var walk func(string) error
	walk = func(dir string) error {
		rows, err := fs.ReadDir(fsys, dir)
		if err != nil {
			return err
		}
		// JavaScript compares UTF-16 code units. Sort at each directory level.
		slices.SortFunc(rows, func(a, b fs.DirEntry) int {
			return slices.Compare(utf16.Encode([]rune(a.Name())), utf16.Encode([]rune(b.Name())))
		})
		seen := map[string]bool{}
		for _, row := range rows {
			name := row.Name()
			if dir == "." && name == ".git" || development && (name == ".git" || name == ".work" || name == "node_modules") {
				continue
			}
			if dir != "." {
				name = dir + "/" + name
			}
			canonical := strings.ToLower(name)
			if !safePath(name) || seen[canonical] {
				return fmt.Errorf("不安全或重复的插件路径 %q", name)
			}
			seen[canonical] = true
			entries++
			if entries > maxEntries {
				return errors.New("插件超过 2000 项")
			}
			info, err := row.Info()
			if err != nil {
				return err
			}
			if info.IsDir() {
				if err := walk(name); err != nil {
					return err
				}
				continue
			}
			if !info.Mode().IsRegular() || info.Size() < 0 || info.Size() > int64(maxBytes-total) {
				return fmt.Errorf("插件只允许普通文件，总容量不超过 50 MiB (%s)", name)
			}
			f, err := fsys.Open(name)
			if err != nil {
				return err
			}
			data, err := io.ReadAll(io.LimitReader(f, info.Size()+1))
			f.Close()
			if err != nil || int64(len(data)) != info.Size() {
				return fmt.Errorf("读取插件时文件已更改 %s", name)
			}
			total += len(data)
			tree.Files[name] = data
			for _, frame := range [][]byte{[]byte(name), data} {
				hash.Write(binary.BigEndian.AppendUint64(nil, uint64(len(frame))))
				hash.Write(frame)
			}
		}
		return nil
	}
	if err := walk("."); err != nil {
		return nil, err
	}
	tree.Hash = hex.EncodeToString(hash.Sum(nil))
	return tree, nil
}
func (t *Tree) text(name string, limit int) (string, error) {
	b, ok := t.Files[name]
	if !ok || len(b) > limit || !utf8.Valid(b) || bytes.IndexByte(b, 0) >= 0 {
		return "", fmt.Errorf("插件文件缺失、过大或编码无效 %q", name)
	}
	return string(b), nil
}
func (t *Tree) materialize(dir string) error {
	for path, b := range t.Files {
		if !safePath(path) {
			return errors.New("插件文件路径无效")
		}
		target := filepath.Join(dir, filepath.FromSlash(path))
		if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
			return err
		}
		f, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		_, err = f.Write(b)
		closeErr := f.Close()
		if err != nil {
			return err
		}
		if closeErr != nil {
			return closeErr
		}
	}
	return nil
}
