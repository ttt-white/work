package backend

import (
	"context"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

const pluginPreviewChunkLimit = 1 << 20

// These bindings belong to the workbench, never to the panel or Worker
// dispatcher. The workbench keeps the path and document behind a local fileRef.
func (s *PluginService) PreviewFile(ctx context.Context, ref PluginRef, surface, instance, path string) (WorkspaceDocument, error) {
	if _, err := s.caller(ctx); err != nil {
		return WorkspaceDocument{}, err
	}
	return s.previewFile(ctx, ref, surface, instance, path, "")
}

// ValidatePreviewFile rechecks a cached reference without fetching the body.
func (s *PluginService) ValidatePreviewFile(ctx context.Context, ref PluginRef, surface, instance, path, version string) error {
	if _, err := s.caller(ctx); err != nil {
		return err
	}
	if version == "" {
		return ErrWorkspaceFileStale
	}
	_, err := s.previewFile(ctx, ref, surface, instance, path, version)
	return err
}

func (s *PluginService) previewFile(ctx context.Context, ref PluginRef, surface, instance, path, version string) (WorkspaceDocument, error) {
	allowed := func(scope pluginScope, i PluginInstall) bool {
		f, ok := s.frames[instance]
		return ok && isPanelSurface(surface) && f.surface == surface && f.scope == scope && f.key == ref.Key && f.hash == ref.Hash &&
			f.storageField == "" && (!f.react || i.trustsReact()) && (f.chatProvider == "" || i.Trusted) &&
			i.featureEnabled(surface, f.entry) && i.granted(scope, "workspace:read")
	}
	var doc WorkspaceDocument
	err := s.withPreviewFile(ctx, ref, path, version, allowed, func(root *os.Root, name string, info os.FileInfo) error {
		if version != "" {
			return nil
		}
		var err error
		doc, err = readDocument(ctx, root, name, "", true)
		if err == nil && doc.Version != entryVersion(info, root.Name(), name) {
			return ErrWorkspaceFileStale
		}
		return err
	})
	if err != nil {
		return WorkspaceDocument{}, err
	}
	return doc, nil
}

// Only the host selects the current file and renderer. The renderer supplies
// offsets, not paths, version numbers, or a choice of plugin identity.
func (s *PluginService) ReadPreviewChunk(ctx context.Context, ref PluginRef, providerID, path, version string, offset, length int64) (string, error) {
	if _, err := s.caller(ctx); err != nil {
		return "", err
	}
	return s.readPreviewChunk(ctx, ref, providerID, path, version, offset, length)
}

var errPreviewRange = errors.New("预览读取范围无效，每次最多读取 1 MiB")

func (s *PluginService) readPreviewChunk(ctx context.Context, ref PluginRef, providerID, path, version string, offset, length int64) (string, error) {
	if offset < 0 || length < 1 || length > pluginPreviewChunkLimit {
		return "", errPreviewRange
	}
	if version == "" {
		return "", ErrWorkspaceFileStale
	}
	file := strings.ToLower(filepath.Base(path))
	allowed := func(_ pluginScope, i PluginInstall) bool {
		item, err := i.Current.Manifest.Find("previewProviders", providerID)
		if err != nil || i.Current.Manifest.Execution != "sandboxed-ui" || item.Frame != "iframe" || !i.featureEnabled(item.Kind, item.ID) {
			return false
		}
		return slices.ContainsFunc(item.Extensions, func(ext string) bool {
			return strings.HasSuffix(file, ext)
		})
	}
	var encoded string
	err := s.withPreviewFile(ctx, ref, path, version, allowed, func(root *os.Root, name string, info os.FileInfo) error {
		if offset > info.Size() {
			return errPreviewRange
		}
		f, err := root.Open(name)
		if err != nil {
			return ErrWorkspaceFileStale
		}
		defer f.Close()
		opened, err := f.Stat()
		if err != nil || !os.SameFile(info, opened) || versionWithID(opened, sessionFileID(f, opened)) != version {
			return ErrWorkspaceFileStale
		}
		data := make([]byte, min(length, info.Size()-offset))
		if _, err := f.ReadAt(data, offset); err != nil {
			return ErrWorkspaceFileStale
		}
		if end, err := f.Stat(); err != nil || versionWithID(end, sessionFileID(f, end)) != version {
			return ErrWorkspaceFileStale
		}
		encoded = base64.StdEncoding.EncodeToString(data)
		return nil
	})
	if err != nil {
		return "", err
	}
	return encoded, nil
}

// Check the owner and the file on both sides of I/O. No plugin or project
// lock is held while reading bytes. workspaceItem rejects links at any level.
func (s *PluginService) withPreviewFile(ctx context.Context, ref PluginRef, path, version string,
	allowed func(pluginScope, PluginInstall) bool,
	read func(*os.Root, string, os.FileInfo) error,
) error {
	check := func() (uint64, error) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if err := ctx.Err(); err != nil {
			return 0, err
		}
		id, native := workspaceWindowID(ctx), executionWindow(ctx)
		if native == nil || s.windows[id] != native {
			return 0, errPluginChanged
		}
		scope, i, err := s.resolveLocked(id, ref)
		if err != nil || scope.identity == "" || !allowed(scope, i) {
			return 0, errPluginChanged
		}
		return s.revisions[ref.Key], nil
	}
	revision, err := check()
	if err != nil {
		return err
	}
	p := s.app.Projects
	p.Mu.Lock()
	root, err := p.fileRoot(ctx, ref.Project)
	p.Mu.Unlock()
	if err != nil {
		return errWorkspaceChanged
	}
	defer root.Close()
	name := filepath.FromSlash(path)
	info, err := workspaceItem(root, path)
	if err != nil || !info.Mode().IsRegular() || version != "" && entryVersion(info, root.Name(), name) != version {
		return ErrWorkspaceFileStale
	}
	if err := read(root, name, info); err != nil {
		return err
	}
	if end, err := workspaceItem(root, path); err != nil || !sameFileVersion(info, end) {
		return ErrWorkspaceFileStale
	}
	if latest, err := check(); err != nil {
		return err
	} else if latest != revision {
		return errPluginChanged
	}
	return nil
}
