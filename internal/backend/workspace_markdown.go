package backend

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

const MarkdownTemplateRoot = ".orca/templates"

type MarkdownDocument struct {
	Path string `json:"path"`
	// Only a newly allocated blank document gets a cleanup receipt.
	Receipt string `json:"receipt,omitempty"`
}

type blankDocument struct {
	owner int
	scope WorkspaceFileScope
	path  string
	info  os.FileInfo
}

func isMarkdownFile(path string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".md", ".mdx", ".markdown":
		return true
	}
	return false
}

func (s *AppService) MarkdownTemplates(ctx context.Context, projectPath string) ([]string, error) {
	p := s.Projects
	p.Mu.Lock()
	root, err := p.fileRoot(ctx, projectPath)
	p.Mu.Unlock()
	if err != nil {
		return nil, err
	}
	defer root.Close()
	templates := []string{}
	for _, part := range []string{".orca", MarkdownTemplateRoot} {
		info, e := root.Lstat(part)
		if errors.Is(e, os.ErrNotExist) || e == nil && !info.IsDir() {
			return templates, nil
		}
		if e != nil {
			return nil, e
		}
	}
	var visit func(string, int) error
	visit = func(relative string, depth int) error {
		if depth > 8 || len(templates) >= 100 {
			return nil
		}
		dir, err := workspaceDirectory(root, relative)
		if err != nil {
			return err
		}
		rows, err := dir.ReadDir(-1)
		dir.Close()
		if err != nil {
			return err
		}
		slices.SortFunc(rows, func(a, b os.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
		for _, row := range rows {
			if err := ctx.Err(); err != nil {
				return err
			}
			if len(templates) >= 100 {
				break
			}
			path := relative + "/" + row.Name()
			if _, err := validateRelativeGitPath(path); err != nil || row.Type()&os.ModeSymlink != 0 {
				continue
			}
			if row.IsDir() {
				if row.Name() != "node_modules" {
					if err := visit(path, depth+1); err != nil {
						return err
					}
				}
				continue
			}
			if row.Type().IsRegular() && isMarkdownFile(path) {
				templates = append(templates, strings.TrimPrefix(path, MarkdownTemplateRoot+"/"))
			}
		}
		return nil
	}
	if err := visit(MarkdownTemplateRoot, 0); err != nil {
		return nil, err
	}
	return templates, nil
}

var markdownVariable = regexp.MustCompile(`\{\{\s*(title|filename|date|time|datetime)\s*\}\}`)

func ApplyMarkdownTemplate(template, name string, now time.Time) string {
	title := strings.ReplaceAll(strings.TrimSuffix(name, ".md"), "-", " ")
	values := map[string]string{"title": "U" + title[1:], "filename": name, "date": now.Format("2006-01-02"), "time": now.Format("15:04"), "datetime": now.Format("2006-01-02 15:04")}
	return markdownVariable.ReplaceAllStringFunc(template, func(key string) string { return values[strings.TrimSpace(key[2:len(key)-2])] })
}

func (s *AppService) CreateMarkdown(ctx context.Context, scope WorkspaceFileScope, template string) (MarkdownDocument, error) {
	var doc MarkdownDocument
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	root, err := p.writableRoot(ctx, scope)
	if err != nil {
		return doc, err
	}
	defer root.Close()
	var source string
	if template != "" {
		parts := strings.Split(template, "/")
		if !isMarkdownFile(template) || len(parts) > 9 || slices.Contains(parts, "node_modules") {
			return doc, errors.New("Markdown 模板无效")
		}
		path := MarkdownTemplateRoot + "/" + template
		if _, err := workspaceItem(root, path); err != nil {
			return doc, err
		}
		source, err = readWorkspaceText(ctx, root, path)
		if err != nil {
			return doc, err
		}
	}
	now := time.Now()
	for n := 1; n <= 100; n++ {
		if err := ctx.Err(); err != nil {
			return doc, err
		}
		name := "untitled.md"
		if n > 1 {
			name = fmt.Sprintf("untitled-%d.md", n)
		}
		content := ApplyMarkdownTemplate(source, name, now)
		if len(content) > 2<<20 {
			return doc, errors.New("模板生成的文档超过 2 MB")
		}
		info, err := exclusiveWorkspaceFile(root, name, 0666, strings.NewReader(content))
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return doc, err
		}
		doc.Path = name
		if template == "" {
			if p.blanks == nil {
				p.blanks = map[string]blankDocument{}
			}
			doc.Receipt = rand.Text()
			p.blanks[doc.Receipt] = blankDocument{workspaceWindowID(ctx), scope, name, info}
		}
		return doc, nil
	}
	return doc, errors.New("无法创建未命名文档，已有 100 个同名文件")
}

// Only discard the empty item we exclusively created. A save, an external
// replacement, a changed branch or a different window invalidates the receipt.
func (s *AppService) FinishBlankMarkdown(ctx context.Context, receipt string, discard bool) error {
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	blank, ok := p.blanks[receipt]
	if !ok || blank.owner != workspaceWindowID(ctx) {
		return nil
	}
	delete(p.blanks, receipt)
	if !discard {
		return nil
	}
	root, err := p.writableRoot(ctx, blank.scope)
	if err != nil {
		return err
	}
	defer root.Close()
	actual, err := root.Lstat(blank.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !sameFileVersion(actual, blank.info) || actual.Size() != 0 {
		return nil
	}
	return root.Remove(blank.path)
}

func (s *AppService) ChooseMarkdown(ctx context.Context, projectPath string) (string, error) {
	p := s.Projects
	p.Mu.Lock()
	root, err := p.fileRoot(ctx, projectPath)
	p.Mu.Unlock()
	if err != nil {
		return "", err
	}
	defer root.Close()
	selected, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Title: "打开 Markdown", DefaultPath: projectPath, Filters: []mygo.FileFilter{{Name: "Markdown", Extensions: []string{"md", "mdx", "markdown"}}}})
	if err != nil || len(selected) == 0 {
		return "", err
	}
	return SelectedMarkdownPath(root, selected[0])
}

func SelectedMarkdownPath(root *os.Root, path string) (string, error) {
	canonical, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	rel, err := filepath.Rel(root.Name(), canonical)
	if err != nil || !filepath.IsLocal(rel) || !isMarkdownFile(rel) {
		return "", errors.New("请选择当前工作区内的 Markdown 文件")
	}
	relative := filepath.ToSlash(rel)
	info, err := workspaceItem(root, relative)
	if err != nil || info.IsDir() {
		return "", errors.New("请选择当前工作区内的 Markdown 文件")
	}
	return relative, nil
}

// ChooseMarkdownImage copies only the raster selected in the native chooser.
// Keep the original name for Markdown, without overwriting a sibling file.
func (s *AppService) ChooseMarkdownImage(ctx context.Context, scope WorkspaceFileScope, document string) (string, error) {
	if _, err := validateRelativeGitPath(document); err != nil || !isMarkdownFile(document) {
		return "", errors.New("请选择 Markdown 文件")
	}
	if err := s.checkGitWorkspace(ctx, scope.Path); err != nil {
		return "", err
	}
	selected, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mygo.CallerWindow(ctx), Title: "插入图像", DefaultPath: scope.Path, Filters: []mygo.FileFilter{{Name: "图片", Extensions: []string{"png", "jpg", "jpeg", "gif", "webp"}}}})
	if err != nil || len(selected) == 0 {
		return "", err
	}
	return ImportMarkdownImage(s, ctx, scope, document, selected[0])
}

func ImportMarkdownImage(s *AppService, ctx context.Context, scope WorkspaceFileScope, document, selected string) (string, error) {
	unavailable := errors.New("请选择不超过 8 MB 的 PNG、JPEG、GIF 或 WebP 图片")
	name := filepath.Base(selected)
	if !filepath.IsAbs(selected) || !isMarkdownFile(document) || strings.HasPrefix(name, ".") {
		return "", unavailable
	}
	data, mime, err := readTranscriptRaster(filepath.Dir(selected), name, unavailable)
	if err != nil || !TranscriptRasterExtensionMatches(name, mime) {
		return "", unavailable
	}
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	root, err := p.writableRoot(ctx, scope)
	if err != nil {
		return "", err
	}
	defer root.Close()
	if info, err := workspaceItem(root, document); err != nil || !info.Mode().IsRegular() {
		return "", ErrWorkspaceFileStale
	}
	for n := 0; n <= 100; n++ {
		if err = ctx.Err(); err != nil {
			return "", err
		}
		candidate := name
		if n > 0 {
			candidate = copyCandidate(name, n)
		}
		destination := filepath.ToSlash(filepath.Join(filepath.Dir(document), candidate))
		if _, err = validateRelativeGitPath(destination); err != nil {
			return "", err
		}
		if _, err = exclusiveWorkspaceFile(root, destination, 0666, bytes.NewReader(data)); errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		return candidate, nil
	}
	return "", errors.New("无法分配图像文件名")
}
