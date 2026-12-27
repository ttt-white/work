// Package store contains the durable local orchestration protocol.
// Only the desktop owner opens this database. Callers, including Work's CLI,
// go through the owner so a dispatch can never be started by two schedulers.
package store

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"

	"ttjl/work/internal/orchestration"

	"github.com/egoist/mygo/plugins/sqlite"
)

// A run is a bounded aggregate. Its snapshot includes the stable task graph,
// dispatch history, mailbox, gates and approvals. Events are a change cursor,
// not a second copy of prompts or transcripts.
type Store struct{ db *sqlite.DB }

func Open(root string) (*Store, error) {
	if err := os.MkdirAll(root, 0700); err != nil {
		return nil, err
	}
	path := filepath.Join(root, "orchestration.db")
	if f, err := os.Lstat(path); err == nil && !f.Mode().IsRegular() {
		return nil, errors.New("编排数据库必须为普通文件")
	}
	ctx := context.Background()
	db, err := sqlite.Open(ctx, path, sqlite.OpenOptions{})
	if err != nil {
		return nil, err
	}
	if err = os.Chmod(path, 0600); err != nil {
		db.Close()
		return nil, err
	}
	_, err = db.Transaction(ctx, []sqlite.Statement{
		{SQL: `CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, snapshot BLOB NOT NULL)`},
		{SQL: `CREATE TABLE IF NOT EXISTS imported(id TEXT PRIMARY KEY)`},
		{SQL: `CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL)`},
		{SQL: `CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY, owner TEXT NOT NULL, fingerprint TEXT NOT NULL, run_id TEXT NOT NULL, result BLOB NOT NULL)`},
		{SQL: `CREATE TABLE IF NOT EXISTS terminal_mail(owner TEXT PRIMARY KEY, messages BLOB NOT NULL)`},
		{SQL: `CREATE TABLE IF NOT EXISTS bindings(owner TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE)`},
		{SQL: `CREATE TABLE IF NOT EXISTS prior_bindings(run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, owner TEXT NOT NULL)`},
		{SQL: `CREATE INDEX IF NOT EXISTS prior_by_owner ON prior_bindings(owner)`},
	})
	if err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db}, nil
}
func (s *Store) Close() error { return s.db.Close() }
func (s *Store) Load() ([]orchestration.Record, map[string]bool, error) {
	ctx := context.Background()
	rows, err := s.db.Query(ctx, "SELECT id,request_id,snapshot FROM runs")
	if err != nil {
		return nil, nil, err
	}
	records := make([]orchestration.Record, 0, len(rows.Values))
	seen := map[string]bool{}
	for _, row := range rows.Values {
		id, _ := row[0].(string)
		request, _ := row[1].(string)
		data, _ := row[2].([]byte)
		// The owner validates each snapshot independently. One damaged row
		// must not prevent recovery of unrelated runs.
		records = append(records, orchestration.Record{ID: id, Request: request, Snapshot: data})
		seen[id] = true
	}
	rows, err = s.db.Query(ctx, "SELECT id FROM imported")
	if err != nil {
		return nil, nil, err
	}
	for _, row := range rows.Values {
		if id, ok := row[0].(string); ok {
			seen[id] = true
		}
	}
	return records, seen, nil
}
func (s *Store) Current(owner string) (string, error) {
	rows, err := s.db.Query(context.Background(), "SELECT COALESCE((SELECT run_id FROM bindings WHERE owner=?),(SELECT run_id FROM prior_bindings WHERE owner=? ORDER BY rowid DESC LIMIT 1),'')", owner, owner)
	if err != nil || len(rows.Values) == 0 {
		return "", err
	}
	return rows.Values[0][0].(string), nil
}
func (s *Store) Lookup(owner, id string) (*orchestration.Receipt, error) {
	rows, err := s.db.Query(context.Background(), "SELECT fingerprint,run_id,result FROM receipts WHERE id=? AND owner=?", id, owner)
	if err != nil || len(rows.Values) == 0 {
		return nil, err
	}
	row := rows.Values[0]
	return &orchestration.Receipt{ID: id, Owner: owner, Fingerprint: row[0].(string), RunID: row[1].(string), Result: row[2].([]byte), Status: "completed"}, nil
}
func (s *Store) Commit(c orchestration.Change) error {
	now := time.Now().UnixMilli()
	return s.db.TransactionFunc(context.Background(), func(tx *sqlite.Tx) error {
		event := func(id, kind string) error {
			_, err := tx.Execute("INSERT INTO events(run_id,kind,at) VALUES(?,?,?)", id, kind, now)
			return err
		}
		for _, id := range c.Delete {
			if _, err := tx.Execute("DELETE FROM runs WHERE id=?", id); err != nil {
				return err
			}
			if _, err := tx.Execute("DELETE FROM receipts WHERE run_id=?", id); err != nil {
				return err
			}
			if err := event(id, "deleted"); err != nil {
				return err
			}
		}
		for _, r := range c.Records {
			if r.ID == "" || r.Request == "" || !json.Valid(r.Snapshot) {
				return errors.New("无效的编排记录")
			}
			if r.Imported {
				if _, err := tx.Execute("INSERT INTO imported(id) VALUES(?)", r.ID); err != nil {
					return err
				}
			}
			res, err := tx.Execute(`INSERT INTO runs(id,request_id,snapshot) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot WHERE request_id=excluded.request_id`, r.ID, r.Request, r.Snapshot)
			if err != nil {
				return err
			}
			if res.Changes != 1 {
				return errors.New("编排请求与已有记录冲突")
			}
			if err := event(r.ID, r.Kind); err != nil {
				return err
			}
		}
		if c.ClearMail {
			if _, err := tx.Execute("DELETE FROM terminal_mail"); err != nil {
				return err
			}
		}
		if box := c.Mailbox; box != nil {
			if len(box.Data) > 8<<20 || !json.Valid(box.Data) {
				return errors.New("终端收件箱已满，请先处理消息")
			}
			if _, err := tx.Execute("INSERT OR REPLACE INTO terminal_mail(owner,messages) VALUES(?,?)", box.Owner, box.Data); err != nil {
				return err
			}
		}
		if c.Bind != "" {
			// run-create makes this the default without releasing previous runs.
			// An explicit run-use releases the caller's other bindings and takes
			// this run from its former coordinator in the same transaction.
			if c.KeepBindings {
				if _, err := tx.Execute("INSERT OR REPLACE INTO prior_bindings(run_id,owner) SELECT run_id,owner FROM bindings WHERE owner=?", c.Bind); err != nil {
					return err
				}
			} else if _, err := tx.Execute("DELETE FROM prior_bindings WHERE owner=?", c.Bind); err != nil {
				return err
			}
			if _, err := tx.Execute("DELETE FROM prior_bindings WHERE run_id=?", c.Current); err != nil {
				return err
			}
			if _, err := tx.Execute("DELETE FROM bindings WHERE run_id=?", c.Current); err != nil {
				return err
			}
			if _, err := tx.Execute("INSERT OR REPLACE INTO bindings(owner,run_id) VALUES(?,?)", c.Bind, c.Current); err != nil {
				return err
			}
		}
		if r := c.Settled; r != nil {
			res, err := tx.Execute("UPDATE receipts SET result=? WHERE owner=? AND id=? AND run_id=?", []byte(r.Result), r.Owner, r.ID, r.RunID)
			if err != nil {
				return err
			}
			if res.Changes != 1 {
				return errors.New("找不到待完成的回执")
			}
		}
		if r := c.Receipt; r != nil {
			if _, err := tx.Execute("INSERT INTO receipts(id,owner,fingerprint,run_id,result) VALUES(?,?,?,?,?)", r.ID, r.Owner, r.Fingerprint, r.RunID, []byte(r.Result)); err != nil {
				return err
			}
		}
		return nil
	})
}
func (s *Store) Events(after int64) ([]orchestration.Event, error) {
	rows, err := s.db.Query(context.Background(), "SELECT seq,run_id,kind,at FROM events WHERE seq>? ORDER BY seq LIMIT 256", after)
	if err != nil {
		return nil, err
	}
	list := make([]orchestration.Event, 0, len(rows.Values))
	for _, row := range rows.Values {
		list = append(list, orchestration.Event{Sequence: row[0].(int64), RunID: row[1].(string), Kind: row[2].(string), At: row[3].(int64)})
	}
	return list, nil
}

func (s *Store) Cursor() (int64, error) {
	rows, err := s.db.Query(context.Background(), "SELECT COALESCE(MAX(seq),0) FROM events")
	if err != nil {
		return 0, err
	}
	return rows.Values[0][0].(int64), nil
}

// Mailboxes returns only message bodies, never terminal identity data.
func (s *Store) Mailboxes() ([][]byte, error) {
	rows, err := s.db.Query(context.Background(), "SELECT messages FROM terminal_mail ORDER BY rowid DESC")
	if err != nil {
		return nil, err
	}
	data := make([][]byte, 0, len(rows.Values))
	for _, row := range rows.Values {
		raw, ok := row[0].([]byte)
		if !ok {
			return nil, errors.New("收件箱内容无效")
		}
		data = append(data, raw)
	}
	return data, nil
}

func (s *Store) Mailbox(owner string) ([]byte, error) {
	rows, err := s.db.Query(context.Background(), "SELECT messages FROM terminal_mail WHERE owner=?", owner)
	if err != nil || len(rows.Values) == 0 {
		return nil, err
	}
	data, ok := rows.Values[0][0].([]byte)
	if !ok {
		return nil, errors.New("收件箱内容无效")
	}
	return data, nil
}
func (s *Store) Coordinator(runID string) (string, error) {
	rows, err := s.db.Query(context.Background(), "SELECT owner FROM bindings WHERE run_id=? UNION ALL SELECT owner FROM prior_bindings WHERE run_id=?", runID, runID)
	if err != nil || len(rows.Values) == 0 {
		return "", err
	}
	owner, _ := rows.Values[0][0].(string)
	return owner, nil
}

// BoundRuns lists the caller's default run first, followed by earlier runs.
func (s *Store) BoundRuns(owner string) ([]string, error) {
	rows, err := s.db.Query(context.Background(), "SELECT run_id,1 AS current_run,0 AS seq FROM bindings WHERE owner=? UNION ALL SELECT run_id,0 AS current_run,rowid AS seq FROM prior_bindings WHERE owner=? ORDER BY current_run DESC,seq DESC", owner, owner)
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(rows.Values))
	for _, row := range rows.Values {
		ids = append(ids, row[0].(string))
	}
	return ids, nil
}
