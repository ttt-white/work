package backend

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

var errSessionFileUnavailable = errors.New("会话日志不存在或不在支持的本地会话目录中")

// SessionProjectFolders returns the registered folders sharing a Git common directory.
// A plain folder is its own project; matching basenames never imply related projects.
func (s *AppService) SessionProjectFolders(ctx context.Context, path string) []string {
	p := s.Projects
	p.Mu.Lock()
	registered := slices.Clone(p.Paths)
	p.Mu.Unlock()
	if !slices.Contains(registered, path) {
		return []string{}
	}
	common := func(folder string) string { return sessionGitCommonDir(ctx, folder) }
	result := []string{path}
	if root := common(path); root != "" {
		for _, folder := range registered {
			if ctx.Err() != nil {
				break
			}
			if folder != path && common(folder) == root {
				result = append(result, folder)
			}
		}
	}
	return result
}

func sessionGitCommonDir(ctx context.Context, folder string) string {
	dir, err := Git(ctx, folder, "rev-parse", "--path-format=absolute", "--git-common-dir")
	if err != nil || !filepath.IsAbs(dir) {
		return ""
	}
	canonical, _ := filepath.EvalSymlinks(dir)
	return canonical
}

// SessionProjectGroups maps registered folders to a registered representative of their Git project.
func (s *AppService) SessionProjectGroups(ctx context.Context) map[string]string {
	s.Projects.Mu.Lock()
	registered := slices.Clone(s.Projects.Paths)
	s.Projects.Mu.Unlock()

	groups, _ := s.groupReads.do(ctx, strings.Join(registered, "\x00"), func(task context.Context) (map[string]string, error) {
		return readProjectGroups(task, registered), task.Err()
	})
	if groups == nil {
		return map[string]string{}
	}
	return groups
}

func readProjectGroups(ctx context.Context, registered []string) map[string]string {
	projectPaths := make(map[string][]string)
	representatives := make(map[string]string)
	result := make(map[string]string, len(registered))
	for _, path := range registered {
		if ctx.Err() != nil {
			break
		}
		result[path] = path
		common := sessionGitCommonDir(ctx, path)
		if common == "" {
			continue
		}
		projectPaths[common] = append(projectPaths[common], path)
		if representatives[common] == "" {
			representatives[common] = path
		}
		if dotGit, err := filepath.EvalSymlinks(filepath.Join(path, ".git")); err == nil && dotGit == common {
			representatives[common] = path
		}
	}
	for common, paths := range projectPaths {
		for _, path := range paths {
			result[path] = representatives[common]
		}
	}
	return result
}

type sessionRoot struct {
	Agent string
	Dir   string
}

// Use the same home as the CLI, including an explicitly configured local profile.
func codexHome(home string) string {
	if configured := os.Getenv("CODEX_HOME"); filepath.IsAbs(configured) {
		return filepath.Clean(configured)
	}
	return filepath.Join(home, ".codex")
}

func LocalSessionRoots(home string) []sessionRoot {
	return []sessionRoot{
		{"pi", filepath.Join(home, ".pi", "agent", "sessions")},
		{"claude", filepath.Join(home, ".claude", "projects")},
		{"codex", filepath.Join(codexHome(home), "sessions")},
	}
}

// Only regular agent logs under the declared roots may cross the bindings. OpenRoot
// keeps the open confined even if a directory is replaced after path validation.
func openLocalSessionFile(filePath, agent string) (*os.File, string, error) {
	if !filepath.IsAbs(filePath) || filepath.Ext(filePath) != ".jsonl" || len(filePath) > 4096 {
		return nil, "", errSessionFileUnavailable
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return nil, "", errSessionFileUnavailable
	}
	if agent == "codex" && filepath.IsAbs(os.Getenv("CODEX_HOME")) {
		return openSessionUnder(codexHome(home), filepath.Join(codexHome(home), "sessions"), filePath)
	}
	for _, candidate := range LocalSessionRoots(home) {
		if candidate.Agent == agent {
			return openSessionUnder(home, candidate.Dir, filePath)
		}
	}
	return nil, "", errSessionFileUnavailable
}

func openSessionUnder(home, dir, filePath string) (*os.File, string, error) {
	realHome, err := filepath.EvalSymlinks(home)
	if err != nil {
		return nil, "", errSessionFileUnavailable
	}
	rel, err := filepath.Rel(dir, filePath)
	if err != nil || rel == "." || !filepath.IsLocal(rel) {
		return nil, "", errSessionFileUnavailable
	}
	rootRel, err := filepath.Rel(home, dir)
	if err != nil {
		return nil, "", errSessionFileUnavailable
	}
	realRoot := filepath.Join(realHome, rootRel)
	canonical, err := filepath.EvalSymlinks(filePath)
	if err != nil || canonical != filepath.Join(realRoot, rel) {
		return nil, "", errSessionFileUnavailable
	}
	root, err := os.OpenRoot(realHome)
	if err != nil {
		return nil, "", errSessionFileUnavailable
	}
	defer root.Close()
	name := filepath.Join(rootRel, rel)
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return nil, "", errSessionFileUnavailable
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, "", errSessionFileUnavailable
	}
	opened, err := file.Stat()
	if err != nil || !os.SameFile(info, opened) {
		file.Close()
		return nil, "", errSessionFileUnavailable
	}
	return file, canonical, nil
}

func verifySessionRecord(filePath, agent, id string) (*os.File, string, os.FileInfo, error) {
	file, target, err := openLocalSessionFile(filePath, agent)
	if err != nil {
		return nil, "", nil, err
	}
	info, err := file.Stat()
	if err == nil {
		record, ok := ParseSessionPreview(file, SessionCandidate{Agent: agent, Path: filePath, ModTime: info.ModTime().UnixMilli()})
		if ok && record.ID == id {
			if _, err := file.Seek(0, io.SeekStart); err == nil {
				return file, target, info, nil
			}
		}
	}
	file.Close()
	return nil, "", nil, errors.New("会话已变更，请刷新历史后重试")
}

type SessionLogPreview struct {
	Text      string `json:"text"`
	Truncated bool   `json:"truncated"`
}

// ReadSessionLog returns a bounded UTF-8 snapshot, never an editable project file.
func (s *AppService) ReadSessionLog(agent, id, filePath string) (SessionLogPreview, error) {
	file, _, _, err := verifySessionRecord(filePath, agent, id)
	if err != nil {
		return SessionLogPreview{}, err
	}
	defer file.Close()
	const maxPreview = 512 << 10
	data, err := io.ReadAll(io.LimitReader(file, maxPreview+1))
	if err != nil || bytes.IndexByte(data, 0) >= 0 {
		return SessionLogPreview{}, errors.New("无法读取会话日志文本")
	}
	truncated := len(data) > maxPreview
	if truncated {
		data = data[:maxPreview]
	}
	return SessionLogPreview{Text: strings.ToValidUTF8(string(data), string(utf8.RuneError)), Truncated: truncated}, nil
}

func (s *AppService) RevealSessionLog(agent, id, filePath string) error {
	file, target, _, err := verifySessionRecord(filePath, agent, id)
	if err != nil {
		return err
	}
	file.Close()
	return mygo.Shell.RevealItem(target)
}

// TrashSessionLog only moves the selected log. It does not remove the working
// directory, attachments, or provider configuration. Never fall back to unlink.
func (s *AppService) TrashSessionLog(agent, id, filePath string, indexedAt int64) error {
	return TrashSessionLog(s, agent, id, filePath, indexedAt, mygo.Shell.TrashItem)
}

func TrashSessionLog(s *AppService, agent, id, filePath string, indexedAt int64, trash func(string) error) error {
	file, target, info, err := verifySessionRecord(filePath, agent, id)
	if err != nil {
		return err
	}
	file.Close()
	if s.Projects != nil {
		s.Projects.Mu.Lock()
		running := len(s.Projects.Turns) > 0
		s.Projects.Mu.Unlock()
		if running {
			return errors.New("请先停止正在运行的对话")
		}
	}
	if s.Terminals != nil {
		s.Terminals.Mu.Lock()
		for _, session := range s.Terminals.Sessions {
			if session.Agent == agent {
				s.Terminals.Mu.Unlock()
				return errors.New("请先关闭该智能体正在运行的内置终端")
			}
		}
		s.Terminals.Mu.Unlock()
	}
	current, err := os.Lstat(target)
	if err != nil || !os.SameFile(info, current) || indexedAt != current.ModTime().UnixMilli() ||
		!info.ModTime().Equal(current.ModTime()) || info.Size() != current.Size() {
		return errors.New("日志已变更，请刷新历史后重试")
	}
	return trash(target)
}
