package backend

import (
	"context"
	"errors"
	"time"
	"ttjl/work/internal/plugins"
)

type PluginDiagnostics struct {
	Bytes    int      `json:"bytes"`
	Keys     int      `json:"keys"`
	Limit    int      `json:"limit"`
	Elapsed  int64    `json:"elapsed"`
	Problems []string `json:"problems"`
}

func (s *PluginService) Diagnostics(ctx context.Context, ref PluginRef, reload bool) (PluginDiagnostics, error) {
	id, err := s.caller(ctx)
	if err != nil {
		return PluginDiagnostics{}, err
	}
	return s.diagnostics(ctx, id, ref, reload)
}
func (s *PluginService) diagnostics(ctx context.Context, id int, ref PluginRef, reload bool) (PluginDiagnostics, error) {
	started := time.Now()
	result := PluginDiagnostics{Limit: pluginStorageTotalBytes, Problems: []string{}}
	s.mu.Lock()
	_, item, err := s.resolveInstallLocked(id, ref, false)
	s.mu.Unlock()
	if err != nil {
		return result, err
	}
	if reload {
		if !item.Enabled || item.Current.Source.Kind != "development" {
			return result, errors.New("只能重载已启用的开发目录")
		}
		r, tree, e := plugins.Inspect(ctx, item.Current.Source, nil)
		if e != nil {
			return result, e
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		_, current, e := s.resolveInstallLocked(id, ref, true)
		if e != nil || r.Manifest.Key != ref.Key || current.Current.Source.Kind != "development" || current.Current.Source.Path != item.Current.Source.Path {
			return result, errPluginChanged
		}
		if r.Manifest.Hash != ref.Hash {
			if e = s.reloadLocked(current, r, tree); e != nil {
				return result, e
			}
		}
		result.Problems = append(result.Problems, r.Manifest.Problems...)
	} else {
		r, _, e := item.Current.Verify(s.versions)
		if e != nil {
			return result, e
		}
		result.Problems = append(result.Problems, r.Manifest.Problems...)
		s.mu.Lock()
		defer s.mu.Unlock()
		if _, _, e = s.resolveInstallLocked(id, ref, false); e != nil {
			return result, e
		}
	}
	for k, v := range s.db.Private[ref.Key] {
		result.Bytes += len(k) + len(v)
		result.Keys++
	}
	result.Elapsed = time.Since(started).Milliseconds()
	return result, nil
}
