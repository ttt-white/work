package backend

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"strings"
)

// A phone requests the index for the selected checkout only. Detailed text is
// loaded independently; previews, tool output and attachments stay on the host.
type mobileSessionRef struct {
	ID        string `json:"id"`
	Agent     string `json:"agent"`
	FilePath  string `json:"filePath"`
	UpdatedAt int64  `json:"updatedAt"`
}
type mobileSessionRow struct {
	mobileSessionRef
	Title string `json:"title"`
	Model string `json:"model"`
}
type mobileSessionList struct {
	Records []mobileSessionRow `json:"records"`
	More    bool               `json:"more"`
}
type mobileTranscript struct {
	Version   string                  `json:"version"`
	Messages  []SessionMessagePreview `json:"messages"`
	Truncated bool                    `json:"truncated"`
	Model     string                  `json:"model"`
	Effort    string                  `json:"effort"`
	Resume    *CodexResume            `json:"resume,omitempty"`
}

var errChatChanged = errors.New("电脑上的对话已更新或正在运行，请重新打开对话历史")

// A retained task owned by a different device must not reappear here through
// the native Codex journal. The tasks/readTurn APIs remain owner-only.
func (r *remoteRouter) otherDeviceThreads(w *remoteWorkspace) map[string]bool {
	threads := map[string]bool{}
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, owner := range r.owners {
		if owner == w {
			continue
		}
		owner.mu.Lock()
		for _, t := range owner.turns {
			t.mu.Lock()
			if resume := t.task.Resume; resume != nil {
				threads["codex:"+resume.ThreadID] = true
			}
			t.mu.Unlock()
		}
		owner.mu.Unlock()
	}
	return threads
}

func (r *remoteRouter) mobileSessionHistory(ctx context.Context, w *remoteWorkspace, path string, depth int) (mobileSessionList, error) {
	if !r.app.mobileProject(w, path) {
		return mobileSessionList{}, errWorkspaceChanged
	}
	depth = sessionDepth(depth)
	records, err := r.app.SessionHistoryDepth(ctx, depth)
	if err != nil {
		return mobileSessionList{}, err
	}
	if !r.app.mobileProject(w, path) {
		return mobileSessionList{}, errWorkspaceChanged
	}
	private := r.otherDeviceThreads(w)
	result := mobileSessionList{More: len(records) == depth && depth < maxSessionResults}
	for _, row := range records {
		if row.ProjectPath != path || row.MessageCount == 0 || private[row.ID] {
			continue
		}
		result.Records = append(result.Records, mobileSessionRow{
			mobileSessionRef: mobileSessionRef{row.ID, row.Agent, row.FilePath, row.UpdatedAt},
			Title:            row.Title, Model: row.Model,
		})
	}
	return result, nil
}

func (r *remoteRouter) openMobileSession(w *remoteWorkspace, path string, ref mobileSessionRef) (*os.File, os.FileInfo, error) {
	if !r.app.mobileProject(w, path) || r.otherDeviceThreads(w)[ref.ID] {
		return nil, nil, errWorkspaceChanged
	}
	f, _, err := openLocalSessionFile(ref.FilePath, ref.Agent)
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err == nil && info.ModTime().UnixMilli() == ref.UpdatedAt {
		row, ok := ParseSessionPreview(f, SessionCandidate{Agent: ref.Agent, Path: ref.FilePath, ModTime: ref.UpdatedAt})
		if ok && row.ID == ref.ID && row.ProjectPath == path {
			if _, err = f.Seek(0, io.SeekStart); err == nil {
				return f, info, nil
			}
		}
	}
	f.Close()
	return nil, nil, errChatChanged
}

// Scan only visible messages. In particular, do not build the Vault's full tree
// of image data, reasoning blocks and tool results just to show a phone preview.
func (r *remoteRouter) mobileSessionDetail(ctx context.Context, w *remoteWorkspace, path string, ref mobileSessionRef) (mobileTranscript, error) {
	f, info, err := r.openMobileSession(w, path, ref)
	if err != nil {
		return mobileTranscript{}, err
	}
	defer f.Close()
	transcript := mobileTranscript{Version: versionWithID(info, sessionFileID(f, info))}
	source := io.LimitReader(f, info.Size())
	if ref.Agent == "codex" {
		source = CodexImageStream(source, 0)
		resume := &CodexResume{ThreadID: strings.TrimPrefix(ref.ID, "codex:"), FilePath: ref.FilePath}
		if _, err := resume.validate(path); err == nil {
			transcript.Resume = resume
		}
	}
	scanner := bufio.NewScanner(source)
	scanner.Buffer(make([]byte, 64<<10), 16<<20)
	var mirror codexMessageMirror
	const maxText = 256 << 10
	size := 0
	for scanner.Scan() {
		if err := ctx.Err(); err != nil {
			return mobileTranscript{}, err
		}
		var row map[string]any
		if json.Unmarshal(scanner.Bytes(), &row) != nil {
			continue
		}
		updateSessionSelection(ref.Agent, row, &transcript.Model, &transcript.Effort)
		role, text := sessionTextMessage(ref.Agent, row, true)
		if ref.Agent == "codex" {
			kind, _ := row["type"].(string)
			if mirror.paired(kind, role, text) {
				continue
			}
		}
		text = strings.TrimSpace(text)
		if role == "" || text == "" {
			continue
		}
		if len(text) > maxText {
			text = strings.Clone(strings.ToValidUTF8(text[len(text)-maxText:], ""))
			transcript.Truncated = true
		}
		for len(transcript.Messages) >= 80 || size+len(text) > maxText {
			size -= len(transcript.Messages[0].Text)
			transcript.Messages[0] = SessionMessagePreview{}
			transcript.Messages = transcript.Messages[1:]
			transcript.Truncated = true
		}
		size += len(text)
		transcript.Messages = append(transcript.Messages, SessionMessagePreview{Role: role, Text: text})
	}
	if err := scanner.Err(); err != nil {
		return mobileTranscript{}, errors.New("对话日志过大或读取失败，请在电脑上查看")
	}
	if latest, err := f.Stat(); err != nil || !sameFileVersion(info, latest) || !r.app.mobileProject(w, path) {
		return mobileTranscript{}, errChatChanged
	}
	if len(transcript.Messages) == 0 {
		return mobileTranscript{}, errors.New("这条记录没有可读取的对话文本")
	}
	return transcript, nil
}

// Check the selected source again at submission. A stale page must not silently
// fork the wrong desktop turn or send a second prompt while it is still running.
type remoteChatRequest struct {
	TurnRequest
	DesktopTurn    string            `json:"desktopTurn,omitempty"`
	ParentTurn     string            `json:"parentTurn,omitempty"`
	Session        *mobileSessionRef `json:"session,omitempty"`
	SessionVersion string            `json:"sessionVersion,omitempty"`
}

func (r *remoteRouter) startChat(w *remoteWorkspace, id string, req remoteChatRequest) error {
	if req.DesktopTurn == "" && req.Session == nil && req.ParentTurn == "" {
		return w.startTurn(r.app, id, req.TurnRequest, false)
	}
	if ref := req.Session; ref != nil {
		f, info, err := r.openMobileSession(w, req.Path, *ref)
		if err != nil {
			return err
		}
		version := versionWithID(info, sessionFileID(f, info))
		f.Close()
		if req.DesktopTurn != "" || version != req.SessionVersion {
			return errChatChanged
		}
		if req.Resume != nil && (ref.Agent != "codex" || "codex:"+req.Resume.ThreadID != ref.ID || req.Resume.FilePath != ref.FilePath) {
			return errChatChanged
		}
	}
	if !r.app.mobileProject(w, req.Path) || req.Resume != nil && (req.Agent != "codex" || r.otherDeviceThreads(w)["codex:"+req.Resume.ThreadID]) {
		return errChatChanged
	}
	// A new desktop turn cannot replace the selected one between validation
	// and acceptance. No file I/O is performed under this lock.
	store := &r.app.desktopChats
	store.mu.Lock()
	defer store.mu.Unlock()
	var source *remoteTurn
	if req.ParentTurn != "" {
		if req.DesktopTurn != "" || req.Session != nil {
			return errChatChanged
		}
		w.mu.Lock()
		parent := w.turns[req.ParentTurn]
		w.mu.Unlock()
		if parent == nil {
			return errChatChanged
		}
		parent.mu.Lock()
		valid := parent.task.Done && parent.task.Workspace == req.Path && parent.task.Branch == req.Branch
		parent.mu.Unlock()
		if !valid {
			return errChatChanged
		}
		if parent.desktopTab.tab != "" {
			source = parent
		}
	}
	if req.DesktopTurn != "" {
		t := store.turns[req.DesktopTurn]
		if t == nil {
			return errChatChanged
		}
		t.mu.Lock()
		task := t.task
		t.mu.Unlock()
		if !task.Done || task.Workspace != req.Path || task.Branch != req.Branch || (req.Resume != nil && (task.Resume == nil || *task.Resume != *req.Resume)) {
			return errChatChanged
		}
		source = t
	}
	if source != nil && (source.messageID == "" || !r.app.latestMobileSourceLocked(source)) {
		return errChatChanged
	}
	if req.Resume != nil {
		// A newly created native thread has no incoming resume handle and
		// therefore no writer reservation until the next turn.
		for _, t := range store.turns {
			t.mu.Lock()
			busy := !t.task.Done && t.task.Resume != nil && t.task.Resume.ThreadID == req.Resume.ThreadID
			t.mu.Unlock()
			if busy {
				return errChatChanged
			}
		}
	}
	return w.startTurn(r.app, id, req.TurnRequest, true, source)
}
