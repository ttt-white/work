package backend

import (
	"context"
	"crypto/rand"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Only background dispatch code can set this key. A request sent over MyGo
// cannot select an arbitrary Pi file, Claude session or ACP conversation.
type workerSessionKey struct{}
type workerSession struct {
	id, mode string
	started  bool
}

func workerSessionOf(ctx context.Context) *workerSession {
	v, _ := ctx.Value(workerSessionKey{}).(*workerSession)
	return v
}
func newSessionID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = (b[6] & 15) | 0x40
	b[8] = (b[8] & 63) | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
}
func savedWorkerSession(agent, id, path string) bool {
	if !uuidLikePattern.MatchString(id) {
		return false
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return false
	}
	file := ""
	if agent == "pi" {
		file = findPiSessionFile(home, id)
	} else if agent == "claude" {
		matches, _ := filepath.Glob(filepath.Join(home, ".claude", "projects", "*", id+".jsonl"))
		if len(matches) == 1 {
			file = matches[0]
		}
	}
	if file == "" {
		return false
	}
	f, _, err := openLocalSessionFile(file, agent)
	if err != nil {
		return false
	}
	defer f.Close()
	row, ok := ParseSessionPreview(f, SessionCandidate{Agent: agent, Path: file})
	return ok && row.ID == agent+":"+id && row.ProjectPath == path
}
func (s *AppService) workerSessionContext(ctx context.Context, r *OrchestrationRun, i int, req *TurnRequest) context.Context {
	w := &r.Workers[i]
	if isExecutionTurn(ctx) {
		req.Resume = nil
		return context.WithValue(ctx, workerSessionKey{}, &workerSession{mode: "private"})
	}
	state := providerSession(req.Agent, w.SessionID, req.Path)
	if w.SessionMode == "context" && state.mode == "new" {
		state.mode = "context"
	}
	if req.Agent == "codex" {
		if req.Resume != nil {
			if _, err := req.Resume.validate(req.Path); err != nil {
				req.Resume = nil
				w.Thread = nil
				state.id = ""
			} else {
				state.mode = "resumed"
			}
		}
	}
	return context.WithValue(ctx, workerSessionKey{}, state)
}

func providerSession(agent, id, path string) *workerSession {
	state := &workerSession{id: id, mode: "new"}
	if id != "" {
		state.mode = "context"
	}
	if agent == "pi" || agent == "claude" {
		if savedWorkerSession(agent, id, path) {
			state.mode = "resumed"
		} else {
			state.id = newSessionID()
		}
	}
	return state
}
func workerArgs(ctx context.Context, agent string, args []string) []string {
	if isExecutionTurn(ctx) {
		if agent == "pi" {
			return append(args, "--no-extensions", "--no-approve")
		}
		return args
	}
	state := workerSessionOf(ctx)
	if state == nil {
		return args
	}
	args = slices.DeleteFunc(args, func(arg string) bool { return arg == "--no-session" || arg == "--no-session-persistence" })
	if agent == "pi" {
		args = append(args, "--no-extensions", "--no-approve")
	}
	flag := "--session-id"
	if agent == "claude" && state.mode == "resumed" {
		flag = "--resume"
	}
	return append(args, flag, state.id)
}
func (s *AppService) storeWorkerSession(ctx context.Context, w *OrchestrationWorker, agent string) {
	state := workerSessionOf(ctx)
	if state == nil {
		return
	}
	w.SessionMode = state.mode
	w.SessionID = state.id
	if state.mode == "context" && !strings.Contains(w.Warning, "原生会话") {
		w.Warning += " 无法确认原生会话已恢复，已用交接上下文新建会话。"
	}
}
