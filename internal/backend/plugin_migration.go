package backend

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
	"ttjl/work/internal/orchestration"
)

var serviceMigrationMu sync.Mutex

type serviceMigrationClaim struct {
	Owner    string
	Complete bool
	At       int64
}

// The legacy source map is read only on an installed service's explicit
// migration request. A host with no plugin never opens the old message DB.
func (s *PluginService) exportLegacyService(ctx context.Context, w *pluginWorker, raw json.RawMessage) (any, error) {
	serviceMigrationMu.Lock()
	defer serviceMigrationMu.Unlock()
	var p struct{ ID, Phase string }
	if json.Unmarshal(raw, &p) != nil || p.ID != "work.messages.v1" || w.manifest.Service == nil || !slices.Contains(w.manifest.Service.Migrations, p.ID) {
		return nil, errors.New("插件未声明此数据迁移")
	}
	root := filepath.Join(s.root, "migrations")
	if e := os.MkdirAll(root, 0700); e != nil {
		return nil, e
	}
	claimPath := filepath.Join(root, p.ID+".json")
	claim := serviceMigrationClaim{Owner: w.manifest.Key, At: time.Now().UnixMilli()}
	data, e := os.ReadFile(claimPath)
	if errors.Is(e, os.ErrNotExist) {
		e = writeMigrationClaim(claimPath, claim)
	} else if e == nil {
		e = json.Unmarshal(data, &claim)
	}
	if e != nil {
		return nil, e
	}
	if claim.Owner != w.manifest.Key {
		return nil, errors.New("旧数据已由其他来源的插件接管，请先核对原安装来源")
	}
	if p.Phase == "commit" {
		o := &s.app.orchestration
		o.mu.Lock()
		defer o.mu.Unlock()
		if _, e := s.app.orchestrationLocked(); e != nil {
			return nil, e
		}
		var changed []*OrchestrationRun
		for _, r := range o.runs {
			if r.Execution != nil && r.Execution.PluginKey == "legacy.messages" {
				next := r.snapshot()
				source := *next.Execution
				source.PluginKey = w.manifest.Key
				next.Execution = &source
				changed = append(changed, &next)
			}
		}
		if len(changed) > 0 {
			if e := o.commit(orchestration.Change{}, "plugin_migration", changed...); e != nil {
				return nil, e
			}
			for _, r := range changed {
				o.runs[r.ID] = r
				o.touchExecutionRun(r)
			}
		}
		claim.Complete = true
		if e := writeMigrationClaim(claimPath, claim); e != nil {
			return nil, e
		}
		return map[string]any{"complete": true}, nil
	}
	if p.Phase != "prepare" {
		return nil, errors.New("迁移阶段无效")
	}
	dest := filepath.Join(s.root, "data", w.manifest.Key, "migration", "source")
	marker := filepath.Join(dest, "source-ready.json")
	if info, e := os.Lstat(dest); e == nil && !info.IsDir() {
		return nil, errors.New("迁移备份目录无效")
	} else if e != nil && !errors.Is(e, os.ErrNotExist) {
		return nil, e
	}
	if _, e := os.Stat(marker); errors.Is(e, os.ErrNotExist) {
		if e = os.MkdirAll(filepath.Dir(dest), 0700); e != nil {
			return nil, e
		}
		stage, e := os.MkdirTemp(filepath.Dir(dest), ".source-")
		if e != nil {
			return nil, e
		}
		defer os.RemoveAll(stage)
		profile := filepath.Dir(s.app.Projects.File)
		sources := map[string]string{"bots.db": filepath.Join(profile, "messages", "bots.db"), "bots.db-wal": filepath.Join(profile, "messages", "bots.db-wal"), "automations.json": filepath.Join(profile, "automations.json")}
		for name, path := range sources {
			if e = copyMigrationFile(path, filepath.Join(stage, name)); e != nil {
				return nil, e
			}
		}
		if e = os.WriteFile(filepath.Join(stage, "source-ready.json"), []byte("{}\n"), 0600); e != nil {
			return nil, e
		}
		// Only an incomplete, unpublished backup may be discarded on retry.
		if e = os.RemoveAll(dest); e != nil {
			return nil, e
		}
		if e = os.Rename(stage, dest); e != nil {
			return nil, e
		}
	} else if e != nil {
		return nil, e
	}
	return map[string]any{"directory": dest, "complete": claim.Complete}, ctx.Err()
}
func copyMigrationFile(source, target string) error {
	info, e := os.Lstat(source)
	if errors.Is(e, os.ErrNotExist) {
		return nil
	}
	if e != nil {
		return e
	}
	if !info.Mode().IsRegular() || info.Size() > 512<<20 {
		return errors.New("迁移源必须为大小有效的普通文件")
	}
	from, e := os.Open(source)
	if e != nil {
		return e
	}
	defer from.Close()
	to, e := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0600)
	if e != nil {
		return e
	}
	_, e = io.Copy(to, io.LimitReader(from, 512<<20+1))
	if sync := to.Sync(); e == nil {
		e = sync
	}
	if close := to.Close(); e == nil {
		e = close
	}
	return e
}

func writeMigrationClaim(path string, claim serviceMigrationClaim) error {
	f, e := os.CreateTemp(filepath.Dir(path), ".claim-")
	if e != nil {
		return e
	}
	name := f.Name()
	defer os.Remove(name)
	e = json.NewEncoder(f).Encode(claim)
	if e == nil {
		e = f.Sync()
	}
	close := f.Close()
	if e == nil {
		e = close
	}
	if e != nil {
		return e
	}
	return os.Rename(name, path)
}
