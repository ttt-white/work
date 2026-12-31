package backend

import (
	"context"
	"encoding/json"
	"slices"
	"strconv"
	"strings"

	"github.com/egoist/mygo/plugins/sqlite"
)

// Only the explicit history-open path collects these, never session search or
// the preview index. A call or a patch in model text is not proof of an edit.
type sessionChangeHistory struct {
	root         string
	turn         int
	seedTurns    int
	started      bool
	at           int64
	calls        map[string]string
	changes      []sessionFileChange
	count, bytes int
}
type sessionFileChange struct {
	turn                    int
	at                      int64
	call, path, kind, patch string
}

func (h *sessionChangeHistory) nextTurn() {
	h.turn++
	h.calls = nil
	h.count, h.bytes = 0, 0
}
func (h *sessionChangeHistory) changePath(path string) string { return changeFile(h.root, path) }
func (h *sessionChangeHistory) recordChange(call, path, kind, patch string) {
	path = h.changePath(path)
	if path == "" || h.turn == 0 || call == "" || h.count > maxTaskChanges {
		return
	}
	// Retain at most one byte beyond the normal limits so the persistent
	// writer can still distinguish a partial patch from an exact fit.
	patch = patch[:min(len(patch), maxTaskPatch+1, max(1, maxTaskPatches-h.bytes+1))]
	h.changes = append(h.changes, sessionFileChange{h.turn, h.at, call, path, kind, strings.Clone(patch)})
	h.bytes += len(patch)
	h.count++
}
func (h *sessionChangeHistory) capture(agent, rowType string, row map[string]any, root string, at int64) {
	h.root, h.at = root, at
	if agent == "codex" && rowType == "event_msg" {
		payload, _ := row["payload"].(map[string]any)
		// A fork or a compacted conversation may have injected prior user
		// messages before its first real task. They own no new turn numbers.
		if payload["type"] == "task_started" && !h.started {
			h.started, h.seedTurns = true, h.turn
		}
		if h.turn == 0 || payload["type"] != "patch_apply_end" || payload["success"] != true {
			return
		}
		call, _ := payload["call_id"].(string)
		files, _ := payload["changes"].(map[string]any)
		paths := make([]string, 0, len(files))
		for path := range files {
			paths = append(paths, path)
		}
		slices.Sort(paths)
		ctx := context.WithValue(context.Background(), remoteChangeKey{}, h)
		for _, path := range paths {
			change, _ := files[path].(map[string]any)
			patch, _ := change["unified_diff"].(string)
			kind := "modified"
			switch change["type"] {
			case "add", "delete":
				if change["type"] == "add" {
					kind = "added"
				} else {
					kind = "deleted"
				}
				patch, _ = change["content"].(string)
			case "update":
			default:
				continue
			}
			recordCodexChange(ctx, call, path, kind, patch)
		}
		return
	}
	if h.turn == 0 || (agent != "claude" && agent != "pi") {
		return
	}
	msg, _ := row["message"].(map[string]any)
	parts, _ := msg["content"].([]any)
	if msg["role"] == "assistant" || (agent == "claude" && rowType == "assistant") {
		for _, block := range extractStructuredContentBlocks(parts) {
			for _, line := range block.ToolLines {
				if line.Kind == "edit" && line.callID != "" && line.FilePath != "" {
					if h.calls == nil {
						h.calls = map[string]string{}
					}
					h.calls[line.callID] = line.FilePath
				}
			}
		}
		return
	}
	if agent == "pi" && msg["role"] == "toolResult" && msg["isError"] == false {
		id, _ := msg["toolCallId"].(string)
		details, _ := msg["details"].(map[string]any)
		patch, _ := details["diff"].(string)
		h.recordChange(id, h.calls[id], "modified", patch)
		return
	}
	if agent != "claude" || rowType != "user" {
		return
	}
	for _, part := range parts {
		result, _ := part.(map[string]any)
		if result["type"] != "tool_result" || result["is_error"] != false {
			continue
		}
		id, _ := result["tool_use_id"].(string)
		path := h.calls[id]
		if path == "" {
			continue
		}
		before := len(h.changes)
		if len(parts) == 1 && row["toolUseResult"] != nil {
			raw, _ := json.Marshal(row["toolUseResult"])
			recordClaudePatch(context.WithValue(context.Background(), remoteChangeKey{}, h), StreamedToolEvent{Kind: "edit", FilePath: path, CallID: id, State: "completed"}, raw)
		}
		if len(h.changes) == before {
			h.recordChange(id, path, "modified", "")
		}
	}
}

// A local conversation can span several native logs after compaction. Prefer
// its journal and offset. For older logs import only confirmed structured data.
func (s *AppService) restoreSessionChanges(ctx context.Context, d *SessionDetailResult, h *sessionChangeHistory) error {
	scope := ChatChangeScope{Path: d.ProjectPath, ConversationID: d.ID}
	return s.chatChangeDB(ctx, scope, func(tx *sqlite.Tx) error {
		rows, err := tx.Query("SELECT chat,turn_offset FROM chat_sources WHERE workspace=? AND source=?", scope.Path, d.ID)
		if err != nil {
			return err
		}
		if len(rows.Values) > 0 {
			d.ChangeConversationID = rows.Values[0][0].(string)
			d.ChangeOffset = max(0, changeInt(rows.Values[0], 1)-h.seedTurns)
		} else {
			for _, c := range h.changes {
				if _, err := writeChatChange(tx, scope, c.turn, "history:"+strconv.Itoa(c.turn), c.call, c.path, c.kind, c.patch, c.at); err != nil {
					return err
				}
			}
		}
		d.ChangeTurn = d.ChangeOffset + h.turn
		if d.ChangeConversationID != "" {
			latest, err := tx.Query("SELECT COALESCE(MAX(turn),0) FROM chat_turns WHERE workspace=? AND chat=?", scope.Path, d.ChangeConversationID)
			if err != nil {
				return err
			}
			d.ChangeTurn = max(d.ChangeTurn, changeInt(latest.Values[0], 0))
		}
		return nil
	})
}
