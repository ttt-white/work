package backend

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

// The host derives the conversation root. A file link (including one printed by a model)
// cannot grant access to an arbitrary local folder.
type ConversationFolder struct {
	Workspace *WorkspaceFileScope `json:"workspace,omitempty"`
	ChatID    string              `json:"chatId,omitempty"`
}

type FileLinkTarget struct {
	Root      string `json:"root"`
	Path      string `json:"path"`
	Directory bool   `json:"directory"`
}

type chatScratchKey struct{}

var errConversationFolder = errors.New("聊天文件夹不存在或已被替换")
var errFileLink = errors.New("文件不存在或不在可访问的文件夹内")

// Keep conversation files outside the repository. A transferred pane retains
// its ID, while an unrelated project with the same tab ID gets a different root.
func chatScratchRoot(profile, project, tab string, create bool) (*os.Root, error) {
	if !filepath.IsAbs(profile) || project == "" || !validAutomationID(tab) {
		return nil, errConversationFolder
	}
	dir := filepath.Dir(profile)
	if create {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return nil, errConversationFolder
		}
	}
	base, err := CanonicalPath(dir)
	if err != nil {
		return nil, errConversationFolder
	}
	root, err := os.OpenRoot(base)
	if err != nil {
		return nil, errConversationFolder
	}
	hash := sha256.Sum256([]byte(project + "\x00" + tab))
	for _, segment := range []string{"chat-scratch", hex.EncodeToString(hash[:16])} {
		if create {
			if err = root.Mkdir(segment, 0700); err != nil && !os.IsExist(err) {
				root.Close()
				return nil, errConversationFolder
			}
		}
		info, err := root.Lstat(segment)
		if err != nil || !info.IsDir() {
			root.Close()
			return nil, errConversationFolder
		}
		child, err := root.OpenRoot(segment)
		root.Close()
		if err != nil {
			return nil, errConversationFolder
		}
		actual, err := child.Stat(".")
		if err != nil || !os.SameFile(info, actual) {
			child.Close()
			return nil, errConversationFolder
		}
		root = child
	}
	return root, nil
}

func (s *AppService) workspaceLinkRoot(ctx context.Context, scope WorkspaceFileScope) (*os.Root, error) {
	p := s.Projects
	p.Mu.Lock()
	root, err := p.fileRoot(ctx, scope.Path)
	epoch := p.selectionEpoch(ctx)
	p.Mu.Unlock()
	if err != nil {
		return nil, err
	}
	branch, detached := CurrentBranch(ctx, root.Name())
	p.Mu.Lock()
	same := p.activePath(ctx) == scope.Path && epoch == p.selectionEpoch(ctx)
	p.Mu.Unlock()
	if !same || ctx.Err() != nil || branch != scope.Branch || detached != scope.Detached {
		root.Close()
		return nil, errWorkspaceChanged
	}
	return root, nil
}

func (s *AppService) conversationRoot(ctx context.Context, folder ConversationFolder) (*os.Root, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if folder.Workspace == nil || !validAutomationID(folder.ChatID) {
		return nil, errConversationFolder
	}
	project, err := s.workspaceLinkRoot(ctx, *folder.Workspace)
	if err != nil {
		return nil, err
	}
	project.Close()
	return chatScratchRoot(s.Projects.File, folder.Workspace.Path, folder.ChatID, false)
}

// The macOS shell and file picker can spell the same system directory two
// ways. Only fold known system aliases, before checking path containment.
func normalizedLinkPath(path string) string {
	path = filepath.Clean(path)
	if runtime.GOOS == "darwin" && (strings.HasPrefix(path, "/var/") || strings.HasPrefix(path, "/tmp/") || strings.HasPrefix(path, "/etc/")) {
		return "/private" + path
	}
	return path
}

// Resolve the lexical path before stat. In particular, never probe an external
// path or follow a symlink into repository metadata just to decide its type.
func resolveFileLink(root *os.Root, base, source string) (FileLinkTarget, error) {
	var target FileLinkTarget
	if len(source) > 8192 || !utf8.ValidString(source) || strings.ContainsAny(source, "\x00\r\n") {
		return target, errFileLink
	}
	path := filepath.FromSlash(source)
	if !filepath.IsAbs(path) {
		path = filepath.Join(base, path)
	}
	relative, err := filepath.Rel(normalizedLinkPath(root.Name()), normalizedLinkPath(path))
	if err != nil || !filepath.IsLocal(relative) {
		return target, errFileLink
	}
	if relative == "." {
		return FileLinkTarget{Root: root.Name(), Directory: true}, nil
	}
	relative = filepath.ToSlash(relative)
	info, err := workspaceItem(root, relative)
	if err != nil {
		return target, errFileLink
	}
	return FileLinkTarget{Root: root.Name(), Path: relative, Directory: info.IsDir()}, nil
}

type TerminalFileCandidate struct {
	Path     string `json:"path"`
	RepoRoot bool   `json:"repoRoot"`
}

type TerminalFileMatch struct {
	Index  int            `json:"index"`
	Target FileLinkTarget `json:"target"`
}

// Resolve every reading of one logical line against the same workspace and
// shell directory. A quoted/spaced name can have several shorter readings.
func (s *AppService) ResolveTerminalFiles(ctx context.Context, scope WorkspaceFileScope, ptyID string, candidates []TerminalFileCandidate) ([]TerminalFileMatch, error) {
	if len(candidates) > 128 {
		return nil, errFileLink
	}
	matches := []TerminalFileMatch{}
	if len(candidates) == 0 {
		return matches, nil
	}
	root, err := s.workspaceLinkRoot(ctx, scope)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	cwd := ""
	for i, candidate := range candidates {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		path := candidate.Path
		if path == "" || len(path) > 8192 || strings.HasPrefix(path, "//") || strings.HasPrefix(path, `\\`) {
			continue
		}
		if strings.HasPrefix(path, "~/") || runtime.GOOS == "windows" && strings.HasPrefix(path, `~\`) {
			home, err := os.UserHomeDir()
			if err != nil || !filepath.IsAbs(home) {
				continue
			}
			path = filepath.Join(home, path[2:])
		}
		base := root.Name()
		if !candidate.RepoRoot && !filepath.IsAbs(path) && ptyID != "" && s.Terminals != nil {
			if cwd == "" {
				cwd = s.Terminals.InheritedCWD(ctx, ptyID, scope.Path)
			}
			base = cwd
		}
		if target, err := resolveFileLink(root, base, path); err == nil {
			matches = append(matches, TerminalFileMatch{Index: i, Target: target})
		}
	}
	return matches, ctx.Err()
}

// ResolveWorkspaceLink handles both Markdown links and paths from a running
// PTY. Only a terminal from this window and workspace can affect the base.
func (s *AppService) ResolveWorkspaceLink(ctx context.Context, scope WorkspaceFileScope, source, ptyID string) (FileLinkTarget, error) {
	if source == "" {
		return FileLinkTarget{}, errFileLink
	}
	root, err := s.workspaceLinkRoot(ctx, scope)
	if err != nil {
		return FileLinkTarget{}, err
	}
	defer root.Close()
	base := root.Name()
	if ptyID != "" && !filepath.IsAbs(source) && s.Terminals != nil {
		base = s.Terminals.InheritedCWD(ctx, ptyID, scope.Path)
	}
	if ctx.Err() != nil {
		return FileLinkTarget{}, ctx.Err()
	}
	return resolveFileLink(root, base, source)
}

func (s *AppService) ResolveConversationItem(ctx context.Context, folder ConversationFolder, source string) (FileLinkTarget, error) {
	root, err := s.conversationRoot(ctx, folder)
	if err != nil {
		return FileLinkTarget{}, err
	}
	defer root.Close()
	return resolveFileLink(root, root.Name(), source)
}

func (s *AppService) ListConversationDirectory(ctx context.Context, folder ConversationFolder, relative string) ([]WorkspaceFileEntry, error) {
	root, err := s.conversationRoot(ctx, folder)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	dir, err := workspaceDirectory(root, relative)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, errConversationFolder
		}
		return nil, errors.New("无法读取此文件夹")
	}
	defer dir.Close()
	return listWorkspaceEntries(ctx, dir, relative, "", false)
}

func (s *AppService) ReadConversationFile(ctx context.Context, folder ConversationFolder, relative string) (WorkspaceDocument, error) {
	root, err := s.conversationRoot(ctx, folder)
	if err != nil {
		return WorkspaceDocument{}, err
	}
	defer root.Close()
	if _, err = workspaceItem(root, relative); err != nil {
		return WorkspaceDocument{}, errFileLink
	}
	doc, err := readDocument(ctx, root, filepath.FromSlash(relative), "", true)
	doc.Linked = true
	return doc, err
}

func (s *AppService) OpenConversationItem(ctx context.Context, folder ConversationFolder, source string, reveal bool) error {
	target, err := s.ResolveConversationItem(ctx, folder, source)
	if err != nil {
		return err
	}
	path := filepath.Join(target.Root, filepath.FromSlash(target.Path))
	if reveal {
		return mygo.Shell.RevealItem(path)
	}
	return mygo.Shell.OpenPath(path)
}
