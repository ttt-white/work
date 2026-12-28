package backend

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
	"ttjl/work/packages/plugin-sdk"
)

// DownloadSDK exports the built-in kit even when there is no open project.
func (s *PluginService) DownloadSDK(ctx context.Context) (string, error) {
	if _, err := s.caller(ctx); err != nil {
		return "", err
	}
	name, data, err := pluginsdk.Archive()
	if err != nil {
		return "", err
	}
	path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent: mygo.CallerWindow(ctx), Title: "下载插件公共包", DefaultPath: name, CreateDirectories: true,
		Filters: []mygo.FileFilter{{Name: "ZIP 压缩包", Extensions: []string{"zip"}}},
	})
	if err != nil || path == "" {
		return "", err
	}
	if _, err := s.caller(ctx); err != nil {
		return "", err
	}
	if !strings.EqualFold(filepath.Ext(path), ".zip") {
		return "", errors.New("请使用 .zip 扩展名保存插件公共包")
	}
	if err := writeAppSettings(path, data); err != nil {
		return "", err
	}
	return path, nil
}

type PluginScaffold struct {
	Project   string `json:"project"`
	Identity  string `json:"identity"`
	Epoch     string `json:"epoch"`
	ID        string `json:"id"`
	Name      string `json:"name"`
	MenuFrame string `json:"menuFrame,omitempty"`
}

// CreatePlugin only creates source files. Loading them still requires Inspect
// and a separate installation review, even for a freshly generated template.
func (s *PluginService) CreatePlugin(ctx context.Context, input PluginScaffold) (string, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return "", err
	}
	return s.app.Projects.createPlugin(ctx, id, input)
}

func (p *ProjectStore) createPlugin(ctx context.Context, window int, input PluginScaffold) (string, error) {
	files, err := plugins.StarterFiles(input.ID, strings.TrimSpace(input.Name), input.MenuFrame)
	if err != nil {
		return "", err
	}
	p.Mu.Lock()
	defer p.Mu.Unlock()
	scope := p.pluginScopeLocked(window)
	if scope.identity == "" || input.Project != scope.path || input.Identity != scope.identity || input.Epoch != scope.epoch {
		return "", errPluginChanged
	}
	if p.hasTurnsAt(scope.path) {
		return "", errors.New("请先停止当前对话，再修改文件")
	}
	root, err := p.fileRoot(ctx, scope.path)
	if err != nil {
		return "", err
	}
	defer root.Close()
	if err := root.Mkdir("plugins", 0755); err != nil && !errors.Is(err, os.ErrExist) {
		return "", err
	}
	dir, err := workspaceDirectory(root, "plugins")
	if err != nil {
		return "", err
	}
	defer dir.Close()
	// Publish a complete directory without ever replacing a project file or link.
	stage := ".work-import-" + rand.Text()
	tmp := filepath.Join("plugins", stage)
	if err := root.Mkdir(tmp, 0700); err != nil {
		return "", err
	}
	defer root.RemoveAll(tmp)
	for path, data := range files {
		dest := filepath.Join(tmp, filepath.FromSlash(path))
		if err := root.MkdirAll(filepath.Dir(dest), 0700); err != nil {
			return "", err
		}
		if _, err := exclusiveWorkspaceFile(root, dest, 0644, bytes.NewReader(data)); err != nil {
			return "", err
		}
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := moveExclusive(dir, stage, dir, input.ID); err != nil {
		if errors.Is(err, os.ErrExist) {
			return "", errors.New("同名插件目录已存在，请更换插件 ID 或加载已有目录")
		}
		return "", err
	}
	return filepath.Join(scope.path, "plugins", input.ID), nil
}
