package backend

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

const (
	editorTextLimit    = 2 << 20
	editorMediaLimit   = 8 << 20
	editorExcerptLimit = 128 << 10
)

// Content is either editable UTF-8, an explicitly read-only excerpt, or a
// validated media data URL or short-lived local preview ticket. Never return raw binary bytes to a text editor.
type WorkspaceDocument struct {
	Identity string `json:"identity,omitempty"`
	Kind     string `json:"kind"`
	Size     int64  `json:"size"`
	Version  string `json:"version"`
	Content  string `json:"content"`
	Linked   bool   `json:"linked,omitempty"`
}

// ReadEditorDocument allows an open preview to avoid re-encoding unchanged
// media. All reads use the same project boundary as the text editor.
func (s *AppService) ReadEditorDocument(ctx context.Context, projectPath, relativePath, knownVersion string) (WorkspaceDocument, error) {
	linked, alias, linkErr := s.linkedPath(ctx, projectPath, relativePath)
	if linkErr != nil {
		return WorkspaceDocument{}, linkErr
	}
	if linked != nil {
		defer linked.Close()
		if _, err := workspaceItem(linked, alias); err != nil {
			return WorkspaceDocument{}, err
		}
		doc, err := readDocument(ctx, linked, alias, knownVersion, true)
		doc.Linked = true
		return doc, err
	}
	dir, name, err := s.projectFileRoot(ctx, projectPath, relativePath)
	if err != nil {
		return WorkspaceDocument{}, err
	}
	defer dir.Close()
	doc, err := readDocument(ctx, dir, name, knownVersion, true)
	doc.Linked = filepath.ToSlash(name) != relativePath
	if err == nil && doc.Kind == "text" && !doc.Linked {
		doc.Identity, err = automationIdentity(projectPath, projectPath)
		if err == nil {
			info, e := dir.Stat(".")
			current, e2 := os.Stat(projectPath)
			if e != nil || e2 != nil || !os.SameFile(info, current) {
				return WorkspaceDocument{}, errWorkspaceChanged
			}
		}
	}
	return doc, err
}

func readWorkspaceText(ctx context.Context, root *os.Root, name string) (string, error) {
	doc, err := readDocument(ctx, root, name, "", false)
	return doc.Content, err
}

// An explorer drag may attach only a regular image in the active workspace.
// In particular, an editor's read-only link grant is not an attachment grant.
func (s *AppService) ReadWorkspaceDragImage(ctx context.Context, scope WorkspaceFileScope, path, version string) (WorkspaceDocument, error) {
	p := s.Projects
	p.Mu.Lock()
	root, err := p.fileRoot(ctx, scope.Path)
	p.Mu.Unlock()
	if err != nil {
		return WorkspaceDocument{}, err
	}
	defer root.Close()
	if branch, detached := CurrentBranch(ctx, root.Name()); branch != scope.Branch || detached != scope.Detached {
		return WorkspaceDocument{}, errWorkspaceChanged
	}
	if _, err := workspaceItem(root, path); err != nil {
		return WorkspaceDocument{}, err
	}
	doc, err := readDocument(ctx, root, filepath.FromSlash(path), "", true)
	if err != nil {
		return WorkspaceDocument{}, err
	}
	if version != "" && doc.Version != version {
		return WorkspaceDocument{}, ErrWorkspaceFileStale
	}
	if doc.Kind != "image" {
		return WorkspaceDocument{}, errors.New("请选择不超过 8 MB 的有效图片")
	}
	return doc, ctx.Err()
}

func readDocument(ctx context.Context, root *os.Root, name, knownVersion string, preview bool) (WorkspaceDocument, error) {
	var doc WorkspaceDocument
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() {
		return doc, errors.New("只能预览普通文件")
	}
	size := info.Size()
	if !preview && size > editorTextLimit {
		return doc, errors.New("文件过大（超过 2 MB），暂不支持预览")
	}
	if err := ctx.Err(); err != nil {
		return doc, errors.New("读取已取消")
	}
	version := entryVersion(info, root.Name(), name)
	if preview && knownVersion == version {
		return WorkspaceDocument{Kind: "unchanged", Version: version, Size: size}, nil
	}
	f, err := root.Open(name)
	if err != nil {
		return doc, errors.New("无法读取文件，请检查权限后重试")
	}
	defer f.Close()
	if opened, err := f.Stat(); err != nil || !os.SameFile(info, opened) || versionWithID(opened, sessionFileID(f, opened)) != version {
		return doc, ErrWorkspaceFileStale
	}
	limit := size
	if size > editorTextLimit {
		limit = editorExcerptLimit
	}
	data := make([]byte, limit)
	if _, err = io.ReadFull(f, data); err != nil {
		return doc, ErrWorkspaceFileStale
	}
	mime := http.DetectContentType(data)
	// Some magic strings (such as ID3 and GIF89a) also start ordinary text.
	// A signature on its own must not turn that text into a media player.
	binary := bytes.IndexByte(data, 0) >= 0 || !utf8.Valid(data)
	raster := binary && isTranscriptRasterMIME(mime)
	pdf := mime == "application/pdf" && bytes.HasPrefix(data, []byte("%PDF-"))
	media := binary && (mime == "video/mp4" || mime == "video/webm" || mime == "audio/mpeg" || mime == "audio/wave" || mime == "application/ogg")
	if preview && (raster || media || pdf) && size > limit && size <= editorMediaLimit {
		whole := make([]byte, size)
		copy(whole, data)
		if _, err = io.ReadFull(f, whole[limit:]); err != nil {
			return doc, ErrWorkspaceFileStale
		}
		data = whole
	}
	if ctx.Err() != nil {
		return doc, errors.New("读取已取消")
	}
	if end, err := f.Stat(); err != nil || versionWithID(end, sessionFileID(f, end)) != version {
		return doc, ErrWorkspaceFileStale
	}
	doc = WorkspaceDocument{Kind: "binary", Size: size, Version: version}
	if preview && (raster || media || pdf) {
		if size > editorMediaLimit {
			doc.Kind = "oversized"
			return doc, nil
		}
		if pdf {
			doc.Kind = "pdf"
		} else if raster {
			if !validTranscriptImage(data, mime) {
				return doc, nil
			}
			doc.Kind = "image"
		} else {
			if mime == "application/ogg" {
				mime = "audio/ogg"
			}
			doc.Kind = strings.SplitN(mime, "/", 2)[0]
		}
		doc.Content = previewContent(ctx, mime, data)
		return doc, nil
	}
	if size > editorTextLimit {
		// Drop only an incomplete final UTF-8 sequence at the byte boundary.
		start := len(data) - 1
		for start > len(data)-utf8.UTFMax && !utf8.RuneStart(data[start]) {
			start--
		}
		if !utf8.FullRune(data[start:]) {
			data = data[:start]
		}
	}
	if pdf || bytes.IndexByte(data, 0) >= 0 || !utf8.Valid(data) {
		if !preview {
			return WorkspaceDocument{}, errors.New("二进制文件暂不支持预览")
		}
		return doc, nil
	}
	doc.Kind = "text"
	if size > editorTextLimit {
		doc.Kind = "excerpt"
	}
	doc.Content = string(data)
	return doc, nil
}
