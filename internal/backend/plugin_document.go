package backend

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"ttjl/work/internal/plugins"
)

const pluginDocLimit = 8 << 20

var errPluginConflict = errors.New("磁盘文件已更改，未覆盖原文件。请保留草稿后重新打开")

type PluginDocument struct {
	Path    string `json:"path"`
	Data    string `json:"data"`
	Version string `json:"version"`
	Bytes   bool   `json:"bytes"`
}

func validatePluginDocumentOp(m plugins.Manifest, op PluginOperation) error {
	if _, err := validateRelativeGitPath(op.Path); err != nil {
		return err
	}
	if op.Kind == "create" {
		c, err := m.Find("newFiles", op.Command)
		if err != nil || !strings.HasSuffix(strings.ToLower(op.Path), strings.ToLower(c.Extension)) || op.Data != "" {
			return errors.New("请选择插件声明的新建文件类型")
		}
		return nil
	}
	c, err := m.Find("customEditors", op.Command)
	if err != nil || !slices.ContainsFunc(c.Extensions, func(ext string) bool { return strings.HasSuffix(strings.ToLower(op.Path), strings.ToLower(ext)) }) {
		return errors.New("编辑器不支持该文件或需要独立隔离窗口")
	}
	if op.Kind == "save" {
		if op.Version == "" {
			return errPluginConflict
		}
		_, err = pluginContent(op.Data, c.ContentKind == "bytes")
		return err
	}
	return nil
}
func pluginContent(s string, binary bool) ([]byte, error) {
	if binary {
		b, err := base64.StdEncoding.DecodeString(s)
		if err != nil || len(b) > pluginDocLimit {
			return nil, errors.New("二进制内容无效或超过 8 MiB")
		}
		return b, nil
	}
	if !utf8.ValidString(s) || strings.ContainsRune(s, 0) || len(s) > 2<<20 {
		return nil, errors.New("仅支持 2 MiB 以内的 UTF-8 文本")
	}
	return []byte(s), nil
}
func pluginDocument(root *os.Root, path string, binary bool) (PluginDocument, os.FileInfo, error) {
	var doc PluginDocument
	info, err := workspaceItem(root, path)
	if err != nil {
		return doc, nil, err
	}
	limit := pluginDocLimit
	if !binary {
		limit = 2 << 20
	}
	if !info.Mode().IsRegular() || info.Size() > int64(limit) {
		return doc, nil, errors.New("不支持的文件类型或文件过大")
	}
	f, err := root.Open(filepath.FromSlash(path))
	if err != nil {
		return doc, nil, err
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(info, actual) {
		return doc, nil, errPluginConflict
	}
	b, err := io.ReadAll(io.LimitReader(f, int64(limit)+1))
	if err != nil || len(b) > limit {
		return doc, nil, errPluginConflict
	}
	if !binary && (!utf8.Valid(b) || slices.Contains(b, byte(0))) {
		return doc, nil, errors.New("仅支持 UTF-8 文本")
	}
	h := sha256.Sum256(b)
	doc = PluginDocument{Path: path, Bytes: binary, Version: versionWithID(info, sessionFileID(f, actual)) + "." + hex.EncodeToString(h[:])}
	if binary {
		doc.Data = base64.StdEncoding.EncodeToString(b)
	} else {
		doc.Data = string(b)
	}
	return doc, info, nil
}

// One reviewed operation grants one document only. Frames never get a path
// selector, arbitrary FS access or write access through linked directories.
func (s *PluginService) Document(ctx context.Context, token, kind string) (PluginDocument, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return PluginDocument{}, err
	}
	if kind != "save" && kind != "open" && kind != "create" {
		return PluginDocument{}, errPluginChanged
	}
	s.mu.Lock()
	r, err := s.takeLocked(id, token, kind)
	s.mu.Unlock()
	if err != nil {
		return PluginDocument{}, err
	}
	return s.pluginDocument(ctx, r, false)
}
func (s *PluginService) pluginDocument(ctx context.Context, r pluginPending, isolated bool) (PluginDocument, error) {
	kind := r.op.Kind
	if kind == "save" {
		if err := s.before(ctx, r, "editor.save.before"); err != nil {
			return PluginDocument{}, err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	i, e := s.currentLocked(r.key, r.hash, true)
	if e != nil || s.recheckLocked(r) != nil {
		return PluginDocument{}, errPluginChanged
	}
	op := r.op
	release, tree, e := i.Current.Verify(s.versions)
	if e != nil {
		return PluginDocument{}, e
	}
	if e = validatePluginDocumentOp(release.Manifest, op); e != nil {
		return PluginDocument{}, e
	}
	p := s.app.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if strconv.FormatUint(p.selectionEpoch(ctx), 10) != r.scope.epoch || p.remotePath != "" {
		return PluginDocument{}, errPluginChanged
	}
	root, e := p.fileRoot(ctx, r.scope.path)
	if e != nil {
		return PluginDocument{}, e
	}
	defer root.Close()
	if kind != "open" && p.hasTurnsAt(r.scope.path) {
		return PluginDocument{}, errors.New("请先停止当前对话再保存文件")
	}
	if branch, _ := CurrentBranch(ctx, r.scope.path); branch != op.Branch {
		return PluginDocument{}, errWorkspaceChanged
	}
	if kind == "create" {
		c, _ := release.Manifest.Find("newFiles", op.Command)
		b := tree.Files[c.Template]
		if e = writePluginDocument(ctx, root, op.Path, "", b, true, true); e != nil {
			return PluginDocument{}, e
		}
		return PluginDocument{Path: op.Path}, nil
	}
	c, _ := release.Manifest.Find("customEditors", op.Command)
	if (c.Frame == "isolated") != isolated || isolated && !s.isolation.ready {
		return PluginDocument{}, errPluginChanged
	}
	binary := c.ContentKind == "bytes"
	if kind == "save" {
		b, e := pluginContent(op.Data, binary)
		if e != nil {
			return PluginDocument{}, e
		}
		if e = writePluginDocument(ctx, root, op.Path, op.Version, b, binary, false); e != nil {
			return PluginDocument{}, e
		}
	}
	doc, _, e := pluginDocument(root, op.Path, binary)
	return doc, e
}
func writePluginDocument(ctx context.Context, root *os.Root, path, version string, b []byte, binary, create bool) error {
	if _, e := validateRelativeGitPath(path); e != nil {
		return e
	}
	if len(b) > pluginDocLimit {
		return errors.New("文件超过 8 MiB")
	}
	name := filepath.FromSlash(path)
	parent := filepath.Dir(name)
	dir, err := workspaceDirectory(root, filepath.ToSlash(parent))
	if err != nil {
		return err
	}
	dir.Close()
	var original os.FileInfo
	mode := os.FileMode(0600)
	if !create {
		doc, info, e := pluginDocument(root, path, binary)
		if e != nil || doc.Version != version {
			return errPluginConflict
		}
		original = info
		mode = original.Mode().Perm()
	}
	tmp := filepath.Join(parent, ".work-save-"+rand.Text())
	f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer root.Remove(tmp)
	_, err = f.Write(b)
	if err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if create {
		return root.Link(tmp, name)
	}
	current, info, e := pluginDocument(root, path, binary)
	if e != nil || current.Version != version || !os.SameFile(original, info) {
		return errPluginConflict
	}
	return root.Rename(tmp, name)
}
