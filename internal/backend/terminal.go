package backend

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
)

type ContinueInTerminalRequest struct {
	AgentSession  *AgentSessionRef `json:"agentSession,omitempty"`
	WorkspacePath string           `json:"workspacePath"`
	Agent         string           `json:"agent"`
	SessionID     string           `json:"sessionId"`
	Model         string           `json:"model"`
}

type ContinueInTerminalResult struct {
	Command  string `json:"command"`
	Terminal string `json:"terminal"`
	Launched bool   `json:"launched"`
}

type TerminalStartRequest struct {
	AgentSession     *AgentSessionRef        `json:"agentSession,omitempty"`
	AgentArgs        string                  `json:"agentArgs,omitempty"`
	InitialDirectory string                  `json:"initialDirectory,omitempty"`
	Handoff          *TerminalHandoffOptions `json:"handoff,omitempty"`
	WorkspacePath    string                  `json:"workspacePath"`
	Agent            string                  `json:"agent"`
	SessionID        string                  `json:"sessionId"`
	Model            string                  `json:"model"`
	Command          string                  `json:"command"`
	Cols             uint16                  `json:"cols"`
	Rows             uint16                  `json:"rows"`
	InheritCwdFrom   string                  `json:"inheritCwdFrom,omitempty"`
}

type TerminalStartResult struct {
	ID      string `json:"id"`
	Command string `json:"command"`
	Title   string `json:"title"`
}

var uuidLikePattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
var embeddedUUIDPattern = regexp.MustCompile(`[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}`)

func normalizeClaudeSessionID(sessionID string) string {
	id := stripAgentPrefix(sessionID)
	if strings.HasSuffix(strings.ToLower(id), ".jsonl") {
		return strings.TrimSuffix(filepath.Base(id), filepath.Ext(id))
	}
	return id
}

func extractCodexSessionIDFromFile(path string) string {
	f, err := os.Open(path)
	if err != nil {
		return ""
	}
	defer f.Close()
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 16<<10), 1<<20)
	for i := 0; i < 16 && scanner.Scan(); i++ {
		line := scanner.Bytes()
		if len(line) == 0 || line[0] != '{' {
			continue
		}
		var row map[string]any
		if json.Unmarshal(line, &row) != nil {
			continue
		}
		if sid := extractSessionIDFromRow(row); sid != "" {
			return sid
		}
	}
	return ""
}

func normalizeCodexSessionID(sessionID string) string {
	id := stripAgentPrefix(sessionID)
	if strings.HasSuffix(strings.ToLower(id), ".jsonl") {
		if sid := extractCodexSessionIDFromFile(id); sid != "" {
			return sid
		}
		base := strings.TrimSuffix(filepath.Base(id), filepath.Ext(id))
		if m := embeddedUUIDPattern.FindString(base); m != "" {
			return m
		}
		return base
	}
	if m := embeddedUUIDPattern.FindString(id); m != "" && strings.HasPrefix(id, "rollout-") {
		return m
	}
	return id
}

func ShellSingleQuote(value string) string {
	if runtime.GOOS == "windows" {
		return "'" + strings.ReplaceAll(value, "'", "''") + "'"
	}
	return "'" + strings.ReplaceAll(value, "'", `'\''`) + "'"
}

func stripAgentPrefix(sessionID string) string {
	id := strings.TrimSpace(sessionID)
	for _, prefix := range []string{"pi:", "claude:", "codex:"} {
		if strings.HasPrefix(id, prefix) {
			return strings.TrimPrefix(id, prefix)
		}
	}
	return id
}

func findPiSessionFile(home, sessionID string) string {
	id := stripAgentPrefix(sessionID)
	if id == "" || home == "" {
		return ""
	}
	if strings.HasSuffix(id, ".jsonl") {
		if fi, err := os.Stat(id); err == nil && !fi.IsDir() {
			return id
		}
	}
	root := filepath.Join(home, ".pi", "agent", "sessions")
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return ""
	}
	var found string
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".jsonl") {
			return nil
		}
		base := strings.TrimSuffix(d.Name(), ".jsonl")
		if base == id || strings.HasSuffix(base, "_"+id) || strings.Contains(base, id) {
			found = path
			return filepath.SkipAll
		}
		return nil
	})
	return found
}

func hasCodexSession(home, sessionID string) bool {
	id := stripAgentPrefix(sessionID)
	if id == "" || home == "" {
		return false
	}
	root := filepath.Join(codexHome(home), "sessions")
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return false
	}
	found := false
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".jsonl") {
			return nil
		}
		if strings.Contains(d.Name(), id) {
			found = true
			return filepath.SkipAll
		}
		return nil
	})
	return found
}

func hasClaudeSession(home, sessionID string) bool {
	id := stripAgentPrefix(sessionID)
	if id == "" || home == "" {
		return false
	}
	if uuidLikePattern.MatchString(id) {
		return true
	}
	root := filepath.Join(home, ".claude", "projects")
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return false
	}
	found := false
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".jsonl") {
			return nil
		}
		base := strings.TrimSuffix(d.Name(), ".jsonl")
		if base == id {
			found = true
			return filepath.SkipAll
		}
		return nil
	})
	return found
}

// ACP references belong to a particular agent, profile and workspace. Check
// both the command preview and the later PTY launch: selection may change.
func (s *AppService) validateTerminalSession(ctx context.Context, ref *AgentSessionRef, agent, dir, legacyID string) error {
	spec, ok := specFor(agent)
	if !ok || spec.ResumeFlag == "" || !sessionModelAgent(agent) || legacyID != "" || strings.TrimSpace(ref.ID) != ref.ID {
		return errors.New("无法在终端中恢复此智能体会话")
	}
	if err := ref.validate(agent, dir); err != nil {
		return err
	}
	if s.Projects == nil {
		return errWorkspaceChanged
	}
	s.Projects.Mu.Lock()
	defer s.Projects.Mu.Unlock()
	if s.Projects.activePath(ctx) != dir {
		return errWorkspaceChanged
	}
	return nil
}

func buildTerminalResumeParts(home string, req ContinueInTerminalRequest) (string, []string) {
	agent := strings.ToLower(strings.TrimSpace(req.Agent))
	if agent == "" {
		agent = "pi"
	}
	model := strings.TrimSpace(req.Model)
	sessionID := stripAgentPrefix(req.SessionID)
	if req.AgentSession != nil {
		sessionID = req.AgentSession.ID // opaque, even when it resembles a prefixed legacy ID
	}

	switch agent {
	case "pi":
		if file := findPiSessionFile(home, sessionID); file != "" {
			return "pi", []string{"--session", file}
		}
		if model != "" {
			return "pi", []string{"--model", model}
		}
		return "pi", nil
	case "claude":
		claudeID := normalizeClaudeSessionID(sessionID)
		if hasClaudeSession(home, claudeID) {
			return "claude", []string{"--resume", claudeID}
		}
		if model != "" {
			return "claude", []string{"--model", model}
		}
		return "claude", nil
	case "codex":
		codexID := normalizeCodexSessionID(sessionID)
		if hasCodexSession(home, codexID) || uuidLikePattern.MatchString(codexID) {
			return "codex", []string{"resume", codexID}
		}
		if model != "" {
			return "codex", []string{"-m", model}
		}
		return "codex", nil
	case "opencode":
		args := []string{}
		if sessionID != "" {
			args = append(args, "--session", sessionID)
		} else if model != "" {
			args = append(args, "--model", model)
		}
		return "opencode", args
	case "cursor":
		return "cursor-agent", nil
	case "antigravity":
		return "agy", nil
	default:
		if spec, ok := specFor(agent); ok {
			args := slices.Clone(spec.TerminalArgs)
			if sessionID != "" && spec.ResumeFlag != "" {
				args = append(args, spec.ResumeFlag, sessionID)
			} else if model != "" && spec.ModelFlag != "" {
				args = append(args, spec.ModelFlag, model)
			}
			return terminalBinary(context.Background(), agent, home), args
		}
		return "pi", nil
	}
}

func formatCommandDisplay(binary string, args []string) string {
	if len(args) == 0 {
		return binary
	}
	parts := make([]string, 0, len(args)+1)
	parts = append(parts, binary)
	for _, a := range args {
		if strings.HasPrefix(a, "-") || a == "resume" {
			parts = append(parts, a)
		} else {
			parts = append(parts, ShellSingleQuote(a))
		}
	}
	return strings.Join(parts, " ")
}

func BuildTerminalResumeCommand(home string, req ContinueInTerminalRequest) string {
	bin, args := buildTerminalResumeParts(home, req)
	agentCmd := formatCommandDisplay(bin, args)
	dir := strings.TrimSpace(req.WorkspacePath)
	if dir != "" {
		return terminalInDirectory(dir, agentCmd)
	}
	return agentCmd
}

// ---------------------------------------------------------------------------
// In-app PTY session manager (mirrors Orca's embedded terminal tabs)
// ---------------------------------------------------------------------------

const maxPtyScrollback = 256 << 10

type PTYSession struct {
	inputMu          sync.Mutex
	userInput        uint64 // Increment even when the TUI does not echo a keystroke.
	workerCapability string
	processExited    chan struct{}
	ID               string
	StartedAt        int64
	custom           bool
	Agent            string
	Workspace        string
	WindowID         int
	launchWindowID   int // Immutable, even if a background terminal is later adopted.
	Cmd              *exec.Cmd
	ptmx             *terminalDevice
	Mu               sync.Mutex
	scrollback       terminalScrollback
	pendingBytes     int
	outputTimer      *time.Timer
	outputOffset     uint64
	outputReady      chan struct{}
	listeners        map[int]*terminalSubscriber
	retryTimer       *time.Timer
	nextSubID        int
	Closed           bool
	Done             chan struct{}
}

type terminalManager struct {
	Mu       sync.Mutex
	Sessions map[string]*PTYSession
	counter  atomic.Uint64
}

func NewTerminalManager() *terminalManager {
	return &terminalManager{Sessions: map[string]*PTYSession{}}
}

func (m *terminalManager) ensureInit() {
	m.Mu.Lock()
	defer m.Mu.Unlock()
	if m.Sessions == nil {
		m.Sessions = map[string]*PTYSession{}
	}
}

func (p *PTYSession) finish() {
	p.Mu.Lock()
	if p.Closed {
		p.Mu.Unlock()
		return
	}
	p.Closed = true
	p.flushOutputLocked()
	if p.outputTimer != nil {
		p.outputTimer.Stop()
		p.outputTimer = nil
	}
	if p.retryTimer != nil {
		p.retryTimer.Stop()
		p.retryTimer = nil
	}
	for id, sub := range p.listeners {
		close(sub.ch)
		delete(p.listeners, id)
	}
	close(p.Done)
	p.Mu.Unlock()
}

func (p *PTYSession) Subscribe() (int, string, chan string, bool) {
	id, initial, data, closed, _ := p.subscribeWithOrigin(false)
	return id, initial, data, closed
}

func (p *PTYSession) subscribeWithOrigin(strict bool) (int, string, chan string, bool, uint64) {
	p.Mu.Lock()
	defer p.Mu.Unlock()
	p.flushOutputLocked()
	initial := p.scrollback.encode(0)
	origin := p.outputOffset - uint64(len(p.scrollback.data))
	if p.Closed {
		return 0, initial, nil, true, origin
	}
	p.nextSubID++
	subID := p.nextSubID
	if p.listeners == nil {
		p.listeners = make(map[int]*terminalSubscriber)
	}
	// Reserve space to flush a possible gap notice and the retained tail on exit.
	ch := make(chan string, terminalQueueSize+2)
	p.listeners[subID] = &terminalSubscriber{ch: ch, next: p.outputOffset, strict: strict}
	return subID, initial, ch, false, origin
}

func (p *PTYSession) Unsubscribe(subID int) {
	p.Mu.Lock()
	if sub, ok := p.listeners[subID]; ok {
		delete(p.listeners, subID)
		close(sub.ch)
	}
	p.Mu.Unlock()
}

func (p *PTYSession) closePTY() {
	p.Mu.Lock()
	ptmx := p.ptmx
	cmd := p.Cmd
	closed := p.Closed
	p.Mu.Unlock()
	if closed {
		return
	}
	if cmd != nil && cmd.Process != nil {
		// Give the shell time to forward the hangup to its own jobs and
		// run its exit hooks. An immediate kill leaves background jobs alive.
		if hangupTerminal(p) {
			select {
			case <-p.Done:
				return
			case <-time.After(300 * time.Millisecond):
			}
		}
		_ = cmd.Process.Kill()
	}
	if ptmx != nil {
		_ = ptmx.Close()
	}
	p.finish()
}

func terminalInDirectory(dir, command string) string {
	if runtime.GOOS == "windows" {
		return "Set-Location -LiteralPath " + ShellSingleQuote(dir) + "; if ($?) { " + command + " }"
	}
	return "cd " + ShellSingleQuote(dir) + " && " + command
}

func terminalTitleFor(agent, dir string) string {
	repo := filepath.Base(strings.TrimSpace(dir))
	if repo == "" || repo == "." || repo == "/" {
		repo = "终端"
	}
	switch strings.ToLower(strings.TrimSpace(agent)) {
	case "pi":
		return "π - " + repo
	case "claude":
		return "Claude - " + repo
	case "codex":
		return "Codex - " + repo
	case "opencode":
		return "OpenCode - " + repo
	case "cursor":
		return "Cursor - " + repo
	case "antigravity":
		return "Antigravity - " + repo
	default:
		return repo
	}
}

func (s *AppService) ensureTerminals() *terminalManager {
	if s.Terminals == nil {
		s.Terminals = NewTerminalManager()
	}
	s.Terminals.ensureInit()
	return s.Terminals
}

func (m *terminalManager) InheritedCWD(ctx context.Context, id, workspace string) string {
	m.Mu.Lock()
	source := m.Sessions[id]
	m.Mu.Unlock()
	if source == nil || source.WindowID != workspaceWindowID(ctx) || source.Workspace != workspace {
		return workspace
	}
	select {
	case <-source.Done:
		return workspace
	default:
	}
	pid := fmt.Sprint(source.Cmd.Process.Pid)
	cwd := terminalDirectoryHint(source)
	switch runtime.GOOS {
	case "darwin":
		lookup, cancel := context.WithTimeout(ctx, 300*time.Millisecond)
		defer cancel()
		out, err := exec.CommandContext(lookup, "/usr/sbin/lsof", "-a", "-p", pid, "-d", "cwd", "-Fn").Output()
		if err == nil {
			for _, field := range strings.Split(string(out), "\n") {
				if strings.HasPrefix(field, "n/") {
					cwd = field[1:]
					break
				}
			}
		}
	case "linux":
		cwd, _ = os.Readlink("/proc/" + pid + "/cwd")
	}
	select {
	case <-source.Done:
		return workspace
	default:
	}
	return verifiedTerminalDirectory(workspace, cwd)
}

// Directory reports from terminal output are untrusted. Reject a different
// drive or share before any filesystem access and recheck after symlinks.
func verifiedTerminalDirectory(workspace, cwd string) string {
	if !filepath.IsAbs(cwd) {
		return workspace
	}
	if runtime.GOOS == "windows" {
		if rel, err := filepath.Rel(workspace, cwd); err != nil || !filepath.IsLocal(rel) {
			return workspace
		}
	}
	root, rootErr := filepath.EvalSymlinks(workspace)
	resolved, cwdErr := filepath.EvalSymlinks(cwd)
	if rootErr != nil || cwdErr != nil {
		return workspace
	}
	rel, err := filepath.Rel(root, resolved)
	if err != nil || !filepath.IsLocal(rel) || !ValidDirectory(resolved) {
		return workspace
	}
	return resolved
}

// TerminalStart spawns an interactive PTY session inside the app (for "在终端中继续",
// "在新终端中恢复", or plain shell tabs).
func (s *AppService) TerminalStart(ctx context.Context, req TerminalStartRequest) (TerminalStartResult, error) {
	if req.Agent != "" && req.Agent != "cursor" {
		if _, ok := specFor(req.Agent); !ok {
			return TerminalStartResult{}, errors.New("不支持的智能体")
		}
	}
	mgr := s.ensureTerminals()
	dir := strings.TrimSpace(req.WorkspacePath)
	if dir == "" && s.Projects != nil {
		s.Projects.Mu.Lock()
		dir = s.Projects.activePath(ctx)
		s.Projects.Mu.Unlock()
	}
	home, _ := os.UserHomeDir()
	if dir == "" {
		dir = home
	}
	if dir != "" && !ValidDirectory(dir) {
		return TerminalStartResult{}, errors.New("项目目录不可用，请先选择有效的本地工作区")
	}
	workspace := dir
	if req.AgentSession != nil {
		if req.Command != "" || req.AgentArgs != "" || req.Handoff != nil || req.InheritCwdFrom != "" {
			return TerminalStartResult{}, errors.New("恢复智能体会话时不能同时指定其他启动选项")
		}
		if err := s.validateTerminalSession(ctx, req.AgentSession, req.Agent, workspace, req.SessionID); err != nil {
			return TerminalStartResult{}, err
		}
	}
	if req.InitialDirectory != "" {
		if s.Projects == nil || req.Agent != "" || req.Command != "" || req.InheritCwdFrom != "" {
			return TerminalStartResult{}, errors.New("无效的终端启动目录")
		}
		s.Projects.Mu.Lock()
		root, err := s.Projects.fileRoot(ctx, workspace)
		s.Projects.Mu.Unlock()
		if err != nil {
			return TerminalStartResult{}, err
		}
		folder, err := workspaceDirectory(root, req.InitialDirectory)
		root.Close()
		if err != nil {
			return TerminalStartResult{}, err
		}
		dir = filepath.Join(root.Name(), filepath.FromSlash(req.InitialDirectory))
		folder.Close()
	}
	if req.InheritCwdFrom != "" && strings.TrimSpace(req.Agent) == "" && strings.TrimSpace(req.Command) == "" {
		dir = mgr.InheritedCWD(ctx, req.InheritCwdFrom, workspace)
	}
	if err := ctx.Err(); err != nil {
		return TerminalStartResult{}, err
	}

	cols := req.Cols
	rows := req.Rows
	if cols == 0 {
		cols = 120
	}
	if rows == 0 {
		rows = 34
	}

	var cmd *exec.Cmd
	var displayCmd string
	if req.Handoff != nil {
		args, err := s.terminalHandoffArgs(ctx, req)
		if err != nil {
			return TerminalStartResult{}, err
		}
		bin := agentBinary(req.Agent)
		cmd = agentCommand(context.Background(), bin, dir, args...)
		if cmd.Path == "" {
			return TerminalStartResult{}, fmt.Errorf("未找到 %s 命令，请检查是否已安装", bin)
		}
		displayCmd = terminalInDirectory(dir, formatCommandDisplay(bin, args))
	} else if custom := strings.TrimSpace(req.Command); custom != "" {
		sh := defaultInteractiveShell()
		cmd = agentCommand(context.Background(), sh, dir, interactiveShellArgs(sh, custom)...)
		displayCmd = custom
	} else if strings.TrimSpace(req.Agent) != "" {
		bin, args := buildTerminalResumeParts(home, ContinueInTerminalRequest{
			AgentSession:  req.AgentSession,
			WorkspacePath: dir,
			Agent:         req.Agent,
			SessionID:     req.SessionID,
			Model:         req.Model,
		})
		if req.AgentArgs != "" {
			if req.SessionID != "" || strings.ContainsAny(req.AgentArgs, "\r\n\x1b") {
				return TerminalStartResult{}, errors.New("无效的智能体启动参数")
			}
			extra, err := SplitCommitArguments(req.AgentArgs, runtime.GOOS != "windows")
			if err != nil {
				return TerminalStartResult{}, err
			}
			args = append(args, extra...)
		}
		displayCmd = terminalInDirectory(dir, formatCommandDisplay(bin, args))
		cmd = agentCommand(context.Background(), bin, dir, args...)
		if cmd.Path == "" {
			return TerminalStartResult{}, fmt.Errorf("未找到 %s 命令，请确认已安装并在 PATH 中", bin)
		}
	} else {
		sh := defaultInteractiveShell()
		cmd = agentCommand(context.Background(), sh, dir, interactiveShellArgs(sh, "")...)
		displayCmd = sh
	}

	id := fmt.Sprintf("pty-%d", mgr.counter.Add(1))
	if _, remote := ctx.Value(remoteOwnerKey{}).(*remoteWorkspace); remote {
		id = "pty-" + rand.Text()
	}
	if req.Agent != "" && req.Command == "" && s.Projects != nil && s.Projects.File != "" && ctx.Value(remoteOwnerKey{}) == nil {
		addOrchestrationEnv(cmd, filepath.Join(filepath.Dir(s.Projects.File), "orchestration"), "WORK_ORCHESTRATION_TERMINAL", rand.Text())
	}
	session, err := startPTY(cmd, req, workspace, cols, rows, workspaceWindowID(ctx), id, mgr)
	if err != nil {
		return TerminalStartResult{}, err
	}
	if window, ok := ctx.Value(remoteOwnerKey{}).(*remoteWorkspace); ok {
		window.addTerminal(session)
	}
	return TerminalStartResult{ID: id, Command: displayCmd, Title: terminalTitleFor(req.Agent, dir)}, nil
}

func startPTY(cmd *exec.Cmd, req TerminalStartRequest, workspace string, cols, rows uint16, windowID int, id string, mgr *terminalManager) (*PTYSession, error) {
	// Set clean interactive terminal env.
	env := make([]string, 0, len(cmd.Env)+4)
	for _, pair := range cmd.Env {
		k, _, _ := strings.Cut(pair, "=")
		if runtime.GOOS == "windows" {
			k = strings.ToUpper(k)
		}
		if k == "TERM" || k == "COLORTERM" || k == "TERM_PROGRAM" {
			continue
		}
		env = append(env, pair)
	}
	env = append(env,
		"TERM=xterm-256color",
		"COLORTERM=truecolor",
		"TERM_PROGRAM="+appName,
	)
	cmd.Env = env

	ptmx, err := openTerminal(cmd, workspace, cols, rows)
	if err != nil {
		return nil, fmt.Errorf("无法启动内置终端: %w", err)
	}

	sess := &PTYSession{
		ID:             id,
		StartedAt:      time.Now().UnixMilli(),
		custom:         strings.TrimSpace(req.Command) != "",
		Agent:          strings.ToLower(strings.TrimSpace(req.Agent)),
		Workspace:      workspace,
		WindowID:       windowID,
		launchWindowID: windowID,
		Cmd:            cmd,
		ptmx:           ptmx,
		Done:           make(chan struct{}),
		processExited:  make(chan struct{}),
	}
	for _, v := range cmd.Env {
		if key, value, ok := strings.Cut(v, "="); ok && (key == "WORK_ORCHESTRATION_CAPABILITY" || key == "WORK_ORCHESTRATION_TERMINAL") {
			sess.workerCapability = value
		}
	}
	if mgr != nil {
		mgr.Mu.Lock()
		mgr.Sessions[id] = sess
		mgr.Mu.Unlock()
	}

	go func() {
		buf := make([]byte, 8192)
		for {
			n, readErr := ptmx.Read(buf)
			if n > 0 {
				sess.appendAndBroadcast(buf[:n])
			}
			if readErr != nil {
				if !errors.Is(readErr, io.EOF) {
					// Normal on PTY close on macOS (EIO).
				}
				break
			}
		}
		ptmx.wait(cmd)
		close(sess.processExited)
		_ = ptmx.Close()
		sess.finish()
		if mgr != nil {
			mgr.Mu.Lock()
			delete(mgr.Sessions, id)
			mgr.Mu.Unlock()
		}
	}()
	return sess, nil
}

// TerminalAttach streams base64-encoded PTY output chunks to the frontend xterm.js instance.
func (s *AppService) TerminalAttach(ctx context.Context, id string, output *mygo.Channel[string]) error {
	mgr := s.ensureTerminals()
	mgr.Mu.Lock()
	sess := mgr.Sessions[strings.TrimSpace(id)]
	if sess == nil || sess.WindowID != workspaceWindowID(ctx) {
		mgr.Mu.Unlock()
		return errors.New("终端会话已结束")
	}
	mgr.Mu.Unlock()
	return streamPTY(ctx, sess, output)
}
func streamPTY(ctx context.Context, sess *PTYSession, output *mygo.Channel[string]) error {
	subID, initial, ch, closed := sess.Subscribe()
	return streamSubscription(ctx, sess, output.Send, subID, initial, ch, closed)
}

func streamSubscription(ctx context.Context, sess *PTYSession, send func(string) error, subID int, initial string, ch <-chan string, closed bool) error {
	if initial != "" {
		if err := send(initial); err != nil {
			if !closed {
				sess.Unsubscribe(subID)
			}
			return nil
		}
	}
	if closed || ch == nil {
		return nil
	}
	defer sess.Unsubscribe(subID)

	for {
		select {
		case <-ctx.Done():
			return nil
		case chunk, ok := <-ch:
			if !ok {
				return nil
			}
			if err := send(chunk); err != nil {
				return nil
			}
		}
	}
}

// TerminalWrite writes raw user input from xterm.js into the PTY.
func (s *AppService) TerminalWrite(ctx context.Context, id string, data string) error {
	mgr := s.ensureTerminals()
	mgr.Mu.Lock()
	sess := mgr.Sessions[strings.TrimSpace(id)]
	mgr.Mu.Unlock()
	if sess == nil || sess.WindowID != workspaceWindowID(ctx) {
		return errors.New("终端会话不存在或已关闭")
	}
	sess.inputMu.Lock()
	defer sess.inputMu.Unlock()
	sess.userInput++
	_, err := io.WriteString(sess.ptmx, data)
	return err
}

// TerminalResize updates the PTY window dimensions.
func (s *AppService) TerminalResize(ctx context.Context, id string, cols uint16, rows uint16) error {
	if cols == 0 || rows == 0 {
		return nil
	}
	mgr := s.ensureTerminals()
	mgr.Mu.Lock()
	sess := mgr.Sessions[strings.TrimSpace(id)]
	mgr.Mu.Unlock()
	if sess == nil || sess.WindowID != workspaceWindowID(ctx) {
		return nil
	}
	return sess.ptmx.resize(cols, rows)
}

// TerminalHasWork checks just the caller's terminals. An interactive shell
// alone is idle. A job can be running in the background even while that
// shell owns the foreground process group again.
func (s *AppService) TerminalHasWork(ctx context.Context, ids []string) bool {
	return s.terminalHasWork(ctx, workspaceWindowID(ctx), ids)
}

func (s *AppService) terminalHasWork(ctx context.Context, window int, ids []string) bool {
	manager := s.ensureTerminals()
	roots := make(map[int]bool)
	manager.Mu.Lock()
	for _, id := range ids {
		session := manager.Sessions[id]
		if session == nil || session.WindowID != window || session.Cmd == nil || session.Cmd.Process == nil {
			continue
		}
		session.Mu.Lock()
		closed := session.Closed
		session.Mu.Unlock()
		if closed {
			continue
		}
		pid := session.Cmd.Process.Pid
		fg := foregroundPID(session)
		// Windows uses the whole job here. A missing or ambiguous membership
		// list cannot prove the shell is idle, even if a parent already exited.
		if session.Agent != "" || session.custom || (fg > 1 && fg != pid) || (runtime.GOOS == "windows" && fg == 0) {
			manager.Mu.Unlock()
			return true
		}
		if runtime.GOOS != "windows" {
			roots[pid] = true
		}
	}
	manager.Mu.Unlock()
	if len(roots) == 0 {
		return false
	}
	check, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	table, err := s.desktopProcesses(check)
	if err != nil {
		return true
	}
	for _, process := range table {
		if roots[process.Parent] {
			return true
		}
	}
	return false
}

// TerminalClose terminates the PTY process and releases resources.
func (s *AppService) TerminalClose(ctx context.Context, id string) error {
	mgr := s.ensureTerminals()
	key := strings.TrimSpace(id)
	mgr.Mu.Lock()
	sess := mgr.Sessions[key]
	if sess != nil && sess.WindowID != workspaceWindowID(ctx) {
		mgr.Mu.Unlock()
		return errors.New("终端属于其他窗口")
	}
	delete(mgr.Sessions, key)
	mgr.Mu.Unlock()
	if sess == nil {
		return nil
	}
	sess.closePTY()
	return nil
}

// ContinueInTerminal returns the resolved CLI resume command (used for command copy /
// compatibility; the desktop UI opens an embedded in-app PTY tab via TerminalStart).
func (s *AppService) ContinueInTerminal(ctx context.Context, req ContinueInTerminalRequest) (ContinueInTerminalResult, error) {
	dir := strings.TrimSpace(req.WorkspacePath)
	if dir == "" && s.Projects != nil {
		s.Projects.Mu.Lock()
		dir = s.Projects.activePath(ctx)
		s.Projects.Mu.Unlock()
	}
	if dir != "" && !ValidDirectory(dir) {
		return ContinueInTerminalResult{}, errors.New("项目目录不可用，请先选择有效的本地工作区")
	}
	req.WorkspacePath = dir
	if req.AgentSession != nil {
		if err := s.validateTerminalSession(ctx, req.AgentSession, req.Agent, dir, req.SessionID); err != nil {
			return ContinueInTerminalResult{}, err
		}
	}
	home, _ := os.UserHomeDir()
	command := BuildTerminalResumeCommand(home, req)
	return ContinueInTerminalResult{
		Command:  command,
		Terminal: runtime.GOOS + "-in-app",
		Launched: true,
	}, nil
}
