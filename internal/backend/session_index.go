package backend

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/egoist/mygo/plugins/sqlite"
)

// This cache is disposable. The JSONL files remain authoritative, including
// for permissions. No transcript, tool output or attachment is indexed here.
type indexedSession struct {
	Identity    string
	Size, Mtime int64
	Record      SessionRecord
}

type sessionIndex struct {
	db      *sqlite.DB
	entries map[string]indexedSession
	order   []string
}

func (s *AppService) sessionIndexPath(home string) string {
	if s.Projects == nil || !filepath.IsAbs(s.Projects.File) || !filepath.IsAbs(home) {
		return ""
	}
	// CODEX_HOME may select a different profile without changing HOME.
	scope := sha256.Sum256([]byte(home + "\x00" + codexHome(home) + "\x00" + s.Projects.File))
	return filepath.Join(filepath.Dir(s.Projects.File), "session-cache", fmt.Sprintf("v1-%x.sqlite", scope[:16]))
}

func openSessionIndex(ctx context.Context, path string, existingOnly bool) *sessionIndex {
	if path == "" || ctx.Err() != nil {
		return nil
	}
	dir := filepath.Dir(path)
	if !existingOnly && os.MkdirAll(dir, 0700) != nil {
		return nil
	}
	if st, err := os.Lstat(dir); err != nil || !st.IsDir() {
		return nil
	}
	if !existingOnly && os.Chmod(dir, 0700) != nil {
		return nil
	}
	for attempt := 0; attempt < 2; attempt++ {
		info, err := os.Lstat(path)
		if err != nil && (!os.IsNotExist(err) || existingOnly) || info != nil && !info.Mode().IsRegular() {
			return nil
		}
		db, err := sqlite.Open(ctx, path, sqlite.OpenOptions{ReadOnly: existingOnly, BusyTimeout: 75 * time.Millisecond})
		if err == nil {
			if !existingOnly {
				if err = os.Chmod(path, 0600); err == nil {
					_, err = db.Execute(ctx, "CREATE TABLE IF NOT EXISTS summaries (path TEXT PRIMARY KEY, mtime INTEGER NOT NULL, entry BLOB NOT NULL)")
				}
			}
			if err == nil {
				var rows sqlite.Rows
				rows, err = db.Query(ctx, "SELECT path,entry FROM summaries ORDER BY mtime/1000000 DESC,path LIMIT ?", maxSessionCandidates)
				if err == nil {
					index := &sessionIndex{db: db, entries: make(map[string]indexedSession, len(rows.Values))}
					for _, row := range rows.Values {
						name, _ := row[0].(string)
						data, _ := row[1].([]byte)
						var entry indexedSession
						if name == "" || len(data) > 256<<10 || json.Unmarshal(data, &entry) != nil || entry.Record.FilePath != name || entry.Record.ID == "" || entry.Identity == "" {
							continue
						}
						index.entries[name] = entry
						index.order = append(index.order, name)
					}
					return index
				}
			}
			db.Close()
		}
		// Rebuild only our private cache after SQLITE_CORRUPT or SQLITE_NOTADB.
		// Never unlink on a busy database, transient I/O error or cancellation.
		var failure *sqlite.Error
		if existingOnly || attempt != 0 || info == nil || ctx.Err() != nil || !errors.As(err, &failure) || (failure.Code != 11 && failure.Code != 26) {
			return nil
		}
		current, statErr := os.Lstat(path)
		if statErr != nil || !os.SameFile(info, current) || os.Remove(path) != nil {
			return nil
		}
	}
	return nil
}

func (entry indexedSession) matches(agent, identity string, info os.FileInfo) bool {
	return identity != "" && entry.Identity == identity && entry.Size == info.Size() && entry.Mtime == info.ModTime().UnixNano() && entry.Record.Agent == agent
}

// Refresh only changed summaries. Retain deeper cached results when switching
// back to a shallow view, but evict files which left the candidate window.
func (i *sessionIndex) update(ctx context.Context, candidates []SessionCandidate, updates []indexedSession, removed map[string]bool) {
	if i == nil || ctx.Err() != nil {
		return
	}
	keep := make(map[string]bool, len(candidates))
	for _, c := range candidates {
		keep[c.Path] = true
	}
	for path := range i.entries {
		if !keep[path] {
			removed[path] = true
		}
	}
	if len(removed) == 0 && len(updates) == 0 {
		return
	}
	_ = i.db.TransactionFunc(ctx, func(tx *sqlite.Tx) error {
		for path := range removed {
			if _, err := tx.Execute("DELETE FROM summaries WHERE path=?", path); err != nil {
				return err
			}
		}
		for _, entry := range updates {
			raw, err := json.Marshal(entry)
			if err != nil {
				return err
			}
			if _, err = tx.Execute("INSERT OR REPLACE INTO summaries(path,mtime,entry) VALUES(?,?,?)", entry.Record.FilePath, entry.Mtime, raw); err != nil {
				return err
			}
		}
		return nil
	})
}

func sessionDepth(depth int) int {
	if depth < 250 || depth > maxSessionResults || depth%250 != 0 {
		return 250
	}
	return depth
}

// CachedSessionHistory is an optional local startup snapshot. A full scan
// always follows, and does not depend on the availability of SQLite.
func (s *AppService) CachedSessionHistory(ctx context.Context, depth int) ([]SessionRecord, error) {
	records := []SessionRecord{}
	home, err := os.UserHomeDir()
	if err != nil {
		return records, nil
	}
	index := openSessionIndex(ctx, s.sessionIndexPath(home), true)
	if index == nil {
		return records, ctx.Err()
	}
	defer index.db.Close()
	// Validate only as many candidates as the view can display, in bounded
	// parallel reads. Merge in candidate order even if the filesystem reorders
	// completions. A stale or duplicate record leaves room for a later one.
	limit := sessionDepth(depth)
	seen := make(map[string]bool, limit)
	names := index.order
	for len(names) > 0 && len(records) < limit && ctx.Err() == nil {
		n := min(limit-len(records), len(names))
		batch := names[:n]
		valid := make([]bool, n)
		workers := min(4, n)
		var group sync.WaitGroup
		for start := range workers {
			group.Go(func() {
				for i := start; i < n && ctx.Err() == nil; i += workers {
					name := batch[i]
					entry := index.entries[name]
					file, _, err := openLocalSessionFile(name, entry.Record.Agent)
					if err != nil {
						continue
					}
					info, err := file.Stat()
					valid[i] = err == nil && entry.matches(entry.Record.Agent, sessionFileID(file, info), info)
					file.Close()
				}
			})
		}
		group.Wait()
		for i, name := range batch {
			if !valid[i] {
				continue
			}
			rec := index.entries[name].Record
			if !seen[rec.ID] {
				records = append(records, rec)
				seen[rec.ID] = true
			}
		}
		names = names[n:]
	}
	return records, ctx.Err()
}

func readSessionSummary(c SessionCandidate, index *sessionIndex, parse func(*os.File, SessionCandidate) (SessionRecord, bool)) (SessionRecord, bool, *indexedSession) {
	file, _, err := openLocalSessionFile(c.Path, c.Agent)
	if err != nil {
		return SessionRecord{}, false, nil
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return SessionRecord{}, false, nil
	}
	c.ModTime = info.ModTime().UnixMilli()
	if index == nil {
		rec, ok := parse(file, c)
		return rec, ok, nil
	}
	identity := sessionFileID(file, info)
	if entry, ok := index.entries[c.Path]; ok && entry.matches(c.Agent, identity, info) {
		return entry.Record, true, nil
	}
	rec, ok := parse(file, c)
	if !ok || identity == "" {
		return rec, ok, nil
	}
	// A live agent can append during parsing. Only cache a stable snapshot.
	end, err := file.Stat()
	if err != nil || info.Size() != end.Size() || !info.ModTime().Equal(end.ModTime()) {
		return rec, true, nil
	}
	return rec, true, &indexedSession{Identity: identity, Size: info.Size(), Mtime: info.ModTime().UnixNano(), Record: rec}
}
