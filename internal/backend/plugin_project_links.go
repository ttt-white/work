package backend

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
)

const (
	pluginProjectSelect = "project.select"
	pluginProjectLinked = "project.linked"
	pluginProjectRoots  = "project.roots"
)

func canLinkProjects(i PluginInstall) bool {
	// Links select a business subset. File directory access always uses the
	// same explicit, all-Work-project workspace grant.
	return i.Trusted && i.Current.Manifest.Execution == "trusted-worker" && i.authorized("workspace:read")
}

// Directory identities are issued by Work. A removed project, a replaced
// checkout or a remote workspace never resolves to a previous selection.
type pluginLinkedProject struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
}

func (s *PluginService) linkedProjectsLocked(i PluginInstall, selectedOnly bool) []pluginLinkedProject {
	rows := []pluginLinkedProject{}
	if selectedOnly && len(i.ProjectLinks) == 0 {
		return rows
	}
	p := s.app.Projects
	p.Mu.Lock()
	defer p.Mu.Unlock()
	if p.remotePath != "" {
		return rows
	}
	seen := map[string]bool{}
	for _, path := range p.Paths {
		id, err := automationIdentity(path, path)
		if err != nil || seen[id] || selectedOnly && !slices.Contains(i.ProjectLinks, id) {
			continue
		}
		root, err := CanonicalPath(path)
		if err != nil || root == filepath.Dir(root) {
			continue
		}
		seen[id] = true
		rows = append(rows, pluginLinkedProject{ID: id, Name: filepath.Base(path), Path: root})
	}
	return rows
}

// Register before acquiring ProjectStore.Mu and defer the returned function.
// Every registration/removal entry point uses the same post-unlock invalidation,
// including automatic eviction when the recent-project list reaches its cap.
func (s *AppService) trackPluginProjectRemovals() func() {
	if s.plugins == nil {
		return func() {}
	}
	p := s.Projects
	p.Mu.Lock()
	before := slices.Clone(p.Paths)
	p.Mu.Unlock()
	return func() {
		p.Mu.Lock()
		removed := slices.ContainsFunc(before, func(path string) bool { return !slices.Contains(p.Paths, path) })
		p.Mu.Unlock()
		if removed {
			s.plugins.projectFilesRemoved()
		}
	}
}

// Removal narrows every file consumer's authority, even when the removed
// project is not the current window's project. Retire processes and model
// requests that may still hold a directory or an index snapshot.
func (s *PluginService) projectFilesRemoved() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || !s.loaded {
		return
	}
	keys := map[string]bool{}
	for key, worker := range s.workers {
		if worker.projectFiles {
			keys[key] = true
		}
	}
	for worker := range s.backgroundWorkers {
		if worker.projectFiles {
			keys[worker.manifest.Key] = true
			worker.cancel()
		}
	}
	for key := range keys {
		s.revisions[key]++
		s.revokeActionsLocked(key, "")
		for id, request := range s.pending {
			if request.key == key {
				s.retireLocked(id)
			}
		}
		for id, frame := range s.frames {
			if frame.key == key {
				s.closeModelLocked(id)
			}
		}
		s.stopLocked(key)
	}
	s.notifyLocked()
}

// Private Work renderer endpoint. The iframe can open the picker, but never
// receives the catalog, supplies paths or chooses the IDs on the user's behalf.
func (s *PluginService) projectLinks(window int, ref PluginRef, surface, instance, raw string) (string, error) {
	var request struct{ Before, Selected []string }
	if len(raw) > 128<<10 || json.Unmarshal([]byte(raw), &request) != nil {
		return "", errPluginChanged
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	scope, item, err := s.resolveLocked(window, ref)
	f, ok := s.frames[instance]
	worker := s.workers[ref.Key]
	if err != nil || !ok || f.react || f.storageField != "" || !isPanelSurface(surface) || f.surface != surface || f.key != ref.Key || f.hash != ref.Hash || f.scope != scope || !canLinkProjects(item) || worker == nil || !worker.application && worker.scope != scope || worker.ctx.Err() != nil {
		return "", errPluginChanged
	}
	projects := s.linkedProjectsLocked(item, false)
	if request.Selected == nil {
		data, err := json.Marshal(Frame{"projects": projects, "selected": append([]string{}, item.ProjectLinks...)})
		return string(data), err
	}
	if !slices.Equal(request.Before, item.ProjectLinks) || len(request.Selected) > len(projects) || len(request.Selected) > 512 {
		return "", errPluginChanged
	}
	ids := []string{}
	for _, project := range projects {
		if slices.Contains(request.Selected, project.ID) {
			ids = append(ids, project.ID)
		}
	}
	if len(ids) != len(request.Selected) {
		return "", errors.New("项目已变化，请重新选择")
	}
	slices.Sort(ids)
	if slices.Equal(item.ProjectLinks, ids) {
		return `{"changed":false}`, nil
	}
	item.ProjectLinks = ids
	db := s.nextLocked()
	db.Installed[ref.Key] = item
	if err := s.commitLocked(db, ref.Key, "已更新关联项目", false); err != nil {
		return "", err
	}
	for id, frame := range s.frames {
		if frame.key == ref.Key {
			s.closeModelLocked(id)
			frame.modelSelection = nil
			s.frames[id] = frame
			s.sendFrameLocked(id, "project.linksChanged", Frame{})
		}
	}
	return `{"changed":true}`, nil
}
