package backend

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"github.com/egoist/mygo/plugins/sqlite"
)

func (s *AppService) openUsageDB(ctx context.Context) (*sqlite.DB, error) {
	if s.Projects == nil || s.Projects.File == "" {
		return nil, errors.New("用量存储不可用")
	}
	dir := filepath.Dir(s.Projects.File)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "usage-v2.sqlite")
	if st, err := os.Lstat(path); err == nil && !st.Mode().IsRegular() {
		return nil, errors.New("用量数据库不是普通文件")
	}
	db, err := sqlite.Open(ctx, path, sqlite.OpenOptions{BusyTimeout: time.Second})
	if err != nil {
		return nil, err
	}
	if err = os.Chmod(path, 0600); err != nil {
		db.Close()
		return nil, err
	}
	for _, sql := range []string{
		"CREATE TABLE IF NOT EXISTS usage_receipts (owner TEXT NOT NULL,receipt TEXT NOT NULL,at INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(owner,receipt))",
		"CREATE INDEX IF NOT EXISTS usage_receipts_at ON usage_receipts(at)",
		"CREATE TABLE IF NOT EXISTS usage_files (path TEXT PRIMARY KEY,data BLOB NOT NULL)",
		"CREATE TABLE IF NOT EXISTS usage_sources (agent TEXT PRIMARY KEY,data BLOB NOT NULL)",
	} {
		if _, err = db.Execute(ctx, sql); err != nil {
			db.Close()
			return nil, err
		}
	}
	return db, nil
}
func usageJSON(value any) []byte { b, _ := json.Marshal(value); return b }
func usageBytes(value any) []byte {
	if b, ok := value.([]byte); ok {
		return b
	}
	if s, ok := value.(string); ok {
		return []byte(s)
	}
	return nil
}

// Multiple content blocks update the same request. Preserve the most complete
// counters, never add blocks or copies of a request together.
func mergeUsageReceipt(a, b usageReceipt) usageReceipt {
	if a.Origin == "work" && b.Origin != "work" {
		a, b = b, a
	}
	b.Imported = a.Imported || b.Imported
	if b.Started == 0 {
		b.Started = a.Started
	}
	b.Unverified = a.Unverified && b.Unverified
	b.Total = max(a.Total, b.Total)
	b.Input = max(a.Input, b.Input)
	b.Output = max(a.Output, b.Output)
	b.Prompt = max(a.Prompt, b.Prompt)
	b.CacheRead = max(a.CacheRead, b.CacheRead)
	b.CacheWrite = max(a.CacheWrite, b.CacheWrite)
	b.Requests = max(a.Requests, b.Requests)
	if b.At == 0 {
		b.At = a.At
	}
	if b.Model == "" {
		b.Model = a.Model
	}
	if b.Project == "" {
		b.Project = a.Project
	}
	if b.Session == "" {
		b.Session = a.Session
	}
	if b.Legacy == "" {
		b.Legacy = a.Legacy
	}
	return b
}
func (s *AppService) saveUsageReceipts(ctx context.Context, owner string, receipts []usageReceipt, replace bool, cursor *usageCursor) error {
	s.usage.mu.Lock()
	defer s.usage.mu.Unlock()
	db, err := s.openUsageDB(ctx)
	if err != nil {
		return err
	}
	defer db.Close()
	err = db.TransactionFunc(ctx, func(tx *sqlite.Tx) error {
		rows := map[string]usageReceipt{}
		if replace {
			if _, err := tx.Execute("DELETE FROM usage_receipts WHERE owner=?", owner); err != nil {
				return err
			}
		} else {
			existing, err := tx.Query("SELECT data FROM usage_receipts WHERE owner=?", owner)
			if err != nil {
				return err
			}
			for _, row := range existing.Values {
				var r usageReceipt
				if json.Unmarshal(usageBytes(row[0]), &r) == nil {
					rows[r.Key] = r
				}
			}
		}
		changed := map[string]bool{}
		for _, r := range receipts {
			if r.Key == "" {
				continue
			}
			if old, ok := rows[r.Key]; ok {
				r = mergeUsageReceipt(old, r)
			}
			rows[r.Key] = r
			changed[r.Key] = true
		}
		for key := range changed {
			r := rows[key]
			if _, err := tx.Execute("INSERT OR REPLACE INTO usage_receipts(owner,receipt,at,data) VALUES(?,?,?,?)", owner, key, r.At, usageJSON(r)); err != nil {
				return err
			}
		}
		if cursor != nil {
			if _, err := tx.Execute("INSERT OR REPLACE INTO usage_files(path,data) VALUES(?,?)", owner, usageJSON(cursor)); err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		s.usage.revision++
		s.usage.cached = false
	}
	return err
}
func (s *AppService) usageFileCursor(ctx context.Context, path string) (usageCursor, error) {
	s.usage.mu.Lock()
	defer s.usage.mu.Unlock()
	db, err := s.openUsageDB(ctx)
	if err != nil {
		return usageCursor{}, err
	}
	defer db.Close()
	rows, err := db.Query(ctx, "SELECT data FROM usage_files WHERE path=?", path)
	var c usageCursor
	if err == nil && len(rows.Values) > 0 {
		err = json.Unmarshal(usageBytes(rows.Values[0][0]), &c)
	}
	return c, err
}
func (s *AppService) saveUsageSources(ctx context.Context, sources []UsageSource) error {
	s.usage.mu.Lock()
	defer s.usage.mu.Unlock()
	db, err := s.openUsageDB(ctx)
	if err != nil {
		return err
	}
	defer db.Close()
	err = db.TransactionFunc(ctx, func(tx *sqlite.Tx) error {
		for _, source := range sources {
			if _, err := tx.Execute("INSERT OR REPLACE INTO usage_sources(agent,data) VALUES(?,?)", source.Agent, usageJSON(source)); err != nil {
				return err
			}
		}
		return nil
	})
	if err == nil {
		s.usage.revision++
		s.usage.cached = false
	}
	return err
}
func (s *AppService) readUsageReceipts(ctx context.Context) ([]usageReceipt, []UsageSource, error) {
	s.usage.mu.Lock()
	defer s.usage.mu.Unlock()
	db, err := s.openUsageDB(ctx)
	if err != nil {
		return nil, nil, err
	}
	defer db.Close()
	stored, err := db.Query(ctx, "SELECT data FROM usage_receipts ORDER BY owner")
	if err != nil {
		return nil, nil, err
	}
	unique := map[string]usageReceipt{}
	for _, row := range stored.Values {
		var r usageReceipt
		if json.Unmarshal(usageBytes(row[0]), &r) != nil {
			return nil, nil, errors.New("用量记录无法读取，已保留数据库")
		}
		if prior, ok := unique[r.Key]; ok {
			r = mergeUsageReceipt(prior, r)
		}
		unique[r.Key] = r
	}
	receipts := make([]usageReceipt, 0, len(unique))
	for _, r := range unique {
		receipts = append(receipts, r)
	}
	receipts = reconcileUsageReceipts(receipts)
	sources := []UsageSource{}
	rows, err := db.Query(ctx, "SELECT data FROM usage_sources ORDER BY agent")
	if err != nil {
		return nil, nil, err
	}
	for _, row := range rows.Values {
		var source UsageSource
		if json.Unmarshal(usageBytes(row[0]), &source) == nil {
			sources = append(sources, source)
		}
	}
	return receipts, sources, nil
}

// Repeated filters and grouping changes share an immutable normalized index.
// Import writes invalidate it atomically; queries never rescan source files.
func (s *AppService) cachedUsageReceipts(ctx context.Context) ([]usageReceipt, []UsageSource, error) {
	s.usage.queryMu.Lock()
	defer s.usage.queryMu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, nil, err
	}
	s.usage.mu.Lock()
	if s.usage.cached {
		rows, sources := s.usage.cachedReceipts, s.usage.cachedSources
		s.usage.mu.Unlock()
		return rows, sources, nil
	}
	revision := s.usage.revision
	s.usage.mu.Unlock()
	rows, sources, err := s.readUsageReceipts(ctx)
	if err != nil {
		return nil, nil, err
	}
	s.usage.mu.Lock()
	if s.usage.revision == revision {
		s.usage.cachedReceipts = rows
		s.usage.cachedSources = sources
		s.usage.cached = true
	}
	s.usage.mu.Unlock()
	return rows, sources, nil
}
