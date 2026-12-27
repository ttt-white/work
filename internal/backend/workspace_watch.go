package backend

import (
	"context"
	"errors"
	"io"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

type WorkspaceFileEvent struct {
	Op       string `json:"op"`
	Path     string `json:"path"`
	Previous string `json:"previous"`
}

// A watcher owns one visible directory, never a recursive scan of a chosen
// project (which may be a home directory). A channel close cancels the watch.
func (s *AppService) WatchWorkspaceDirectory(ctx context.Context, projectPath, relative string, events *mygo.Channel[[]WorkspaceFileEvent]) error {
	return s.watchDirectory(ctx, projectPath, relative, events.Send)
}

func (s *AppService) watchDirectory(ctx context.Context, projectPath, relative string, send func([]WorkspaceFileEvent) error) error {
	p := s.Projects
	p.Mu.Lock()
	root, err := p.fileRoot(ctx, projectPath)
	p.Mu.Unlock()
	if err != nil {
		return err
	}
	defer root.Close()
	dir, err := workspaceDirectory(root, relative)
	if err != nil {
		return err
	}
	dir.Close()
	watch, err := mygo.WatchFiles(ctx, filepath.Join(root.Name(), relative), mygo.FileWatchOptions{Debounce: 125 * time.Millisecond, PollInterval: 2 * time.Second, Ignore: func(path string, _ bool) bool {
		return strings.EqualFold(path, ".git") || workspaceTemporaryName(path)
	}})
	if err != nil {
		return err
	}
	defer watch.Close()
	// Close the race between the first listing and enrolling in OS events.
	if err := send([]WorkspaceFileEvent{}); err != nil {
		return err
	}
	for {
		batch, err := watch.Next(ctx)
		if ctx.Err() != nil || errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		p.Mu.Lock()
		current := p.activePath(ctx) == projectPath
		p.Mu.Unlock()
		if !current {
			return nil
		}
		rows := make([]WorkspaceFileEvent, 0, len(batch))
		for _, item := range batch {
			row := WorkspaceFileEvent{Op: string(item.Op), Path: filepath.ToSlash(filepath.Join(relative, item.Path))}
			if item.OldPath != "" {
				row.Previous = filepath.ToSlash(filepath.Join(relative, item.OldPath))
			}
			rows = append(rows, row)
		}
		if err := send(rows); err != nil {
			return err
		}
	}
}

// Each long poll reopens a host-side watcher. An empty batch makes the
// client revalidate after a timeout or after reattaching to a new connection.
func (s *AppService) remoteDirectoryChanges(ctx context.Context, project, relative string) ([]WorkspaceFileEvent, error) {
	poll, stop := context.WithTimeout(ctx, 18*time.Second)
	defer stop()
	var changes []WorkspaceFileEvent
	err := s.watchDirectory(poll, project, relative, func(rows []WorkspaceFileEvent) error {
		if len(rows) > 0 {
			changes = rows
			stop()
		}
		return nil
	})
	if err != nil && poll.Err() == nil {
		return nil, err
	}
	return changes, ctx.Err()
}
