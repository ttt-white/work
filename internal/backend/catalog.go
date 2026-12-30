package backend

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"
)

type Model struct {
	Agent           string   `json:"agent"`
	Value           string   `json:"value"`
	Label           string   `json:"label"`
	Default         bool     `json:"default"`
	Efforts         []string `json:"efforts"`
	DefaultEffort   string   `json:"defaultEffort"`
	Fast            bool     `json:"fast"`
	FastTier        string   `json:"fastTier,omitempty"`
	DefaultFastMode bool     `json:"defaultFastMode,omitempty"`
	TextOnly        bool     `json:"textOnly,omitempty"`
	ContextWindow   int      `json:"contextWindow"`
}

type Catalog struct {
	Agents      []AgentAvailability `json:"agents,omitempty"`
	Models      []Model             `json:"models"`
	Unavailable []string            `json:"unavailable"`
}

type ModelCatalog struct {
	mu     sync.RWMutex
	Models []Model
}

// Desktop launches may lack the shell's PATH, or predate a CLI installation.
func agentCommand(ctx context.Context, name, dir string, args ...string) *exec.Cmd {
	home, _ := os.UserHomeDir()
	path := os.Getenv("PATH")
	bins := []string{filepath.Join(home, ".local", "bin"), filepath.Join(home, ".npm-global", "bin"), filepath.Join(home, ".volta", "bin"), filepath.Join(home, ".bun", "bin")}
	if runtime.GOOS == "windows" {
		for _, dir := range []struct{ env, path string }{
			{"APPDATA", "npm"}, {"LOCALAPPDATA", "Volta/bin"},
			{"LOCALAPPDATA", "Microsoft/WinGet/Links"}, {"ProgramFiles", "WinGet/Links"},
			{"ProgramFiles", "nodejs"}, {"ProgramFiles", "PowerShell/7"},
		} {
			if base := os.Getenv(dir.env); filepath.IsAbs(base) {
				bins = append(bins, filepath.Join(base, dir.path))
			}
		}
	} else {
		bins = append(bins, "/opt/homebrew/bin", "/usr/local/bin")
	}
	if name == "opencode" {
		bins = append(bins, filepath.Join(home, ".opencode", "bin"))
	}
	for _, folder := range []string{".stepcode", ".grok", ".qoder", ".qoder-cn", ".minimax", ".dsh"} {
		bins = append(bins, filepath.Join(home, folder, "bin"))
	}
	bins = append(bins, filepath.Join(home, ".kimi-code", "bin"), filepath.Join(home, ".local", "share", "hermes", "bin"), filepath.Join(home, ".hermes", "bin"))
	if base := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(base) {
		bins = append(bins, filepath.Join(base, "hermes", "bin"), filepath.Join(base, "omp"))
	}
	candidates := []string{name}
	if filepath.Base(name) == name {
		for _, bin := range bins {
			candidates = append(candidates, filepath.Join(bin, name))
		}
	}
	var binary string
	for _, candidate := range candidates {
		found, err := exec.LookPath(candidate)
		if err != nil {
			continue
		}
		resolvedArgs := args
		if runtime.GOOS == "windows" && strings.EqualFold(filepath.Ext(found), ".cmd") {
			found, resolvedArgs = windowsNodeCommand(found, args, bins)
			if found == "" {
				continue
			}
		}
		binary, args = found, resolvedArgs
		break
	}
	cmd := exec.CommandContext(ctx, binary, args...)
	backgroundCommand(cmd)
	cmd.Dir = dir
	// A GUI launched from a terminal can inherit the parent's cwd, agent and Git
	// session. Let the CLI resolve the project and its own account normally.
	for _, pair := range cmd.Environ() {
		key, _, _ := strings.Cut(pair, "=")
		if runtime.GOOS == "windows" {
			key = strings.ToUpper(key)
		}
		// A Work instance can also be launched from a terminal of an older build.
		upper := strings.ToUpper(key)
		if upper == "WORK_CLI_COMMAND" || strings.HasPrefix(upper, "WORK_ORCHESTRATION_") ||
			upper == "CHAT_CLI_COMMAND" || strings.HasPrefix(upper, "CHAT_ORCHESTRATION_") ||
			upper == "ORCA_CHAT_SCRATCH_DIR" || upper == "ORCA_CHAT_VISUALS_DIR" {
			continue
		}
		if name == "codex" && (key == "CODEX_THREAD_ID" || key == "CODEX_SESSION_ID" || key == "CODEX_INTERNAL_ORIGINATOR_OVERRIDE") {
			continue
		}
		if key == "PATH" || key == "CLAUDECODE" || key == "CLAUDE_CODE_SESSION_ID" || strings.HasPrefix(key, "GIT_") || strings.HasPrefix(key, "MYGO_") {
			continue
		}
		cmd.Env = append(cmd.Env, pair)
	}
	cmd.Env = append(cmd.Env, "PATH="+strings.Join(append([]string{path}, bins...), string(os.PathListSeparator)))
	if scratch, ok := ctx.Value(chatScratchKey{}).(string); ok && scratch != "" {
		cmd.Env = append(cmd.Env, "ORCA_CHAT_SCRATCH_DIR="+scratch)
	}
	cmd.WaitDelay = time.Second
	return cmd
}

// Both inventory and turns use bounded JSON-lines frames. Do not forward raw
// frames, process output or environment variables through the desktop bridge.
func frames(ctx context.Context, cmd *exec.Cmd, start func(*json.Encoder) error, receive func([]byte, *json.Encoder) (bool, error)) error {
	return readFrames(ctx, cmd, start, receive, false)
}

func readFrames(ctx context.Context, cmd *exec.Cmd, start func(*json.Encoder) error, receive func([]byte, *json.Encoder) (bool, error), graceful bool) error {
	var enc *json.Encoder
	var stdin io.WriteCloser
	if start != nil {
		in, err := cmd.StdinPipe()
		if err != nil {
			return err
		}
		defer in.Close()
		stdin = in
		enc = json.NewEncoder(in)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	turn, _ := ctx.Value(TurnProcessKey{}).(*ActiveTurn)
	if err = startAgentProcess(cmd, turn); err != nil {
		return err
	}
	if session := workerSessionOf(ctx); session != nil {
		session.started = true
	}
	if turn != nil {
		turn.pid.Store(int64(cmd.Process.Pid))
		defer turn.pid.Store(0)
	}
	defer func() {
		if graceful && stdin != nil {
			// A saved Codex thread needs the server's normal stdio shutdown to
			// flush its journal and release the writer before the next turn.
			_ = stdin.Close()
			timer := time.AfterFunc(1500*time.Millisecond, func() {
				_ = cmd.Process.Kill()
				_ = out.Close()
			})
			defer timer.Stop()
			_, _ = io.Copy(io.Discard, out)
		} else {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	}()
	if start != nil {
		if err := start(enc); err != nil {
			return err
		}
	}
	var source io.Reader = out
	if graceful {
		source = CodexImageStream(source, 0)
	}
	scanner := bufio.NewScanner(source)
	scanner.Buffer(nil, 16<<20)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 || line[0] != '{' {
			continue
		}
		done, err := receive(line, enc)
		if done || err != nil {
			return err
		}
	}
	if err := scanner.Err(); err != nil {
		return err
	}
	return io.ErrUnexpectedEOF
}

type Frame map[string]any

type catalogProbe struct {
	agent string
	list  func(context.Context, string) []Model
}

func CodexFastServiceTier(tiers []struct{ ID, Name string }, additional []string) string {
	valid := func(value string) bool {
		if value == "" {
			return false
		}
		for _, r := range value {
			if (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') && (r < '0' || r > '9') && r != '_' && r != '-' {
				return false
			}
		}
		return true
	}
	for _, tier := range tiers {
		id := strings.TrimSpace(tier.ID)
		if valid(id) && (strings.EqualFold(strings.TrimSpace(tier.Name), "fast") || strings.EqualFold(id, "fast")) {
			return id
		}
	}
	for _, tier := range additional {
		id := strings.TrimSpace(tier)
		if valid(id) && strings.EqualFold(id, "fast") {
			return id
		}
	}
	return ""
}

func (s *AppService) Catalog(ctx context.Context) (Catalog, error) {
	// Listing never sends a prompt or uses the selected repo's scripts/plugins.
	home, err := os.UserHomeDir()
	if err != nil {
		return Catalog{}, errors.New("找不到用户主目录")
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	cwd := home
	if s.Projects != nil {
		s.Projects.Mu.Lock()
		if path := s.Projects.activePath(ctx); path != "" {
			cwd = path
		}
		s.Projects.Mu.Unlock()
	}
	probes := []catalogProbe{
		{"pi", listPi}, {"claude", listClaude},
		{"codex", func(ctx context.Context, home string) []Model { return ListCodexForDirectory(ctx, home, cwd) }},
		{"antigravity", func(ctx context.Context, home string) []Model { return ListACPModels(ctx, "antigravity", home) }},
		{"dsh", func(ctx context.Context, home string) []Model { return ListACPModels(ctx, "dsh", home) }},
	}
	statuses := make([]AgentAvailability, len(agentSpecs))
	results := make([][]Model, len(probes))
	var wg sync.WaitGroup
	for i, probe := range probes {
		if agentCommand(ctx, agentBinary(probe.agent), home).Path == "" {
			continue
		}
		wg.Go(func() { results[i] = probe.list(ctx, home) })
	}
	for i, spec := range agentSpecs {
		if spec.ModelDiscovery != "catalog" {
			wg.Go(func() { statuses[i] = agentAvailability(ctx, spec, home) })
		}
	}
	wg.Wait()
	result := Catalog{Models: []Model{}, Unavailable: []string{}, Agents: statuses}
	for i, spec := range agentSpecs {
		if statuses[i].Agent == "" {
			result.Agents[i] = AgentAvailability{Agent: spec.ID, State: "catalog"}
		}
	}
	for i, models := range results {
		if len(models) == 0 && agentCommand(ctx, agentBinary(probes[i].agent), home).Path != "" {
			result.Unavailable = append(result.Unavailable, probes[i].agent)
		}
		seen := map[string]bool{}
		for _, model := range models {
			if model.Value == "" || seen[model.Value] || strings.HasPrefix(model.Value, "-") {
				continue
			}
			seen[model.Value] = true
			if model.Label == "" {
				model.Label = model.Value
			}
			if model.Efforts == nil {
				model.Efforts = []string{}
			}
			if model.DefaultEffort != "" && !slices.Contains(model.Efforts, model.DefaultEffort) {
				model.DefaultEffort = ""
			}
			result.Models = append(result.Models, model)
		}
	}
	if ctx.Err() == context.Canceled {
		return Catalog{}, ctx.Err()
	}
	s.Models.mu.Lock()
	s.Models.Models = result.Models
	s.Models.mu.Unlock()
	return result, nil
}

func (c *ModelCatalog) Lookup(agent, value, effort string) (Model, error) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	for _, model := range c.Models {
		if model.Agent == agent && model.Value == value && (effort == "" || effort == "default" || slices.Contains(model.Efforts, effort)) {
			return model, nil
		}
	}
	// Session-scoped choices are verified against the live ACP session before any prompt.
	if sessionModelAgent(agent) && (value == "" || validACPID(value)) && (effort == "" || validACPID(effort)) {
		return Model{Agent: agent, Value: value}, nil
	}
	return Model{}, errors.New("模型或推理强度已不可用，请刷新模型列表后重新选择")
}

// Model discovery is account-only. Command discovery and dispatch must see
// the same project skills and custom commands, without running hooks.
func claudeArgs(workspace bool) []string {
	sources := "user"
	if workspace {
		sources = "user,project,local"
	}
	return []string{"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--no-session-persistence", "--setting-sources", sources}
}

func listClaude(ctx context.Context, home string) []Model {
	cmd := agentCommand(ctx, "claude", home, append(claudeArgs(false), "--settings", `{"disableAllHooks":true}`)...)
	var models []Model
	_ = frames(ctx, cmd, func(enc *json.Encoder) error {
		return enc.Encode(Frame{"type": "control_request", "request_id": "work-models", "request": Frame{"subtype": "list_models"}})
	}, func(line []byte, _ *json.Encoder) (bool, error) {
		var msg struct {
			Type     string
			Response struct {
				Subtype  string
				Response struct {
					Models []struct {
						Value, DisplayName, ResolvedModel          string
						Disabled, SupportsEffort, SupportsFastMode bool
						SupportedEffortLevels                      []string
					}
				}
			}
		}
		if json.Unmarshal(line, &msg) != nil || msg.Type != "control_response" || msg.Response.Subtype != "success" {
			return false, nil
		}
		// An account can map every Claude alias to the same gateway model.
		var configured string
		for _, row := range msg.Response.Response.Models {
			if row.Disabled || row.Value == "" {
				continue
			}
			id, label := row.Value, row.DisplayName
			if row.ResolvedModel != "" && row.ResolvedModel != id {
				id, label = row.ResolvedModel, row.ResolvedModel
			}
			if row.Value == "default" {
				configured = id
			}
			if id == "default" {
				label = "默认模型"
			}
			m := Model{Agent: "claude", Value: id, Label: label, Fast: row.SupportsFastMode}
			if row.SupportsEffort {
				m.Efforts = row.SupportedEffortLevels
			}
			models = append(models, m)
		}
		for i := range models {
			models[i].Default = models[i].Value == configured
		}
		return true, nil
	})
	return models
}

// Leave project loading to Pi's saved trust decision. A slash scan never
// grants approval. The model probe does not need extensions or a project.
func piArgs(workspace bool) []string {
	args := []string{"--mode", "rpc", "--no-session", "--no-mcp", "--offline"}
	if !workspace {
		args = append(args, "--no-approve", "--no-extensions")
	}
	return args
}

func listPi(ctx context.Context, home string) []Model {
	cmd := agentCommand(ctx, "pi", home, append(piArgs(false), "--no-tools")...)
	var models []Model
	var current, effort string
	var stateRead, modelsRead bool
	_ = frames(ctx, cmd, func(enc *json.Encoder) error {
		if err := enc.Encode(Frame{"id": "1", "type": "get_state"}); err != nil {
			return err
		}
		return enc.Encode(Frame{"id": "2", "type": "get_available_models"})
	}, func(line []byte, enc *json.Encoder) (bool, error) {
		var msg struct {
			Type, Command string
			ID            any
			Data          struct {
				Model         struct{ Provider, ID string }
				ThinkingLevel string
				Models        []struct {
					Provider, ID, Name string
					Reasoning          bool
					ThinkingLevelMap   map[string]*string
					ContextWindow      int
				}
			}
		}
		if json.Unmarshal(line, &msg) != nil {
			return false, nil
		}
		if msg.Type == "extension_ui_request" {
			return false, cancelPiDialog(enc, msg.ID)
		}
		if msg.Type != "response" {
			return false, nil
		}
		switch msg.Command {
		case "get_state":
			stateRead = true
			current = msg.Data.Model.Provider + "/" + msg.Data.Model.ID
			effort = msg.Data.ThinkingLevel
		case "get_available_models":
			modelsRead = true
			for _, raw := range msg.Data.Models {
				if raw.Provider == "" || raw.ID == "" || strings.Contains(raw.Provider, "/") {
					continue
				}
				m := Model{Agent: "pi", Value: raw.Provider + "/" + raw.ID, Label: raw.Name, ContextWindow: raw.ContextWindow}
				if raw.Reasoning {
					for _, v := range []string{"off", "minimal", "low", "medium", "high", "xhigh", "max"} {
						val, ok := raw.ThinkingLevelMap[v]
						if val != nil || (!ok && v != "xhigh" && v != "max") {
							m.Efforts = append(m.Efforts, v)
						}
					}
				}
				models = append(models, m)
			}
		}
		return stateRead && modelsRead, nil
	})
	for i, m := range models {
		if m.Value == current {
			models[i].Default = true
			if slices.Contains(m.Efforts, effort) {
				models[i].DefaultEffort = effort
			}
		}
	}
	return models
}

func cancelPiDialog(enc *json.Encoder, id any) error {
	return enc.Encode(Frame{"type": "extension_ui_response", "id": id, "cancelled": true})
}

// Only the advertised model, effort and tier can become launch defaults. Never
// pass through the rest of the CLI's configuration to the frontend.
type codexDefaults struct {
	Model  string `json:"model"`
	Effort string `json:"model_reasoning_effort"`
	Tier   string `json:"service_tier"`
}

func (cfg codexDefaults) apply(models []Model) {
	id := strings.TrimSpace(cfg.Model)
	effort := strings.TrimSpace(cfg.Effort)
	tier := strings.TrimSpace(cfg.Tier)
	for i := range models {
		m := &models[i]
		if id != "" {
			m.Default = m.Value == id
		}
		m.DefaultFastMode = m.Default && m.Fast && tier != "" && (tier == m.FastTier || tier == "priority" || tier == "fast")
		if m.Default && effort != "" && slices.Contains(m.Efforts, effort) {
			m.DefaultEffort = effort
		}
	}
}

func ListCodexForDirectory(ctx context.Context, home, cwd string) []Model {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := agentCommand(ctx, "codex", home, "app-server")
	// Read defaults after the last page. A legacy or unresponsive config/read
	// must not discard a successfully discovered catalog.
	var defaults codexDefaults
	var configDeadline *time.Timer
	const configID = 100

	var models []Model
	page := 1
	_ = frames(ctx, cmd, func(enc *json.Encoder) error {
		return enc.Encode(Frame{"id": 1, "method": "initialize", "params": Frame{"clientInfo": Frame{"name": appSlug, "version": appVersion()}}})
	}, func(line []byte, enc *json.Encoder) (bool, error) {
		var msg struct {
			ID     int
			Error  json.RawMessage
			Result struct {
				NextCursor string
				Config     json.RawMessage `json:"config"`
				Data       []struct {
					ID, Model, DisplayName, DefaultReasoningEffort string
					Hidden, IsDefault                              bool
					SupportedReasoningEfforts                      []struct{ ReasoningEffort string }
					ServiceTiers                                   []struct{ ID, Name string }
					AdditionalSpeedTiers                           []string
					InputModalities                                []string
				}
			}
		}
		if json.Unmarshal(line, &msg) != nil || msg.ID != page {
			return false, nil
		}
		if msg.Error != nil {
			return true, nil
		}
		if page == configID {
			var cfg codexDefaults
			if json.Unmarshal(msg.Result.Config, &cfg) == nil {
				defaults = cfg
			}
			return true, nil
		}
		params := Frame{"limit": 100, "includeHidden": false}
		if page == 1 {
			if err := enc.Encode(Frame{"method": "initialized"}); err != nil {
				return false, err
			}
		} else {
			for _, row := range msg.Result.Data {
				if row.Hidden {
					continue
				}
				id := row.Model
				if id == "" {
					id = row.ID
				}
				m := Model{Agent: "codex", Value: id, Label: row.DisplayName, Default: row.IsDefault, DefaultEffort: row.DefaultReasoningEffort}
				m.FastTier = CodexFastServiceTier(row.ServiceTiers, row.AdditionalSpeedTiers)
				m.Fast = m.FastTier != ""
				m.TextOnly = len(row.InputModalities) > 0 && !slices.Contains(row.InputModalities, "image")
				for _, e := range row.SupportedReasoningEfforts {
					m.Efforts = append(m.Efforts, e.ReasoningEffort)
				}
				models = append(models, m)
			}
			if msg.Result.NextCursor == "" || page >= 50 {
				page = configID
				configDeadline = time.AfterFunc(3*time.Second, cancel)
				return false, enc.Encode(Frame{"id": configID, "method": "config/read", "params": Frame{"cwd": cwd}})
			}
			params["cursor"] = msg.Result.NextCursor
		}
		page++
		return false, enc.Encode(Frame{"id": page, "method": "model/list", "params": params})
	})
	if configDeadline != nil {
		configDeadline.Stop()
	}
	defaults.apply(models)
	return models
}

// Resolve npm shims to node and the installed JS entry point. Never concatenate
// arguments from a model, a path or user input into a cmd.exe command line.
var npmEntry = regexp.MustCompile(`(?i)"%(?:~dp0|dp0%)[\\/]?([^"%\r\n]+\.[cm]?js)"\s+%\*`)

func windowsNodeCommand(shim string, args, bins []string) (string, []string) {
	f, err := os.Open(shim)
	if err != nil {
		return "", nil
	}
	defer f.Close()
	data, _ := io.ReadAll(io.LimitReader(f, 64<<10))
	m := npmEntry.FindSubmatch(data)
	if len(m) != 2 || !filepath.IsLocal(string(m[1])) {
		return "", nil
	}
	dir := filepath.Dir(shim)
	script := filepath.Join(dir, string(m[1]))
	if stat, e := os.Stat(script); e != nil || !stat.Mode().IsRegular() {
		return "", nil
	}
	node, e := exec.LookPath(filepath.Join(dir, "node.exe"))
	if e != nil {
		node, _ = exec.LookPath("node.exe")
	}
	if node == "" {
		for _, bin := range bins {
			if found, err := exec.LookPath(filepath.Join(bin, "node.exe")); err == nil {
				node = found
				break
			}
		}
	}
	return node, append([]string{script}, args...)
}
func gitExecutable() string {
	if runtime.GOOS == "windows" {
		if path, err := exec.LookPath("git.exe"); err == nil {
			return path
		}
		for _, base := range []string{os.Getenv("ProgramFiles"), filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs")} {
			if filepath.IsAbs(base) {
				if path, e := exec.LookPath(filepath.Join(base, "Git", "cmd", "git.exe")); e == nil {
					return path
				}
			}
		}
	}
	return "git"
}
