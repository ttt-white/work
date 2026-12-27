package backend

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/egoist/mygo"
)

var OpenInApplicationsChanged = mygo.NewEvent[bool]("open-in-applications-changed")

// Like Orca's Open In menu, the renderer selects a saved entry by ID. The
// final argument is a validated project item and the working directory is its folder.
type OpenInApplication struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Command string `json:"command"`
	Icon    string `json:"icon,omitempty"`
}

// The renderer rasterizes uploads locally. Only small PNGs and preset keys
// are stored, never paths, remote URLs or executable image markup.
func validApplicationIcon(icon string) bool {
	switch icon {
	case "", "vscode", "rscode", "cursor", "zed", "devin-desktop", "antigravity-ide", "terminal", "braces", "browser":
		return true
	}
	encoded, ok := strings.CutPrefix(icon, "data:image/png;base64,")
	if !ok || len(encoded) > base64.StdEncoding.EncodedLen(32<<10) {
		return false
	}
	data, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil {
		return false
	}
	config, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width > 64 || config.Height > 64 {
		return false
	}
	_, err = png.Decode(bytes.NewReader(data))
	return err == nil
}

func (p *ProjectStore) openInFile() string {
	if p.File == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(p.File), "open-in.json")
}

func normalizeApplications(rows []OpenInApplication, saving bool) ([]OpenInApplication, error) {
	if len(rows) > 8 {
		return nil, errors.New("最多添加 8 个应用程序")
	}
	out := make([]OpenInApplication, 0, len(rows))
	seen := map[string]bool{"file-manager": true}
	for _, row := range rows {
		row.ID = strings.TrimSpace(row.ID)
		row.Label = strings.TrimSpace(row.Label)
		row.Command = strings.TrimSpace(row.Command)
		if row.ID == "" || seen[row.ID] || len(row.ID) > 128 || row.Label == "" || len(row.Label) > 256 || row.Command == "" || len(row.Command) > 4096 || strings.IndexFunc(row.ID+row.Label+row.Command, unicode.IsControl) >= 0 {
			return nil, errors.New("请检查应用程序的名称和终端命令")
		}
		if !validApplicationIcon(row.Icon) {
			if saving {
				return nil, errors.New("应用图标无效，请重新选择或上传")
			}
			row.Icon = "" // A damaged icon must not prevent launching the editor.
		}
		seen[row.ID] = true
		out = append(out, row)
	}
	return out, nil
}

func (s *AppService) OpenInApplications() ([]OpenInApplication, error) {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	file := p.openInFile()
	data, err := os.ReadFile(file)
	if file == "" || errors.Is(err, os.ErrNotExist) {
		return []OpenInApplication{{ID: "vscode", Label: "VS Code", Command: "code"}}, nil
	}
	var apps []OpenInApplication
	if err != nil || json.Unmarshal(data, &apps) != nil || apps == nil {
		return nil, errors.New("无法读取打开方式设置")
	}
	return normalizeApplications(apps, false)
}

func (s *AppService) SetOpenInApplications(items []OpenInApplication) ([]OpenInApplication, error) {
	apps, err := normalizeApplications(items, true)
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(apps)
	if err != nil {
		return nil, err
	}
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.openInFile() == "" || writeAppSettings(p.openInFile(), data) != nil {
		return nil, errors.New("无法保存打开方式设置")
	}
	_ = OpenInApplicationsChanged.Broadcast(true)
	return apps, nil
}

// Recheck linked checkouts against Git, including ones that were never selected
// in this window. Opening an editor must not alter the selected workspace.
func SidebarDirectory(s *AppService, ctx context.Context, repositoryPath, treeID string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	p := s.Projects
	p.Mu.Lock()
	registered := slices.Contains(p.Paths, repositoryPath) && filepath.IsAbs(repositoryPath) && ValidDirectory(repositoryPath)
	p.Mu.Unlock()
	if !registered {
		return "", errors.New("项目目录不可用，请刷新后重试")
	}
	if treeID == "" {
		return repositoryPath, nil
	}
	if len(treeID) != 64 {
		return "", errors.New("工作树标识无效")
	}
	board, err := ReadWorktrees(s, ctx, repositoryPath, treeID)
	if err != nil {
		return "", err
	}
	p.Mu.Lock()
	defer p.Mu.Unlock()
	for _, tree := range board.Worktrees {
		if tree.ID == treeID && slices.Contains(p.Paths, repositoryPath) && matchesWorktree(ctx, repositoryPath, tree) {
			return tree.Path, nil
		}
	}
	return "", errors.New("工作树已变化，请刷新后重试")
}

// Split a saved executable and fixed arguments, never evaluate shell syntax
// or interpolate the workspace into the command. Spaces in app paths are common.
func EditorArgs(command string) ([]string, error) {
	if filepath.IsAbs(command) && validExecutable(command) {
		return []string{command}, nil
	}
	var fields []string
	var token strings.Builder
	var quote rune
	for _, r := range command {
		switch {
		case quote != 0:
			if r == quote {
				quote = 0
			} else {
				token.WriteRune(r)
			}
		case r == '\'' || r == '"':
			quote = r
		case unicode.IsSpace(r):
			if token.Len() > 0 {
				fields = append(fields, token.String())
				token.Reset()
			}
		default:
			token.WriteRune(r)
		}
	}
	if token.Len() > 0 {
		fields = append(fields, token.String())
	}
	if quote != 0 || len(fields) == 0 {
		return nil, errors.New("请检查应用程序的终端命令")
	}
	if strings.HasPrefix(fields[0], "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			fields[0] = filepath.Join(home, fields[0][2:])
		}
	}
	if !filepath.IsAbs(fields[0]) && (strings.ContainsAny(fields[0], "/\\") || fields[0] == "." || fields[0] == "..") {
		return nil, errors.New("请使用应用命令或可执行文件的绝对路径")
	}
	return fields, nil
}
func validExecutable(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular() && (runtime.GOOS == "windows" || info.Mode()&0111 != 0)
}

func bundledEditor(name string) string {
	if runtime.GOOS != "darwin" {
		return ""
	}
	var paths []string
	switch name {
	case "code":
		paths = []string{"Visual Studio Code.app/Contents/Resources/app/bin/code"}
	case "rscode":
		paths = []string{"RSCode.app/Contents/Resources/app/bin/rscode", "RSCode.app/Contents/Resources/app/bin/code", "RSCode.app/Contents/MacOS/rscode"}
	case "code-insiders":
		paths = []string{"Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code"}
	case "cursor":
		paths = []string{"Cursor.app/Contents/Resources/app/bin/cursor", "Cursor.app/Contents/Resources/app/bin/code", "Grok Build.app/Contents/Resources/app/bin/grok-build"}
	case "zed":
		paths = []string{"Zed.app/Contents/MacOS/cli", "Zed Preview.app/Contents/MacOS/cli", "Zed Nightly.app/Contents/MacOS/cli"}
	}
	home, _ := os.UserHomeDir()
	for _, relative := range paths {
		for _, base := range []string{"/Applications", filepath.Join(home, "Applications")} {
			if file := filepath.Join(base, relative); filepath.IsAbs(file) && validExecutable(file) {
				return file
			}
		}
	}
	return ""
}

func OpenInCommand(application OpenInApplication, path string) (*exec.Cmd, error) {
	args, err := EditorArgs(application.Command)
	if err != nil {
		return nil, err
	}
	command := args[0]
	if filepath.IsAbs(command) && !validExecutable(command) {
		return nil, errors.New("找不到编辑器，请检查终端命令")
	}
	// Set the directory before agentCommand snapshots PWD in the environment.
	dir := path
	if info, err := os.Stat(path); err == nil && !info.IsDir() {
		dir = filepath.Dir(path)
	}
	cmd := agentCommand(context.Background(), command, dir, append(args[1:], path)...)
	if cmd.Path == "" || cmd.Err != nil || !filepath.IsAbs(cmd.Path) {
		file := bundledEditor(command)
		if file == "" {
			return nil, fmt.Errorf("找不到 %s，请检查终端命令或填写可执行文件的绝对路径", application.Label)
		}
		cmd = agentCommand(context.Background(), file, dir, append(args[1:], path)...)
	}
	// RSCode's CLI can open the file in a background window. Launch Services
	// also activates it. Keep user scripts and commands with flags intact.
	if runtime.GOOS == "darwin" && len(args) == 1 && filepath.Base(command) == "rscode" {
		executable, err := filepath.EvalSymlinks(cmd.Path)
		if base, _, ok := strings.Cut(executable, "/RSCode.app/Contents/"); err == nil && ok {
			return agentCommand(context.Background(), "/usr/bin/open", dir, "-a", base+"/RSCode.app", path), nil
		}
	}
	return cmd, nil
}

func (s *AppService) OpenWorkspaceIn(ctx context.Context, repositoryPath, treeID, applicationID string) error {
	path, err := SidebarDirectory(s, ctx, repositoryPath, treeID)
	if err != nil {
		return err
	}
	return s.launchWorkspaceItem(ctx, path, applicationID)
}

func (s *AppService) OpenWorkspaceFileIn(ctx context.Context, projectPath, relative, applicationID string) error {
	paths, err := s.workspaceItemPaths(ctx, projectPath, []string{relative})
	if err != nil {
		return err
	}
	if applicationID == "file-manager" {
		return mygo.Shell.RevealItem(paths[0])
	}
	return s.launchWorkspaceItem(ctx, paths[0], applicationID)
}

func (s *AppService) launchWorkspaceItem(ctx context.Context, path, applicationID string) error {
	if applicationID == "file-manager" {
		return mygo.Shell.OpenPath(path)
	}
	apps, err := s.OpenInApplications()
	if err != nil {
		return err
	}
	for _, app := range apps {
		if app.ID != applicationID {
			continue
		}
		cmd, err := OpenInCommand(app, path)
		if err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := cmd.Start(); err != nil {
			return fmt.Errorf("无法启动 %s，请检查终端命令和执行权限", app.Label)
		}
		// Report quick CLI failures without waiting for long-running editors to close.
		done := make(chan error, 1)
		go func() { done <- cmd.Wait() }()
		select {
		case err := <-done:
			if err != nil {
				return fmt.Errorf("%s 打开失败（%v），请检查终端命令", app.Label, err)
			}
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
		return nil
	}
	return errors.New("该应用程序已移除，请重新选择")
}
