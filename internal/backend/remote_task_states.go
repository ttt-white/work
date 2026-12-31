package backend

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// A device sees its own retained tasks plus desktop counts per project. No
// prompt, model output or approval arguments are sent on this subscription.
type remoteTaskState struct {
	ID             string `json:"id"`
	Status         string `json:"status"`
	ApprovalID     string `json:"approvalId,omitempty"`
	ChangeCount    int    `json:"changeCount"`
	ChangeRevision uint64 `json:"changeRevision"`
}
type desktopChatCounts struct {
	Running int `json:"running"`
	Pending int `json:"pending"`
}
type remoteTaskStates struct {
	DesktopRevision uint64                       `json:"desktopRevision,omitempty"`
	Desktop         map[string]desktopChatCounts `json:"desktop,omitempty"`
	Revision        uint64                       `json:"revision"`
	States          []remoteTaskState            `json:"states,omitempty"`
}

// Lock ordering is workspace -> turn. Never notify while holding a turn lock.
func (w *remoteWorkspace) signalTasksLocked() {
	w.taskRevision++
	if w.taskChanged != nil {
		close(w.taskChanged)
		w.taskChanged = nil
	}
}
func (t *remoteTurn) signalTasks() {
	if t.owner == nil {
		return
	}
	t.owner.mu.Lock()
	defer t.owner.mu.Unlock()
	t.owner.signalTasksLocked()
}

// One long poll observes both sources. Their revisions only increase for the
// lifetime of the paired workspace. Subscribe before unlocking each store so a
// change between the two reads cannot be lost. Never hold both locks at once.
func (w *remoteWorkspace) taskVersion() (uint64, <-chan struct{}) {
	if w == nil {
		return 0, nil
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.taskRevision == 0 {
		w.taskRevision = 1
	}
	if w.taskChanged == nil {
		w.taskChanged = make(chan struct{})
	}
	return w.taskRevision, w.taskChanged
}

func (w *remoteWorkspace) watchTaskStates(ctx context.Context, revision uint64) (remoteTaskStates, error) {
	local, changed := w.taskVersion()
	desktop, hostChanged := w.desktop.taskVersion()
	if revision == local+desktop {
		select {
		case <-ctx.Done():
			return remoteTaskStates{}, ctx.Err()
		case <-changed:
		case <-hostChanged:
		case <-time.After(12 * time.Second):
			return remoteTaskStates{Revision: revision}, nil
		}
	}
	w.mu.Lock()
	result := remoteTaskStates{Revision: w.taskRevision}
	for _, t := range w.turns {
		t.mu.Lock()
		result.States = append(result.States, t.stateLocked())
		t.mu.Unlock()
	}
	w.mu.Unlock()
	if host := w.desktop; host != nil {
		host.mu.Lock()
		result.DesktopRevision = host.taskRevision
		result.Revision += host.taskRevision
		for _, t := range host.turns {
			t.mu.Lock()
			if !t.task.Done {
				if result.Desktop == nil {
					result.Desktop = map[string]desktopChatCounts{}
				}
				count := result.Desktop[t.task.Workspace]
				count.Running++
				if t.pending != nil {
					count.Pending++
				}
				result.Desktop[t.task.Workspace] = count
			}
			t.mu.Unlock()
		}
		host.mu.Unlock()
	}
	return result, nil
}

func (t *remoteTurn) stateLocked() remoteTaskState {
	state := remoteTaskState{ID: t.task.ID, Status: "running", ChangeCount: len(t.changes), ChangeRevision: t.changeRevision}
	switch {
	case t.task.Done:
		state.Status = "completed"
		if t.result.Interrupted || t.stopped {
			state.Status = "stopped"
		} else if t.failure != "" || t.result.Rejection != nil {
			state.Status = "failed"
		}
	case t.stopped:
		state.Status = "stopping"
	case t.pending != nil:
		state.Status = "pending"
		state.ApprovalID = t.pending.ID
	}
	return state
}

const (
	maxTaskChanges = 128
	maxTaskPatch   = 256 << 10
	maxTaskPatches = 2 << 20
)

type remoteTaskChange struct {
	ID        string `json:"id"`
	Path      string `json:"path"`
	Kind      string `json:"kind"`
	Added     int    `json:"added"`
	Removed   int    `json:"removed"`
	HasPatch  bool   `json:"hasPatch"`
	Truncated bool   `json:"truncated,omitempty"`
	Patch     string `json:"patch,omitempty"`
	callID    string
}
type remoteTaskChanges struct {
	Changes   []remoteTaskChange `json:"changes"`
	Truncated bool               `json:"truncated"`
}
type remoteChangeKey struct{}

// A turn has at most one local or remote receiver. Only structured tool
// completions supply patch data, independently of the model's text stream.
type toolChangeSink interface {
	changePath(string) string
	recordChange(callID, path, kind, patch string)
}

func toolPatchLines(patch string) (added, removed int) {
	inHunk := false
	hasHeaders := strings.Contains(patch, "\n+++ ") && strings.Contains(patch, "\n@@")
	for line := range strings.SplitSeq(patch, "\n") {
		switch {
		case strings.HasPrefix(line, "@@"):
			inHunk = true
		case hasHeaders && !inHunk && (strings.HasPrefix(line, "+++ ") || strings.HasPrefix(line, "--- ")):
			continue
		case strings.HasPrefix(line, "+"):
			added++
		case strings.HasPrefix(line, "-"):
			removed++
		}
	}
	return
}

func (t *remoteTurn) changePath(path string) string {
	path = strings.TrimPrefix(filepath.ToSlash(path), filepath.ToSlash(t.task.Workspace)+"/")
	return strings.TrimPrefix(path, "./")
}

// Only provider completion handlers can publish changes. In particular neither
// model text that resembles a tool chunk nor an approval preview is a patch.
func recordRemoteChange(ctx context.Context, callID, path, kind, patch string) {
	t, _ := ctx.Value(remoteChangeKey{}).(toolChangeSink)
	if t != nil && path != "" {
		t.recordChange(callID, path, kind, patch)
	}
}
func boundedToolPatch(patch string, remaining int) (string, bool) {
	limit := max(0, min(maxTaskPatch, remaining))
	if len(patch) > limit {
		return strings.ToValidUTF8(patch[:limit], ""), true
	}
	return patch, false
}

func (t *remoteTurn) recordChange(callID, path, kind, patch string) {
	t.mu.Lock()
	if t.task.Done {
		t.mu.Unlock()
		return
	}
	path = t.changePath(path)
	if path == "" {
		t.mu.Unlock()
		return
	}
	pos := len(t.changes)
	for i, c := range t.changes {
		if c.callID == callID && c.Path == path {
			pos = i
			break
		}
	}
	if pos == maxTaskChanges || len(path) > 4096 || len(callID) > 1024 {
		first := !t.changesTruncated
		t.changesTruncated = true
		if first {
			t.changeRevision++
		}
		t.mu.Unlock()
		if first {
			t.signalTasks()
		}
		return
	}
	var old remoteTaskChange
	if pos < len(t.changes) {
		old = t.changes[pos]
		if patch == "" && old.HasPatch {
			t.mu.Unlock()
			return
		}
	}
	change := remoteTaskChange{ID: strconv.Itoa(pos + 1), callID: strings.Clone(callID), Path: strings.Clone(path), Kind: kind}
	patch, change.Truncated = boundedToolPatch(patch, maxTaskPatches-t.patchBytes+len(old.Patch))
	change.Patch = strings.Clone(patch)
	change.HasPatch = patch != ""
	change.Added, change.Removed = toolPatchLines(patch)
	if change == old {
		t.mu.Unlock()
		return
	}
	if pos == len(t.changes) {
		t.changes = append(t.changes, change)
	} else {
		t.changes[pos] = change
	}
	t.patchBytes += len(change.Patch) - len(old.Patch)
	t.changeRevision++
	t.mu.Unlock()
	t.signalTasks()
}

func (w *remoteWorkspace) readTaskChanges(id, changeID string) (remoteTaskChanges, error) {
	w.mu.Lock()
	t := w.turns[id]
	w.mu.Unlock()
	if t == nil {
		return remoteTaskChanges{}, errRemoteTaskGone
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	result := remoteTaskChanges{Truncated: t.changesTruncated}
	for _, change := range t.changes {
		if changeID != "" {
			if changeID != change.ID {
				continue
			}
		} else {
			change.Patch = ""
		}
		result.Changes = append(result.Changes, change)
	}
	if changeID != "" && len(result.Changes) == 0 {
		return remoteTaskChanges{}, errors.New("文件变更已过期，请重新读取任务")
	}
	return result, nil
}

func prefixPatchLines(text, prefix string) string {
	if text == "" {
		return ""
	}
	text = text[:min(len(text), maxTaskPatch+1)]
	return prefix + strings.ReplaceAll(strings.TrimSuffix(text, "\n"), "\n", "\n"+prefix) + "\n"
}

// Some Codex versions report the entire source for add/delete, others
// supply a unified patch. Do not prefix an already formatted diff twice.
func recordCodexChange(ctx context.Context, call, path, kind, patch string) {
	if ctx.Value(remoteChangeKey{}) == nil {
		return
	}
	if (kind == "added" || kind == "deleted") && patch != "" && !strings.HasPrefix(patch, "@@") && !strings.HasPrefix(patch, "diff --git ") && !strings.HasPrefix(patch, "--- ") {
		mark := "+"
		if kind == "deleted" {
			mark = "-"
		}
		for line := range strings.SplitSeq(strings.TrimSuffix(patch, "\n"), "\n") {
			if !strings.HasPrefix(line, mark) {
				patch = prefixPatchLines(patch, mark)
				break
			}
		}
	}
	recordRemoteChange(ctx, call, path, kind, patch)
}

// Claude may attach a structured patch to the user frame for a single
// tool result. Never infer the edited file from a textual tool message.
func recordClaudePatch(ctx context.Context, call StreamedToolEvent, raw json.RawMessage) {
	t, _ := ctx.Value(remoteChangeKey{}).(toolChangeSink)
	if t == nil || len(raw) == 0 || call.Kind != "edit" || call.State != "completed" || call.FilePath == "" {
		return
	}
	var result struct {
		FilePath        string
		StructuredPatch []struct {
			OldStart, OldLines, NewStart, NewLines int
			Lines                                  []string
		}
	}
	if json.Unmarshal(raw, &result) != nil || len(result.StructuredPatch) == 0 {
		return
	}
	if result.FilePath != "" && t.changePath(result.FilePath) != t.changePath(call.FilePath) {
		return
	}
	var patch strings.Builder
	for _, hunk := range result.StructuredPatch {
		if len(hunk.Lines) == 0 {
			continue
		}
		fmt.Fprintf(&patch, "@@ -%d,%d +%d,%d @@\n", hunk.OldStart, hunk.OldLines, hunk.NewStart, hunk.NewLines)
		for _, line := range hunk.Lines {
			patch.WriteString(line)
			patch.WriteByte('\n')
			if patch.Len() > maxTaskPatch {
				break
			}
		}
		if patch.Len() > maxTaskPatch {
			break
		}
	}
	if patch.Len() > 0 {
		recordRemoteChange(ctx, call.CallID, call.FilePath, "modified", patch.String())
	}
}

// ACP diff blocks contain before/after text. Limit the replacement to the
// changed span rather than reporting every unchanged line as deleted/added.
func acpChangePatch(before, after string) string {
	if before == after {
		return ""
	}
	// Scan without allocating a slice for every line of a large source file.
	same := 0
	for {
		a, tailA, okA := strings.Cut(before, "\n")
		b, tailB, okB := strings.Cut(after, "\n")
		if !okA || !okB || a != b {
			break
		}
		before, after = tailA, tailB
		same++
	}
	for before != "" && after != "" {
		i := strings.LastIndexByte(before[:len(before)-1], '\n') + 1
		j := strings.LastIndexByte(after[:len(after)-1], '\n') + 1
		if before[i:] != after[j:] {
			break
		}
		before, after = before[:i], after[:j]
	}
	span := func(text string) string {
		if text == "" {
			return fmt.Sprintf("%d,0", same)
		}
		return fmt.Sprintf("%d,%d", same+1, strings.Count(strings.TrimSuffix(text, "\n"), "\n")+1)
	}
	return fmt.Sprintf("@@ -%s +%s @@\n", span(before), span(after)) + prefixPatchLines(before, "-") + prefixPatchLines(after, "+")
}
