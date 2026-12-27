package backend

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// Creation accepts a path beneath the selected folder. Never use MkdirAll on
// a path with unchecked parents: even a link within the root can lead to .git.
func createWorkspaceParents(root *os.Root, path string) error {
	parent := filepath.Dir(filepath.FromSlash(path))
	if parent == "." {
		return nil
	}
	prefix := ""
	for segment := range strings.SplitSeq(filepath.ToSlash(parent), "/") {
		prefix = filepath.Join(prefix, segment)
		info, err := root.Lstat(prefix)
		if errors.Is(err, os.ErrNotExist) {
			if err := root.Mkdir(prefix, 0777); err != nil && !errors.Is(err, os.ErrExist) {
				return err
			}
			info, err = root.Lstat(prefix)
		}
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return errors.New("无法在文件或符号链接下创建项目")
		}
	}
	return nil
}

func initialWorkspaceContent(path string) string {
	if !strings.HasSuffix(strings.ToLower(path), ".ipynb") {
		return ""
	}
	return `{
 "cells": [
  {
   "cell_type": "code",
   "id": "cell-1",
   "metadata": {},
   "execution_count": null,
   "outputs": [],
   "source": []
  }
 ],
 "metadata": {},
 "nbformat": 4,
 "nbformat_minor": 5
}
`
}

// The filesystem's timestamp resolution may be too coarse for a fast create/edit/undo.
func pristineWorkspaceItem(root *os.Root, path string, info os.FileInfo) bool {
	if info.IsDir() {
		dir, err := workspaceDirectory(root, path)
		if err != nil {
			return false
		}
		defer dir.Close()
		_, err = dir.Readdirnames(1)
		return errors.Is(err, io.EOF)
	}
	initial := initialWorkspaceContent(path)
	if info.Size() != int64(len(initial)) {
		return false
	}
	file, err := root.Open(filepath.FromSlash(path))
	if err != nil {
		return false
	}
	defer file.Close()
	contents, err := io.ReadAll(io.LimitReader(file, int64(len(initial))+1))
	return err == nil && string(contents) == initial
}
