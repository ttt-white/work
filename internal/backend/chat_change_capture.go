package backend

import (
	"context"
	"path/filepath"
	"time"

	"github.com/egoist/mygo/plugins/sqlite"
)

// The checkpoint owns the before/after snapshots for an actual file restore.
// The journal independently keeps only the edits reported by the provider.
type chatChangeCapture struct {
	app        *AppService
	scope      ChatChangeScope
	turn       int
	message    string
	checkpoint *chatCapture
}

// Renderers normally agree on the next turn. A second window or a stale
// cache can propose an occupied number. Reserve the number before any tool
// starts, with the assistant message ID as the idempotency key.
func (c *chatChangeCapture) reserveTurn(ctx context.Context) bool {
	var assigned int
	var created bool
	err := c.app.chatChangeDB(ctx, c.scope, func(tx *sqlite.Tx) error {
		root, chat := c.scope.Path, c.scope.ConversationID
		rows, err := tx.Query(`SELECT turn FROM chat_turns WHERE workspace=? AND chat=? AND message=?`, root, chat, c.message)
		if err != nil {
			return err
		}
		if len(rows.Values) != 0 {
			assigned = changeInt(rows.Values[0], 0)
			return nil
		}
		rows, err = tx.Query(`SELECT COALESCE(MAX(turn),0) FROM chat_turns WHERE workspace=? AND chat=?`, root, chat)
		if err != nil {
			return err
		}
		assigned = max(c.turn, changeInt(rows.Values[0], 0)+1)
		_, err = tx.Execute(`INSERT INTO chat_turns(workspace,chat,turn,message) VALUES(?,?,?,?)`, root, chat, assigned, c.message)
		created = err == nil
		return err
	})
	if err != nil {
		// An unavailable journal must not prevent sending the request.
		return false
	}
	if assigned != c.turn {
		c.turn = assigned
		if sink, ok := ctx.Value(approvalSinkKey{}).(approvalSink); ok && sink.send != nil {
			_ = sink.send(TurnUpdate{ChangeTurn: assigned})
		}
	}
	return created
}

func (c *chatChangeCapture) releaseRejectedTurn() {
	_ = c.app.chatChangeDB(context.Background(), c.scope, func(tx *sqlite.Tx) error {
		_, err := tx.Execute(`DELETE FROM chat_turns WHERE workspace=? AND chat=? AND turn=? AND message=? AND NOT EXISTS
  (SELECT 1 FROM chat_changes c WHERE c.workspace=chat_turns.workspace AND c.chat=chat_turns.chat AND c.turn=chat_turns.turn)`,
			c.scope.Path, c.scope.ConversationID, c.turn, c.message)
		return err
	})
}

func changeFile(root, path string) string {
	if path == "" {
		return ""
	}
	if filepath.IsAbs(path) {
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return ""
		}
		path = rel
	}
	clean, err := validateRelativeGitPath(filepath.ToSlash(filepath.Clean(path)))
	if err != nil {
		return ""
	}
	return clean
}
func (c *chatChangeCapture) changePath(path string) string { return changeFile(c.scope.Path, path) }

func (c *chatChangeCapture) recordChange(callID, path, kind, patch string) {
	if c.checkpoint != nil {
		c.checkpoint.recordChange(callID, path, kind, patch)
	}
	path = c.changePath(path)
	if path == "" {
		return
	}
	// A stop can race the successful result. Finish persisting that result even
	// if the underlying turn context is already cancelled.
	var changed bool
	err := c.app.chatChangeDB(context.Background(), c.scope, func(tx *sqlite.Tx) error {
		var err error
		changed, err = writeChatChange(tx, c.scope, c.turn, c.message, callID, path, kind, patch, time.Now().UnixMilli())
		return err
	})
	if changed || err != nil {
		_ = ChatChangesChanged.Broadcast(c.scope)
	}
}

func rememberChatSource(ctx context.Context, agent, id string) {
	c, ok := ctx.Value(remoteChangeKey{}).(*chatChangeCapture)
	if !ok || !validChangeID(id) {
		return
	}
	offset := c.turn - 1
	if c.scope.ConversationID == agent+":"+id {
		offset = 0
	}
	_ = c.app.chatChangeDB(context.Background(), c.scope, func(tx *sqlite.Tx) error {
		_, err := tx.Execute(`INSERT OR IGNORE INTO chat_sources(workspace,source,chat,turn_offset) VALUES(?,?,?,?)`, c.scope.Path, agent+":"+id, c.scope.ConversationID, offset)
		return err
	})
}

func writeChatChange(tx *sqlite.Tx, scope ChatChangeScope, turn int, message, callID, path, kind, patch string, at int64) (bool, error) {
	root, chat := scope.Path, scope.ConversationID
	if _, err := tx.Execute(`INSERT OR IGNORE INTO chat_turns(workspace,chat,turn,message) VALUES(?,?,?,?)`, root, chat, turn, message); err != nil {
		return false, err
	}
	// Repeated snapshots can add a patch to an earlier path-only result. Do
	// not spend a second slot or count the old bytes against the same patch.
	rows, err := tx.Query(`SELECT COUNT(c.id),COALESCE(SUM(c.bytes),0) FROM chat_turns t LEFT JOIN chat_changes c
   ON t.workspace=c.workspace AND t.chat=c.chat AND t.turn=c.turn AND NOT (c.call_id=? AND c.path=?)
   WHERE t.workspace=? AND t.chat=? AND t.turn=? AND t.message=? GROUP BY t.turn`, callID, path, root, chat, turn, message)
	if err != nil {
		return false, err
	}
	if len(rows.Values) == 0 {
		return false, errChatChanges
	}
	r := rows.Values[0]
	if changeInt(r, 0) >= maxTaskChanges || len(path) > 4096 || len(callID) > 1024 {
		result, err := tx.Execute(`UPDATE chat_turns SET truncated=1 WHERE workspace=? AND chat=? AND turn=? AND truncated=0`, root, chat, turn)
		return result.Changes > 0, err
	}
	patch, truncated := boundedToolPatch(patch, maxTaskPatches-changeInt(r, 1))
	added, removed := toolPatchLines(patch)
	result, err := tx.Execute(`INSERT INTO chat_changes(workspace,chat,turn,call_id,path,kind,at,added,removed,patch,bytes,truncated)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(workspace,chat,turn,call_id,path) DO UPDATE SET
   kind=excluded.kind,added=excluded.added,removed=excluded.removed,patch=excluded.patch,bytes=excluded.bytes,truncated=excluded.truncated,
   revision=chat_changes.revision+1
   WHERE (excluded.bytes>0 OR (chat_changes.bytes=0 AND chat_changes.truncated=0)) AND
   (excluded.patch!=chat_changes.patch OR excluded.kind!=chat_changes.kind OR excluded.truncated!=chat_changes.truncated)`,
		root, chat, turn, callID, path, kind, at, added, removed, patch, len(patch), truncated)
	return result.Changes > 0, err
}
