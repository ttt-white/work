package backend

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxChatCheckpoints = 64
	maxRewindFiles     = 64
	maxCheckpointBytes = 16 << 20
)

var errRewindUnavailable = errors.New("此处到最新消息之间缺少完整的本机文件快照，仍可仅回溯对话")

// Content stays in the local process. The renderer receives relative names
// and a receipt, never the snapshots or a write API accepting arbitrary paths.
type ChatRewindFile struct {
	Path   string `json:"path"`
	Action string `json:"action"`
}

type ChatRewindPreview struct {
	Version string           `json:"version"`
	Files   []ChatRewindFile `json:"files"`
}

type rewindText struct {
	text   string
	mode   os.FileMode
	exists bool
}

type rewindEdit struct{ before, after rewindText }

type chatCheckpoint struct {
	owner                            chatOwner
	scope                            WorkspaceFileScope
	message, previous, version, head string
	directory                        os.FileInfo
	edits                            map[string]rewindEdit
	bytes                            int
}

type chatCapture struct {
	*chatCheckpoint
	projects *ProjectStore
	root     *os.Root
	before   map[string]rewindText
	// An unlisted path isn't necessarily new: Git omits ignored entries.
	// Only infer absence for a directory we actually enumerated beforehand.
	names      map[string]map[string]bool
	incomplete bool
}

func checkpointHead(ctx context.Context, scope WorkspaceFileScope) string {
	if scope.Branch == "" {
		return ""
	}
	head, _ := Git(ctx, scope.Path, "rev-parse", "--verify", "HEAD")
	return head
}

// Snapshot the working files, not HEAD or the index: local unstaged edits
// present before the chat must survive a rewind. Never recursively scan an
// arbitrary non-repository folder. A busy or very large tree may lack a
// checkpoint; that must never block the underlying chat request.
func (p *ProjectStore) startChatCheckpoint(ctx context.Context, req TurnRequest, detached bool) *chatCapture {
	if !validAutomationID(req.TabID) || !validAutomationID(req.MessageID) || workspaceWindowID(ctx) < 0 {
		return nil
	}
	root, err := os.OpenRoot(req.Path)
	if err != nil {
		return nil
	}
	directory, err := root.Stat(".")
	if err != nil {
		root.Close()
		return nil
	}
	c := &chatCapture{
		projects: p, root: root, before: make(map[string]rewindText), names: make(map[string]map[string]bool),
		chatCheckpoint: &chatCheckpoint{
			directory: directory, owner: chatOwner{workspaceWindowID(ctx), req.TabID},
			scope:   WorkspaceFileScope{Path: req.Path, Branch: req.Branch, Detached: detached},
			message: req.MessageID, previous: req.PreviousMessageID, version: rand.Text(), edits: make(map[string]rewindEdit),
		},
	}
	p.Mu.Lock()
	busy := len(p.rewindActive) >= 2
	for path, count := range p.Turns {
		if (path != req.Path || count > 1) && overlappingWorkspaces(path, req.Path) {
			busy = true
			break
		}
	}
	if busy {
		p.Mu.Unlock()
		root.Close()
		return nil
	}
	if p.rewindActive == nil {
		p.rewindActive = make(map[*chatCheckpoint]bool)
	}
	p.rewindActive[c.chatCheckpoint] = true
	p.Mu.Unlock()
	scan, cancel := context.WithTimeout(ctx, 350*time.Millisecond)
	defer cancel()
	c.head = checkpointHead(scan, c.scope)
	if req.Plan {
		return c
	}
	paths, err := workspaceSearchPaths(scan, req.Path)
	if err != nil || len(paths) > maxExplorerFiles {
		c.incomplete = true
		return c
	}
	remaining := maxCheckpointBytes
	entries := maxExplorerFiles
	c.inventory(".", &entries)
	d := searchDirectory{root: root}
	defer d.close()
	for _, path := range paths {
		if scan.Err() != nil || remaining <= 0 {
			break
		}
		if !rewindPath(path) {
			continue
		}
		dir, name, info := d.file(path)
		if info == nil || info.Size() > editorTextLimit || info.Size() > int64(remaining) {
			continue
		}
		parent := filepath.ToSlash(filepath.Dir(path))
		c.inventory(parent, &entries)
		if text, ok := ReadSearchFile(dir, name, info); ok {
			remaining -= len(text)
			c.before[path] = rewindText{text, info.Mode().Perm(), true}
		}
	}
	return c
}

func rewindPath(path string) bool {
	if path == "" || len(path) > 4096 || !utf8.ValidString(path) || !SearchablePath(path) || strings.HasPrefix(path, ".") || strings.Contains(path, "/.") || strings.ContainsAny(path, "\n\r\t") {
		return false
	}
	_, err := validateRelativeGitPath(path)
	return err == nil
}

func (c *chatCapture) inventory(parent string, remaining *int) {
	if _, ok := c.names[parent]; ok || *remaining <= 0 {
		return
	}
	c.names[parent] = nil
	dir, err := workspaceDirectory(c.root, parent)
	if err != nil {
		return
	}
	defer dir.Close()
	names, err := dir.Readdirnames(*remaining + 1)
	*remaining -= len(names)
	if (err != nil && !errors.Is(err, io.EOF)) || *remaining < 0 {
		return
	}
	set := make(map[string]bool, len(names))
	for _, name := range names {
		set[strings.ToLower(name)] = true
	}
	c.names[parent] = set
}

func readRewindText(root *os.Root, path string) (rewindText, error) {
	info, err := workspaceItem(root, path)
	if errors.Is(err, os.ErrNotExist) {
		return rewindText{}, nil
	}
	if err == nil && info.Mode().IsRegular() && info.Size() <= editorTextLimit {
		if text, ok := ReadSearchFile(root, filepath.FromSlash(path), info); ok {
			return rewindText{text, info.Mode().Perm(), true}, nil
		}
	}
	return rewindText{}, ErrWorkspaceFileStale
}

func (c *chatCapture) changePath(path string) string {
	path = strings.TrimPrefix(filepath.ToSlash(path), filepath.ToSlash(c.scope.Path)+"/")
	return strings.TrimPrefix(path, "./")
}

// Only structured edit completions can claim a file, not model text,
// unrelated filesystem activity, tool previews or a user-supplied path.
func (c *chatCapture) recordChange(_, path, _, _ string) {
	if c.incomplete {
		return
	}
	path = c.changePath(path)
	if !rewindPath(path) {
		c.incomplete = true
		return
	}
	before, ok := c.before[path]
	if !ok {
		names := c.names[filepath.ToSlash(filepath.Dir(path))]
		if names == nil || names[strings.ToLower(filepath.Base(path))] {
			c.incomplete = true
			return
		}
	}
	after, err := readRewindText(c.root, path)
	if err != nil {
		c.incomplete = true
		return
	}
	if old, ok := c.edits[path]; ok {
		c.bytes -= len(old.before.text) + len(old.after.text)
	}
	if before == after {
		delete(c.edits, path)
		return
	}
	c.edits[path] = rewindEdit{before, after}
	c.bytes += len(before.text) + len(after.text)
	c.incomplete = len(c.edits) > maxRewindFiles || c.bytes > maxCheckpointBytes
}

func (c *chatCapture) finish() {
	c.root.Close()
	p := c.projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	defer delete(p.rewindActive, c.chatCheckpoint)
	if c.incomplete || !p.rewindActive[c.chatCheckpoint] || !slices.Contains(p.Paths, c.scope.Path) {
		return
	}
	p.chatRewinds = append(p.chatRewinds, c.chatCheckpoint)
	total := 0
	for i := len(p.chatRewinds) - 1; i >= 0; i-- {
		total += p.chatRewinds[i].bytes
		if total > 2*maxCheckpointBytes || len(p.chatRewinds)-i > maxChatCheckpoints {
			p.chatRewinds = slices.Delete(p.chatRewinds, 0, i+1)
			break
		}
	}
}

func rewindConflict(path string) error {
	return fmt.Errorf("%s 在对话之外发生了变化，已取消文件回溯", path)
}

// Reconstruct the full suffix, rejecting missing, reordered, or discontinuous
// snapshots. If an external edit occurred between two turns, the second
// before-image will not match the first after-image. Never discard that edit.
func (p *ProjectStore) chatRewindPlan(ctx context.Context, root *os.Root, scope WorkspaceFileScope, tabID string, messages []string) (ChatRewindPreview, map[string]rewindEdit, error) {
	var preview ChatRewindPreview
	if len(messages) == 0 || len(messages) > maxChatCheckpoints {
		return preview, nil, errRewindUnavailable
	}
	owner := chatOwner{workspaceWindowID(ctx), tabID}
	directory, err := root.Stat(".")
	if err != nil {
		return preview, nil, errWorkspaceChanged
	}
	byID := map[string]*chatCheckpoint{}
	for _, c := range p.chatRewinds {
		if c.owner == owner && c.scope == scope && os.SameFile(c.directory, directory) {
			byID[c.message] = c
		}
	}
	if byID[messages[0]] == nil {
		return preview, nil, errRewindUnavailable
	}
	head := checkpointHead(ctx, scope)
	edits := map[string]rewindEdit{}
	for i, id := range messages {
		c := byID[id]
		if c == nil || (i > 0 && c.previous != messages[i-1]) {
			return preview, nil, errRewindUnavailable
		}
		if c.head != head {
			return preview, nil, errors.New("Git 提交已变化，无法安全回溯文件")
		}
		delete(byID, id)
		preview.Version += c.version
		for path, e := range c.edits {
			if prev, ok := edits[path]; ok {
				if prev.after != e.before {
					return preview, nil, rewindConflict(path)
				}
				e.before = prev.before
			}
			edits[path] = e
		}
	}
	if len(edits) > maxRewindFiles {
		return preview, nil, errors.New("文件超过 64 个，请选择更近的消息")
	}
	for _, path := range slices.Sorted(maps.Keys(edits)) {
		e := edits[path]
		if e.before == e.after {
			continue
		}
		current, err := readRewindText(root, path)
		if err != nil || current != e.after {
			return preview, nil, rewindConflict(path)
		}
		action := "还原内容"
		if !e.before.exists {
			action = "移除新增文件"
		} else if !e.after.exists {
			action = "恢复已删文件"
		}
		preview.Files = append(preview.Files, ChatRewindFile{Path: path, Action: action})
	}
	if len(preview.Files) == 0 {
		return preview, nil, errors.New("没有可回溯的文件编辑。仅记录智能体报告的本机文本文件变更。")
	}
	return preview, edits, ctx.Err()
}

func (s *AppService) PreviewChatRewind(ctx context.Context, scope WorkspaceFileScope, tabID string, messages []string) (ChatRewindPreview, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	root, err := p.writableRoot(ctx, scope)
	if err != nil {
		return ChatRewindPreview{}, err
	}
	defer root.Close()
	preview, _, err := p.chatRewindPlan(ctx, root, scope, tabID, messages)
	return preview, err
}

func (s *AppService) RestoreChatFiles(ctx context.Context, scope WorkspaceFileScope, tabID string, messages []string, version string) error {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	root, err := p.writableRoot(ctx, scope)
	if err != nil {
		return err
	}
	defer root.Close()
	preview, edits, err := p.chatRewindPlan(ctx, root, scope, tabID, messages)
	if err != nil {
		return err
	}
	if preview.Version != version {
		return errRewindUnavailable
	}
	if err = restoreChatEdits(root, preview.Files, edits); err != nil {
		return err
	}
	owner := chatOwner{workspaceWindowID(ctx), tabID}
	p.chatRewinds = slices.DeleteFunc(p.chatRewinds, func(c *chatCheckpoint) bool {
		return c.owner == owner && c.scope == scope && slices.Contains(messages, c.message)
	})
	return nil
}
