package backend

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

// Pointer fields preserve explicit false and merge only the supplied fields.
type PluginTrayUpdate struct {
	ID      string
	Title   *string
	Tooltip *string
	Enabled *bool
	Visible *bool
	Checked *bool
}
type pluginTrayItem struct {
	id, title, tooltip, command string
	enabled, checked, checkable bool
	worker                      *pluginWorker
}
type pluginTrayGroup struct {
	key, hash, name, problem string
	items                    []pluginTrayItem
}
type pluginTraySnapshot struct{ groups []pluginTrayGroup }

func trayText(s string, max int) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= max && !strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) })
}
func (w *pluginWorker) updateTrayLocked(raw json.RawMessage) (any, error) {
	var v PluginTrayUpdate
	if len(raw) > 4096 || json.Unmarshal(raw, &v) != nil || v.Title != nil && !trayText(*v.Title, 128) || v.Tooltip != nil && *v.Tooltip != "" && !trayText(*v.Tooltip, 256) {
		return nil, errors.New("菜单栏参数无效")
	}
	if !w.application || w.manifest.Service == nil {
		return nil, errors.New("菜单栏需要应用级插件服务")
	}
	if _, err := w.manifest.Find("trayItems", v.ID); err != nil {
		return nil, err
	}
	if w.tray == nil {
		w.tray = map[string]PluginTrayUpdate{}
	}
	p := w.tray[v.ID]
	p.ID = v.ID
	if v.Title != nil {
		p.Title = v.Title
	}
	if v.Tooltip != nil {
		p.Tooltip = v.Tooltip
	}
	if v.Enabled != nil {
		p.Enabled = v.Enabled
	}
	if v.Visible != nil {
		p.Visible = v.Visible
	}
	if v.Checked != nil {
		p.Checked = v.Checked
	}
	w.tray[v.ID] = p
	w.owner.refreshTrayLocked()
	return map[string]bool{"ok": true}, nil
}

// Registry and Worker state are read only off the UI thread. Native callbacks
// consume an immutable snapshot and never wait for registry I/O or RPCs.
func (s *PluginService) buildTrayLocked() *pluginTraySnapshot {
	snapshot := &pluginTraySnapshot{}
	if s.closed {
		return snapshot
	}
	for key, install := range s.db.Installed {
		m := install.Current.Manifest
		if !install.Enabled || !install.Trusted || m.Service == nil || m.Execution != "trusted-worker" || len(m.Problems) != 0 {
			continue
		}
		w := s.workers[key]
		live := w != nil && w.manifest.Hash == m.Hash && w.application && w.running()
		group := pluginTrayGroup{key: key, hash: m.Hash, name: m.Name}
		if live {
			group.problem = w.trayError
		}
		for _, c := range m.Items {
			if c.Kind != "trayItems" || !install.featureEnabled("trayItems", c.ID) {
				continue
			}
			command, err := m.Find("commands", c.Command)
			if err != nil || command.Action != "" {
				continue
			}
			item := pluginTrayItem{id: c.ID, title: c.Title, command: c.Command, worker: w}
			item.enabled = live && !w.draining && !w.trayBusy && install.Transition == nil && install.featureEnabled("commands", c.Command) && w.commands[c.Command]
			if live {
				p := w.tray[c.ID]
				if p.Visible != nil && !*p.Visible {
					continue
				}
				if p.Title != nil {
					item.title = *p.Title
				}
				if p.Tooltip != nil {
					item.tooltip = *p.Tooltip
				}
				if p.Enabled != nil {
					item.enabled = item.enabled && *p.Enabled
				}
				if p.Checked != nil {
					item.checkable, item.checked = true, *p.Checked
				}
			} else {
				item.tooltip = "插件后台服务未就绪，请在插件详情中查看状态"
			}
			group.items = append(group.items, item)
		}
		if len(group.items) != 0 {
			snapshot.groups = append(snapshot.groups, group)
		}
	}
	slices.SortFunc(snapshot.groups, func(a, b pluginTrayGroup) int { return strings.Compare(a.key, b.key) })
	return snapshot
}
func (s *PluginService) refreshTrayLocked() {
	s.traySnapshot.Store(s.buildTrayLocked())
	if s.trayDirty != nil {
		select {
		case s.trayDirty <- struct{}{}:
		default:
		}
	}
}
func (s *PluginService) watchTray() {
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-s.trayDirty:
			mygo.RunOnMain(func() {
				if s.ctx.Err() == nil && s.app != nil && s.app.windowClose.tray != nil {
					s.app.windowClose.tray.SetMenu(s.app.trayMenu())
				}
			})
		}
	}
}
func (s *AppService) trayMenu() *mygo.Menu {
	items := []*mygo.MenuItem{{ID: "work.open", Label: "打开 " + appName, Click: func(*mygo.MenuItem, *mygo.Window) { s.showBackgroundWindows() }}}
	if s.plugins != nil {
		if snapshot := s.plugins.traySnapshot.Load(); snapshot != nil {
			for _, group := range snapshot.groups {
				entries := []*mygo.MenuItem{}
				for _, item := range group.items {
					entry := &mygo.MenuItem{ID: group.key + "/" + item.id, Label: item.title, ToolTip: item.tooltip, Disabled: !item.enabled, Checked: item.checked,
						Click: func(*mygo.MenuItem, *mygo.Window) { go s.plugins.invokeTray(group, item) }}
					if item.checkable {
						entry.Type = mygo.MenuItemCheckbox
					}
					entries = append(entries, entry)
				}
				if group.problem != "" {
					entries = append(entries, &mygo.MenuItem{ID: group.key + "/error", Label: "操作失败，请查看插件日志", ToolTip: group.problem, Disabled: true})
				}
				items = append(items, &mygo.MenuItem{ID: group.key, Label: group.name, Submenu: entries})
			}
		}
	}
	items = append(items, mygo.Separator(), &mygo.MenuItem{ID: "work.quit", Label: "退出 " + appName, Click: func(*mygo.MenuItem, *mygo.Window) { mygo.App.Quit() }})
	return mygo.NewMenu(items)
}

// Both validation and reservation share the registry lock. A native menu can
// outlive its installation, feature settings or Worker process.
func (s *PluginService) reserveTrayLocked(group pluginTrayGroup, item pluginTrayItem) (*pluginWorker, error) {
	for _, current := range s.buildTrayLocked().groups {
		if current.key != group.key || current.hash != group.hash {
			continue
		}
		for _, entry := range current.items {
			if entry.id == item.id && entry.command == item.command && entry.worker == item.worker && entry.enabled {
				w := entry.worker
				w.trayBusy, w.trayError = true, ""
				s.refreshTrayLocked()
				return w, nil
			}
		}
	}
	return nil, errPluginChanged
}
func (s *PluginService) invokeTray(group pluginTrayGroup, item pluginTrayItem) {
	s.mu.Lock()
	w, err := s.reserveTrayLocked(group, item)
	if err != nil {
		s.mu.Unlock()
		return
	}
	s.wg.Add(1)
	s.mu.Unlock()
	defer s.wg.Done()
	err = w.invoke(w.ctx, item.command)
	s.mu.Lock()
	defer s.mu.Unlock()
	w.trayBusy = false
	if s.workers[group.key] == w {
		if err != nil && w.ctx.Err() == nil {
			w.trayError = err.Error()
			s.logLocked(group.key, "菜单栏命令执行失败："+err.Error())
		}
		s.notifyLocked()
	}
}
