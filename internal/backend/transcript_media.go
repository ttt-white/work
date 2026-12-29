package backend

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"

	"github.com/egoist/mygo"
	_ "golang.org/x/image/webp"
)

func isTranscriptRasterMIME(mime string) bool {
	return mime == "image/png" || mime == "image/jpeg" || mime == "image/gif" || mime == "image/webp"
}

func validTranscriptImage(data []byte, mime string) bool {
	if !isTranscriptRasterMIME(mime) || http.DetectContentType(data) != mime {
		return false
	}
	config, _, err := image.DecodeConfig(bytes.NewReader(data))
	return err == nil && config.Width > 0 && config.Height > 0 && int64(config.Width)*int64(config.Height) <= 32_000_000
}

func verifiedToolImage(encoded, mime string) bool {
	data, err := base64.StdEncoding.DecodeString(encoded)
	return err == nil && validTranscriptImage(data, mime)
}

// ReadTranscriptImage admits only bounded raster images inside registered projects or local temp directories.
func (s *AppService) ReadTranscriptImage(ctx context.Context, projectPath, source string) (string, error) {
	return s.transcriptImage(ctx, projectPath, source, false, false)
}

// OpenTranscriptImage uses the same raster-only authority as transcript previews.
func (s *AppService) OpenTranscriptImage(ctx context.Context, projectPath, source string, reveal bool) error {
	_, err := s.transcriptImage(ctx, projectPath, source, true, reveal)
	return err
}

func (s *AppService) transcriptImage(ctx context.Context, projectPath, source string, open, reveal bool) (string, error) {
	unavailable := errors.New("本地图片不可用")
	if ctx.Err() != nil || source == "" || len(source) > 4096 || strings.ContainsRune(source, 0) {
		return "", unavailable
	}
	if strings.HasPrefix(strings.ToLower(source), "file:") {
		u, err := url.Parse(source)
		if err != nil || u.Opaque != "" || (u.Host != "" && !strings.EqualFold(u.Host, "localhost")) || u.User != nil || u.RawQuery != "" || u.Fragment != "" || !strings.HasPrefix(u.Path, "/") {
			return "", unavailable
		}
		source = u.Path
		if runtime.GOOS == "windows" && strings.HasPrefix(source, "/") && filepath.VolumeName(source[1:]) != "" {
			source = source[1:]
		}
	} else {
		decoded, err := url.PathUnescape(source)
		if err != nil {
			return "", unavailable
		}
		source = decoded
	}
	p := s.Projects
	p.Mu.Lock()
	allowedProject := projectPath != "" && slices.Contains(p.Paths, projectPath)
	p.Mu.Unlock()
	if strings.ContainsRune(source, 0) || strings.HasPrefix(source, "//") || strings.HasPrefix(source, `\\`) ||
		(!filepath.IsAbs(source) && (!allowedProject || filepath.VolumeName(source) != "")) {
		return "", unavailable
	}
	if !filepath.IsAbs(source) {
		source = filepath.Join(projectPath, source)
	}
	resolved, err := filepath.EvalSymlinks(source)
	if err != nil || !filepath.IsAbs(resolved) {
		return "", unavailable
	}
	roots := []string{os.TempDir()}
	if runtime.GOOS != "windows" {
		roots = append(roots, "/tmp")
	}
	if allowedProject {
		roots = append(roots, projectPath)
	}
	for _, candidate := range roots {
		canonical, err := filepath.EvalSymlinks(candidate)
		if err != nil || canonical == filepath.VolumeName(canonical)+string(filepath.Separator) {
			continue
		}
		rel, err := filepath.Rel(canonical, resolved)
		if err != nil || rel == "." || !filepath.IsLocal(rel) {
			continue
		}
		private := false
		for _, part := range strings.Split(filepath.ToSlash(rel), "/") {
			lower := strings.ToLower(part)
			if lower == ".git" || lower == ".ssh" || lower == ".gnupg" || lower == ".aws" || lower == ".kube" || strings.HasPrefix(lower, ".env") {
				private = true
				break
			}
		}
		if private {
			continue
		}
		data, mime, err := readTranscriptRaster(canonical, rel, unavailable)
		if err != nil {
			return "", err
		}
		if open {
			// The desktop chooses an app using the filename as well as the bytes.
			// Do not launch a file with a non-image type, even when its header is a raster.
			if !reveal && !TranscriptRasterExtensionMatches(resolved, mime) {
				return "", unavailable
			}
			if reveal {
				return "", mygo.Shell.RevealItem(resolved)
			}
			return "", mygo.Shell.OpenPath(resolved)
		}
		return previewContent(ctx, mime, data), nil
	}
	return "", unavailable
}

func TranscriptRasterExtensionMatches(path, mime string) bool {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".png":
		return mime == "image/png"
	case ".jpg", ".jpeg":
		return mime == "image/jpeg"
	case ".gif":
		return mime == "image/gif"
	case ".webp":
		return mime == "image/webp"
	default:
		return false
	}
}

func readTranscriptRaster(path, rel string, unavailable error) ([]byte, string, error) {
	const limit = 8 << 20
	root, err := os.OpenRoot(path)
	if err != nil {
		return nil, "", unavailable
	}
	defer root.Close()
	info, err := root.Stat(rel)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
		return nil, "", unavailable
	}
	file, err := root.Open(rel)
	if err != nil {
		return nil, "", unavailable
	}
	defer file.Close()
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(info, opened) {
		return nil, "", unavailable
	}
	if opened.Size() > limit {
		return nil, "", unavailable
	}
	data := make([]byte, opened.Size())
	if _, err = io.ReadFull(file, data); err != nil {
		return nil, "", unavailable
	}
	if after, err := file.Stat(); err != nil || !sameFileVersion(after, opened) {
		return nil, "", unavailable
	}
	mime := http.DetectContentType(data)
	if !validTranscriptImage(data, mime) {
		return nil, "", unavailable
	}
	return data, mime, nil
}

func (s *AppService) RemoveRecentProject(path string) error {
	defer s.trackPluginProjectRemovals()()
	p := s.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.hasSelection(path) {
		return errors.New("不能移除仍在窗口中打开的项目")
	}
	if !slices.Contains(p.Paths, path) {
		return errors.New("项目不在最近列表中")
	}
	if p.hasTurnsAt(path) {
		return errors.New("请先停止此项目中正在运行的对话，再移除项目")
	}
	paths := make([]string, 0, len(p.Paths)-1)
	for _, existing := range p.Paths {
		if existing != path {
			paths = append(paths, existing)
		}
	}
	if err := p.SaveSelection(paths, p.Current); err != nil {
		return errors.New("无法保存最近项目，请检查配置目录权限")
	}
	p.Paths = paths
	p.forgetProject(path)
	return nil
}

// OpenProjectItem opens or reveals a file that resolves inside a registered project.
func (s *AppService) OpenProjectItem(projectPath, source string, reveal bool) error {
	if source == "" || len(source) > 4096 || strings.ContainsRune(source, 0) {
		return errors.New("项目文件不可用")
	}
	p := s.Projects
	p.Mu.Lock()
	allowed := slices.Contains(p.Paths, projectPath)
	p.Mu.Unlock()
	if !allowed || !filepath.IsAbs(projectPath) {
		return errors.New("项目未授权")
	}
	if !filepath.IsAbs(source) {
		source = filepath.Join(projectPath, source)
	}
	root, err := filepath.EvalSymlinks(projectPath)
	if err != nil {
		return errors.New("项目目录不可用")
	}
	target, err := filepath.EvalSymlinks(source)
	if err != nil {
		return errors.New("文件不存在或不可用")
	}
	rel, err := filepath.Rel(root, target)
	if err != nil || (rel != "." && !filepath.IsLocal(rel)) {
		return errors.New("只能打开项目内文件")
	}
	info, err := os.Stat(target)
	if err != nil || (!info.Mode().IsRegular() && !info.IsDir()) {
		return errors.New("只能打开项目内文件或文件夹")
	}
	if reveal {
		return mygo.Shell.RevealItem(target)
	}
	return mygo.Shell.OpenPath(target)
}
