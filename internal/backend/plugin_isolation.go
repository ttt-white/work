package backend

import (
	"context"
	"encoding/base64"
	"errors"
	"path"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"ttjl/work/internal/plugins"
	"ttjl/work/internal/pluginwindow"
)

// Trust the current machine's live isolation probe only. Neither a package
// nor the cached catalog can carry an isolation approval across app restarts.
type pluginIsolation struct {
	manager                    *pluginwindow.Manager
	ready, checking, attempted bool
	problem                    string
	editors                    map[*pluginwindow.Editor]pluginPending
	opening                    map[editorTarget]*openingEditor
}

// Two approvals can arrive while the same WebView is loading. Reserve the
// slot before I/O, sharing only within the same workbench and plugin revision.
type editorTarget struct {
	scope                      pluginScope
	key, path, command, branch string
	revision                   uint64
}

func targetOf(r pluginPending) editorTarget {
	return editorTarget{r.scope, r.key, r.op.Path, r.op.Command, r.op.Branch, r.revision}
}

type openingEditor struct {
	done chan struct{}
	err  error
}

func (g *pluginIsolation) reserve(target editorTarget) (*openingEditor, bool, error) {
	if work := g.opening[target]; work != nil {
		return work, false, nil
	}
	if len(g.editors)+len(g.opening) >= 8 {
		return nil, false, errors.New("请先关闭其他插件编辑器窗口")
	}
	if g.opening == nil {
		g.opening = make(map[editorTarget]*openingEditor)
	}
	work := &openingEditor{done: make(chan struct{})}
	g.opening[target] = work
	return work, true, nil
}

func (g *pluginIsolation) finish(target editorTarget, err error) {
	work := g.opening[target]
	delete(g.opening, target)
	work.err = err
	close(work.done)
}

func (s *PluginService) initIsolationLocked() {
	manager, err := pluginwindow.Register()
	if err != nil {
		s.isolation.problem = err.Error()
		return
	}
	s.isolation.manager = manager
	s.isolation.editors = make(map[*pluginwindow.Editor]pluginPending)
}
func needsIsolation(m plugins.Manifest) bool {
	return m.RequiresIsolation || slices.Contains(m.Problems, plugins.IsolationRequired)
}
func adaptIsolation(r plugins.Release, ready bool) plugins.Release {
	if !needsIsolation(r.Manifest) {
		return r
	}
	m := &r.Manifest
	m.RequiresIsolation = true
	m.Problems = slices.DeleteFunc(slices.Clone(m.Problems), func(issue string) bool { return issue == plugins.IsolationRequired })
	if !ready {
		m.Problems = append(m.Problems, plugins.IsolationRequired)
	}
	return r
}
func (s *PluginService) checkIsolation(ctx context.Context) error {
	s.mu.Lock()
	gate := &s.isolation
	if gate.manager == nil || s.closed {
		s.mu.Unlock()
		return errors.New(plugins.IsolationRequired)
	}
	if gate.ready {
		s.mu.Unlock()
		return nil
	}
	if gate.checking {
		s.mu.Unlock()
		return errors.New("正在验证本机 WebView 隔离能力")
	}
	gate.checking = true
	gate.attempted = true
	s.notifyLocked()
	s.mu.Unlock()
	err := gate.manager.Verify(ctx)
	s.mu.Lock()
	defer s.mu.Unlock()
	gate.checking = false
	if s.closed {
		return errPluginDesktop
	}
	if err != nil {
		gate.problem = err.Error()
		s.logLocked("", "独立窗口未启用 "+err.Error())
	} else {
		gate.ready = true
		gate.problem = ""
		s.logLocked("", "本机 WebView 通过独立会话、宿主调用、网络策略和文档传输检查")
		db := s.nextLocked()
		for key, i := range db.Installed {
			i.Current = adaptIsolation(i.Current, true)
			db.Installed[key] = i
		}
		s.db = db
	}
	s.notifyLocked()
	return err
}
func (s *PluginService) CheckIsolation(ctx context.Context) error {
	if _, err := s.caller(ctx); err != nil {
		return err
	}
	return s.checkIsolation(ctx)
}
func (s *PluginService) resumeEditorsLocked() {
	g := &s.isolation
	if g.manager == nil || g.attempted || g.checking || g.ready {
		return
	}
	for _, i := range s.db.Installed {
		if i.Enabled && needsIsolation(i.Current.Manifest) {
			g.attempted = true
			s.wg.Go(func() { _ = s.checkIsolation(s.ctx) })
			return
		}
	}
}
func (s *PluginService) stopEditorsLocked(match func(pluginPending) bool) {
	for e, r := range s.isolation.editors {
		if match(r) {
			delete(s.isolation.editors, e)
			if s.closed {
				go e.Destroy()
			} else {
				go e.Retire()
			}
		}
	}
}

// ExportDraft is a workbench-only recovery action. A plugin never receives
// the destination, nor can it choose or replace an existing file.
func (s *PluginService) ExportDraft(ctx context.Context, name string, binary bool, data string) (bool, error) {
	if _, err := s.caller(ctx); err != nil {
		return false, err
	}
	content, err := pluginContent(data, binary)
	if err != nil {
		return false, err
	}
	return pluginwindow.ExportDraft(mygo.CallerWindow(ctx), name, content)
}

func (s *PluginService) OpenIsolated(ctx context.Context, token string) (result error) {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	r, err := s.takeLocked(id, token, "open")
	if err != nil {
		s.mu.Unlock()
		return err
	}
	manager := s.isolation.manager
	i := s.db.Installed[r.key]
	if manager == nil || !s.isolation.ready {
		s.mu.Unlock()
		return errors.New(plugins.IsolationRequired)
	}
	target := targetOf(r)
	for editor, bound := range s.isolation.editors {
		if targetOf(bound) == target && !editor.Window().IsDestroyed() {
			s.mu.Unlock()
			editor.Window().Show()
			editor.Window().Focus()
			return nil
		}
	}
	work, start, err := s.isolation.reserve(target)
	s.mu.Unlock()
	if err != nil {
		return err
	}
	if !start {
		select {
		case <-work.done:
			if work.err != nil {
				return work.err
			}
			return s.recheck(r)
		case <-ctx.Done():
			return ctx.Err()
		case <-s.ctx.Done():
			return errPluginDesktop
		}
	}
	defer func() {
		s.mu.Lock()
		s.isolation.finish(target, result)
		s.mu.Unlock()
	}()
	doc, err := s.pluginDocument(ctx, r, true)
	if err != nil {
		return err
	}
	release, tree, err := i.Current.Verify(s.versions)
	if err != nil {
		return err
	}
	c, err := release.Manifest.Find("customEditors", r.op.Command)
	if err != nil || c.Frame != "isolated" {
		return errPluginChanged
	}
	b, err := pluginContent(doc.Data, doc.Bytes)
	if err != nil {
		return err
	}
	source := mygo.CallerWindow(ctx)
	owner := context.WithoutCancel(ctx)
	version := doc.Version
	options := pluginwindow.Options{Title: path.Base(doc.Path) + " · " + release.Manifest.Name, Name: r.key + " " + release.Manifest.Version + "\n" + r.scope.path + "/" + doc.Path, Entry: c.Entry, FileType: strings.TrimPrefix(strings.ToLower(path.Ext(doc.Path)), "."), Data: b, Files: tree.Files, Binary: doc.Bytes}
	options.Save = func(data []byte) error {
		// Called by the native dialog with its captured buffer only. The page
		// never supplies the destination, approval ID, branch or disk version.
		if source.IsDestroyed() {
			return errPluginDesktop
		}
		op := r
		op.op.Kind = "save"
		op.op.Version = version
		op.expires = time.Now().Add(30 * time.Second)
		if doc.Bytes {
			op.op.Data = base64.StdEncoding.EncodeToString(data)
		} else {
			op.op.Data = string(data)
		}
		saveCtx, cancel := context.WithTimeout(owner, 30*time.Second)
		defer cancel()
		if err := s.recheck(op); err != nil {
			return err
		}
		saved, err := s.pluginDocument(saveCtx, op, true)
		if err != nil {
			return err
		}
		version = saved.Version
		s.mu.Lock()
		s.logLocked(r.key, "已在独立窗口确认保存文件")
		s.mu.Unlock()
		return nil
	}
	deadline, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if err = s.recheck(r); err != nil {
		return err
	}
	e, err := manager.Open(deadline, options)
	if err != nil {
		return err
	}
	s.mu.Lock()
	if err = s.recheckLocked(r); err != nil || source.IsDestroyed() || e.Window().IsDestroyed() {
		s.mu.Unlock()
		e.Destroy()
		return errPluginChanged
	}
	s.isolation.editors[e] = r
	s.wg.Go(func() {
		select {
		case <-e.Closed():
		case <-s.ctx.Done():
		}
		s.mu.Lock()
		delete(s.isolation.editors, e)
		s.mu.Unlock()
	})
	s.mu.Unlock()
	e.Window().Show()
	e.Window().Focus()
	return nil
}
