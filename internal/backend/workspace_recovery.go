package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

// A file opened in one checkout can outlive both the active window and HEAD.
// A matching text baseline alone does not identify that checkout.
type EditorScope struct {
	Workspace WorkspaceFileScope `json:"workspace"`
	Identity  string             `json:"identity"`
}

func (scope *EditorScope) check(ctx context.Context, root *os.Root) error {
	if scope == nil {
		return nil
	} // legacy API
	w := scope.Workspace
	actual, err := automationIdentity(w.Path, w.Path)
	if err != nil || actual != scope.Identity {
		return errWorkspaceChanged
	}
	opened, err := root.Stat(".")
	if err != nil {
		return errWorkspaceChanged
	}
	current, err := os.Stat(w.Path)
	if err != nil || !os.SameFile(opened, current) {
		return errWorkspaceChanged
	}
	branch, detached := CurrentBranch(ctx, root.Name())
	if branch != w.Branch || detached != w.Detached || ctx.Err() != nil {
		return errWorkspaceChanged
	}
	return nil
}

func (s *AppService) SaveEditorText(ctx context.Context, scope EditorScope, relativePath, expected, content string) (string, error) {
	return s.saveEditor(ctx, scope.Workspace.Path, relativePath, expected, content, &scope)
}

func (s *AppService) ReadRecoverySource(ctx context.Context, scope EditorScope, path string) (WorkspaceDocument, error) {
	p := s.Projects
	p.Mu.Lock()
	root, err := p.fileRoot(ctx, scope.Workspace.Path)
	p.Mu.Unlock()
	if err != nil {
		return WorkspaceDocument{}, err
	}
	defer root.Close()
	if _, err = workspaceItem(root, path); err != nil {
		return WorkspaceDocument{}, err
	}
	doc, err := readDocument(ctx, root, filepath.FromSlash(path), "", false)
	if err != nil {
		return WorkspaceDocument{}, err
	}
	if err = scope.check(ctx, root); err != nil {
		return WorkspaceDocument{}, err
	}
	doc.Identity = scope.Identity
	return doc, nil
}

// A recovery copy never replaces a file or follows an editor's read-only link.
func (s *AppService) RecoverEditorCopy(ctx context.Context, scope EditorScope, name, content string) error {
	if _, err := validateRelativeGitPath(name); err != nil {
		return err
	}
	if len(content) > editorTextLimit || !utf8.ValidString(content) || strings.ContainsRune(content, 0) {
		return errors.New("仅可恢复 2 MB 以内的 UTF-8 文本")
	}
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	root, err := p.writableRoot(ctx, scope.Workspace)
	if err != nil {
		return err
	}
	defer root.Close()
	dir, err := workspaceDirectory(root, filepath.ToSlash(filepath.Dir(name)))
	if err != nil {
		return err
	}
	dir.Close()
	if err = scope.check(ctx, root); err != nil {
		return err
	}
	path := filepath.FromSlash(name)
	f, err := root.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return errors.New("无法创建副本，请选择未占用的文件名并检查目录权限")
	}
	info, statErr := f.Stat()
	if _, err = f.WriteString(content); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err == nil {
		err = scope.check(ctx, root)
	}
	current, e := root.Lstat(path)
	if statErr != nil || e != nil || !os.SameFile(info, current) {
		return ErrWorkspaceFileStale
	}
	if err != nil {
		_ = root.Remove(path)
	}
	return err
}
