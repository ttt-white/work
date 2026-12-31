package backend

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/sqlite"
)

// A conversation outlives its tab, its current provider thread and the bounded
// transcript cache. The only writers of patches are structured tool handlers.
type ChatChangeScope struct {
	Path           string `json:"path"`
	ConversationID string `json:"conversationId"`
}

type ChatChangeSummary struct {
	Files     int  `json:"files"`
	Edits     int  `json:"edits"`
	Added     int  `json:"added"`
	Removed   int  `json:"removed"`
	LastTurn  int  `json:"lastTurn"`
	Truncated bool `json:"truncated"`
}

type ChatChangeRecord struct {
	ID        string `json:"id"`
	Turn      int    `json:"turn"`
	CallID    string `json:"callId"`
	Path      string `json:"path"`
	Kind      string `json:"kind"`
	At        int64  `json:"at"`
	Added     int    `json:"added"`
	Removed   int    `json:"removed"`
	HasPatch  bool   `json:"hasPatch"`
	Revision  int    `json:"revision"`
	Truncated bool   `json:"truncated"`
	Withdrawn bool   `json:"withdrawn"`
	Restored  bool   `json:"restored"`
}

var ChatChangesChanged = mygo.NewEvent[ChatChangeScope]("chat-changes-changed")
var errChatChanges = errors.New("无法读取此对话的变更记录")

func validChangeID(id string) bool {
	return id != "" && len(id) <= 1024 && !strings.ContainsRune(id, 0)
}

// Keep review data out of the rebuildable session index and out of worktrees.
// A database is opened only for a read or a confirmed change, never per token.
func (s *AppService) chatChangeDB(ctx context.Context, scope ChatChangeScope, fn func(*sqlite.Tx) error) error {
	p := s.Projects
	if p == nil || p.File == "" || !validChangeID(scope.ConversationID) || scope.Path == "" || workspaceWindowID(ctx) < 0 {
		return errChatChanges
	}
	p.Mu.Lock()
	known := slices.Contains(p.Paths, scope.Path)
	p.Mu.Unlock()
	if !known {
		return errChatChanges
	}
	s.changeMu.Lock()
	defer s.changeMu.Unlock()
	dir := filepath.Dir(p.File)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	name := filepath.Join(dir, "chat-changes.sqlite")
	if st, err := os.Lstat(name); err == nil && !st.Mode().IsRegular() {
		return errChatChanges
	}
	db, err := sqlite.Open(ctx, name, sqlite.OpenOptions{BusyTimeout: time.Second})
	if err != nil {
		return err
	}
	defer db.Close()
	if err = os.Chmod(name, 0600); err != nil {
		return err
	}
	return db.TransactionFunc(ctx, func(tx *sqlite.Tx) error {
		for _, sql := range []string{
			`CREATE TABLE IF NOT EXISTS chat_sources (
    workspace TEXT NOT NULL, source TEXT NOT NULL, chat TEXT NOT NULL, turn_offset INTEGER NOT NULL,
    PRIMARY KEY(workspace,source))`,
			`CREATE TABLE IF NOT EXISTS chat_turns (
    workspace TEXT NOT NULL, chat TEXT NOT NULL, turn INTEGER NOT NULL, message TEXT NOT NULL,
    withdrawn INTEGER NOT NULL DEFAULT 0, restored INTEGER NOT NULL DEFAULT 0, truncated INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(workspace,chat,turn))`,
			`CREATE UNIQUE INDEX IF NOT EXISTS chat_message ON chat_turns(workspace,chat,message)`,
			`CREATE TABLE IF NOT EXISTS chat_changes (
    id INTEGER PRIMARY KEY, workspace TEXT NOT NULL, chat TEXT NOT NULL, turn INTEGER NOT NULL,
    call_id TEXT NOT NULL, path TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL,
    added INTEGER NOT NULL, removed INTEGER NOT NULL, patch TEXT NOT NULL, bytes INTEGER NOT NULL, truncated INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1, UNIQUE(workspace,chat,turn,call_id,path))`,
		} {
			if _, err := tx.Execute(sql); err != nil {
				return err
			}
		}
		return fn(tx)
	})
}

func changeInt(row []any, i int) int { return int(row[i].(int64)) }

func (s *AppService) ChatChangeSummary(ctx context.Context, scope ChatChangeScope) (ChatChangeSummary, error) {
	var summary ChatChangeSummary
	err := s.chatChangeDB(ctx, scope, func(tx *sqlite.Tx) error {
		rows, err := tx.Query(`SELECT COUNT(DISTINCT path), COUNT(*), COALESCE(SUM(added),0), COALESCE(SUM(removed),0), COALESCE(MAX(truncated),0)
   FROM chat_changes WHERE workspace=? AND chat=?`, scope.Path, scope.ConversationID)
		if err != nil {
			return err
		}
		r := rows.Values[0]
		summary.Files, summary.Edits, summary.Added, summary.Removed = changeInt(r, 0), changeInt(r, 1), changeInt(r, 2), changeInt(r, 3)
		turns, err := tx.Query(`SELECT COALESCE(MAX(turn),0), COALESCE(MAX(truncated),0) FROM chat_turns WHERE workspace=? AND chat=?`, scope.Path, scope.ConversationID)
		if err != nil {
			return err
		}
		summary.LastTurn = changeInt(turns.Values[0], 0)
		summary.Truncated = changeInt(r, 4) != 0 || changeInt(turns.Values[0], 1) != 0
		return nil
	})
	return summary, err
}

func (s *AppService) ChatChanges(ctx context.Context, scope ChatChangeScope) ([]ChatChangeRecord, error) {
	records := []ChatChangeRecord{}
	err := s.chatChangeDB(ctx, scope, func(tx *sqlite.Tx) error {
		rows, err := tx.Query(`SELECT CAST(c.id AS TEXT),c.turn,c.call_id,c.path,c.kind,c.at,c.added,c.removed,c.bytes,c.truncated,t.withdrawn,t.restored,c.revision
   FROM chat_changes c JOIN chat_turns t USING(workspace,chat,turn)
   WHERE c.workspace=? AND c.chat=? ORDER BY c.turn DESC, c.id DESC`, scope.Path, scope.ConversationID)
		if err != nil {
			return err
		}
		for _, r := range rows.Values {
			records = append(records, ChatChangeRecord{
				ID: r[0].(string), Turn: changeInt(r, 1), CallID: r[2].(string), Path: r[3].(string),
				Kind: r[4].(string), At: r[5].(int64), Added: changeInt(r, 6), Removed: changeInt(r, 7),
				HasPatch: changeInt(r, 8) > 0, Truncated: changeInt(r, 9) != 0,
				Withdrawn: changeInt(r, 10) != 0, Restored: changeInt(r, 11) != 0, Revision: changeInt(r, 12),
			})
		}
		return nil
	})
	return records, err
}

func (s *AppService) ChatChangePatch(ctx context.Context, scope ChatChangeScope, id string) (string, error) {
	var patch string
	err := s.chatChangeDB(ctx, scope, func(tx *sqlite.Tx) error {
		rows, err := tx.Query("SELECT patch FROM chat_changes WHERE workspace=? AND chat=? AND id=?", scope.Path, scope.ConversationID, id)
		if err != nil {
			return err
		}
		if len(rows.Values) != 1 {
			return errChatChanges
		}
		patch = rows.Values[0][0].(string)
		return nil
	})
	return patch, err
}

// A fork gets independent records. Later edits or rewinds of either side must
// not change the other. The cutoff is a turn number, not a visible row index.
func (s *AppService) ForkChatChanges(ctx context.Context, scope ChatChangeScope, target string, through int) error {
	if through < 1 || !validChangeID(target) || target == scope.ConversationID {
		return errChatChanges
	}
	err := s.chatChangeDB(ctx, scope, func(tx *sqlite.Tx) error {
		if _, err := tx.Execute(`INSERT INTO chat_turns(workspace,chat,turn,message,withdrawn,restored,truncated)
   SELECT workspace,?,turn,message,withdrawn,restored,truncated FROM chat_turns WHERE workspace=? AND chat=? AND turn<=?`, target, scope.Path, scope.ConversationID, through); err != nil {
			return err
		}
		_, err := tx.Execute(`INSERT INTO chat_changes(workspace,chat,turn,call_id,path,kind,at,added,removed,patch,bytes,truncated)
   SELECT workspace,?,turn,call_id,path,kind,at,added,removed,patch,bytes,truncated FROM chat_changes WHERE workspace=? AND chat=? AND turn<=? ORDER BY id`, target, scope.Path, scope.ConversationID, through)
		return err
	})
	if err == nil {
		_ = ChatChangesChanged.Broadcast(ChatChangeScope{Path: scope.Path, ConversationID: target})
	}
	return err
}

// Rewinding a conversation alone leaves the workspace untouched. Keep that
// distinct from a successful file restore and retain the original patch.
func (s *AppService) RewindChatChanges(ctx context.Context, scope ChatChangeScope, from, through int, restored bool) error {
	if from < 1 || through < from {
		return errChatChanges
	}
	err := s.chatChangeDB(ctx, scope, func(tx *sqlite.Tx) error {
		_, err := tx.Execute(`UPDATE chat_turns SET withdrawn=1,restored=? WHERE workspace=? AND chat=? AND turn BETWEEN ? AND ? AND withdrawn=0`, restored, scope.Path, scope.ConversationID, from, through)
		return err
	})
	if err == nil {
		_ = ChatChangesChanged.Broadcast(scope)
	}
	return err
}
