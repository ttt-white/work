package backend

import (
	"context"
	"errors"
)

// The approval is independent of Worker trust and tied to the verified bytes,
// including dependencies. Updates and rollbacks never inherit it.
func (i PluginInstall) trustsReact() bool {
	return i.ReactTrustHash != "" && i.ReactTrustHash == i.Current.Manifest.Hash
}

func (s *PluginService) TrustReact(ctx context.Context, token string) error {
	id, err := s.caller(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.trustReactLocked(id, token)
}

func (s *PluginService) trustReactLocked(id int, token string) error {
	r, err := s.takeLocked(id, token, "react")
	if err != nil {
		return err
	}
	db := s.nextLocked()
	item := db.Installed[r.key]
	item.ReactTrustHash = r.hash
	item.setDenied("trust:react", false)
	db.Installed[r.key] = item
	return s.commitLocked(db, r.key, "已完全信任此版本的 React 界面 "+item.Current.Manifest.Version, false)
}

type ReactPanelModule struct {
	Source  string   `json:"source"`
	Methods []string `json:"methods"`
}

// Never return executable host code through Asset. Verify the installed tree
// off the registry lock, then register a live instance only if the same review,
// workspace, feature and installation are still valid.
func (s *PluginService) ReactPanel(ctx context.Context, ref PluginRef, surface, entry, instance string) (ReactPanelModule, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return ReactPanelModule{}, err
	}
	return s.reactPanel(ctx, id, ref, surface, entry, instance)
}

func (s *PluginService) reactPanel(ctx context.Context, id int, ref PluginRef, surface, entry, instance string) (ReactPanelModule, error) {
	s.mu.Lock()
	_, item, err := s.resolveLocked(id, ref)
	revision := s.revisions[ref.Key]
	s.mu.Unlock()
	if err != nil {
		return ReactPanelModule{}, err
	}
	if !isPanelSurface(surface) || !item.trustsReact() {
		return ReactPanelModule{}, errors.New("此版本的 React 界面已停用，请重新启用")
	}
	if !item.featureEnabled(surface, entry) {
		return ReactPanelModule{}, errPluginFeatureDisabled
	}
	release, tree, err := item.Current.Verify(s.versions)
	if err != nil {
		return ReactPanelModule{}, err
	}
	source, err := tree.ReactModule(release.Manifest, surface, entry)
	if err != nil {
		return ReactPanelModule{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if ctx.Err() != nil || s.revisions[ref.Key] != revision {
		return ReactPanelModule{}, errPluginChanged
	}
	methods, err := s.registerFrameLocked(id, ref, surface, entry, instance, true)
	if err != nil {
		return ReactPanelModule{}, err
	}
	return ReactPanelModule{Source: source, Methods: methods}, nil
}
