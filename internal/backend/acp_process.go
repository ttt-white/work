package backend

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// ACP agents use newline-delimited JSON-RPC. Each process serves one caller.
// Requests are serial but the peer can send updates or permission requests
// while any of our calls is pending, including session/new.
type acpPacket struct {
	JSONRPC       string
	ID            json.RawMessage
	Method        string
	Params        json.RawMessage
	Result, Error json.RawMessage
}

type acpCapabilities struct {
	LoadSession         bool
	SessionCapabilities struct {
		Delete *struct{}
		Resume *struct{}
	}
	PromptCapabilities struct{ Image bool }
	Meta               struct {
		Antigravity struct{ SystemPrompt struct{ Append bool } }
	} `json:"_meta"`
}

type acpClient struct {
	profile        string
	resume         *AgentSessionRef
	version        string
	initialModels  acpModelState
	agent          string
	cmd            *exec.Cmd
	input          io.WriteCloser
	output         io.ReadCloser
	encode         *json.Encoder
	packets        chan acpPacket
	cancel         context.CancelFunc
	turn           *ActiveTurn
	temporary      string
	seq            int
	caps           acpCapabilities
	session        acpSession
	pending        map[string]acpUpdates
	emit           func(acpUpdate) error
	permissionMode string // set only for a configured session/prompt
}

func agentBinary(agent string) string {
	if spec, ok := specFor(agent); ok {
		if spec.ChatCommand != "" {
			return spec.ChatCommand
		}
		return spec.CLI
	}
	switch agent {
	case "antigravity":
		return "agy"
	case "cursor":
		return "cursor-agent"
	default:
		return agent
	}
}

func startACP(ctx context.Context, agent, cwd string, discovery bool, mode string) (*acpClient, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	args := []string{"acp"}
	var extra []string
	var temporary string
	switch agent {
	case "opencode":
		extra = []string{"OPENCODE_CLIENT=acp", "OPENCODE_ENABLE_QUESTION_TOOL=false"}
	case "cursor":
		args = []string{"--disable-auto-update", "acp"}
	case "antigravity":
		extra = []string{"AGY_CLI_DISABLE_AUTO_UPDATE=true"}
		if !discovery && mode == permissionFull {
			args = append(args, "--dangerously-skip-permissions")
		}
		if discovery {
			// agy has no session/delete. Give a probe private data directories and
			// never copy user credentials or start an authentication flow.
			var err error
			temporary, err = os.MkdirTemp("", "work-agy-*")
			if err != nil {
				return nil, err
			}
			args = append(args, "--gemini-dir", filepath.Join(temporary, "home"), "--app-data-dir", filepath.Join(temporary, "data"))
		}
	default:
		spec, ok := specFor(agent)
		if !ok || spec.ChatCommand == "" || discovery && agent != "dsh" {
			return nil, errors.New("不支持的 ACP 智能体或探测方式")
		}
		args = append([]string{}, spec.ChatArgs...)
		extra = acpLaunchEnvironment(agent)

	}
	// Cancelling the menu or turn must still allow a final delete/cancel RPC.
	// All reads/writes have their own caller deadline, and close bounds exit.
	process, cancel := context.WithCancel(context.WithoutCancel(ctx))
	version := ""
	if spec, ok := specFor(agent); ok && !discovery {
		var err error
		version, err = checkACPVersion(ctx, spec, cwd)
		if err != nil {
			cancel()
			return nil, err
		}
	}
	var err error
	if agent == "dsh" {
		args, temporary, err = prepareDshLaunch(args, mode, discovery)
		if err != nil {
			cancel()
			return nil, err
		}
	}
	cmd := agentCommand(process, chatBinary(process, agent, cwd), cwd, args...)
	cmd.Env = append(cmd.Env, extra...)
	profile := configureACPEnvironment(cmd, agent, mode)
	c := &acpClient{profile: profile, agent: agent, cmd: cmd, cancel: cancel, temporary: temporary, packets: make(chan acpPacket, 4), version: version}
	c.input, err = cmd.StdinPipe()
	if err == nil {
		c.output, err = cmd.StdoutPipe()
	}
	if err == nil {
		turn, _ := ctx.Value(TurnProcessKey{}).(*ActiveTurn)
		// Hermes' profile gateway serves other chats and must outlive this child/job.
		if agent == "hermes" {
			err = cmd.Start()
		} else {
			err = startAgentProcess(cmd, turn)
		}
	}
	if err != nil {
		c.close()
		return nil, err
	}
	if state := workerSessionOf(ctx); state != nil {
		state.started = true
	}
	if turn, ok := ctx.Value(TurnProcessKey{}).(*ActiveTurn); ok {
		c.turn = turn
		turn.pid.Store(int64(cmd.Process.Pid))
	}
	c.encode = json.NewEncoder(c.input)
	go c.scan(process)
	var init struct {
		ProtocolVersion   int
		AgentCapabilities acpCapabilities
		AuthMethods       []struct{ ID string }
		Meta              struct{ ModelState acpModelState } `json:"_meta"`
	}
	err = c.request(ctx, "initialize", Frame{"protocolVersion": 1, "clientInfo": Frame{"name": appSlug, "version": "1"}, "clientCapabilities": Frame{}}, &init)
	if err != nil || init.ProtocolVersion != 1 {
		c.close()
		return nil, errors.New("智能体未能初始化 ACP 会话，请检查 CLI 版本和登录状态")
	}
	c.caps = init.AgentCapabilities
	if agent == "grokbuild" {
		method := ""
		for _, auth := range init.AuthMethods {
			if auth.ID == "cached_token" {
				method = auth.ID
			}
		}
		if strings.TrimSpace(os.Getenv("XAI_API_KEY")) != "" {
			for _, auth := range init.AuthMethods {
				if auth.ID == "xai.api_key" {
					method = auth.ID
				}
			}
		}
		if method != "" {
			if err := c.request(ctx, "authenticate", Frame{"methodId": method}, nil); err != nil {
				c.close()
				return nil, err
			}
		}
		c.initialModels = init.Meta.ModelState
		if len(c.initialModels.AvailableModels) == 0 {
			_ = c.request(ctx, "x.ai/models/list", Frame{}, &c.initialModels)
		}
	}
	return c, nil
}

func (c *acpClient) scan(ctx context.Context) {
	defer close(c.packets)
	scan := bufio.NewScanner(c.output)
	scan.Buffer(nil, 16<<20)
	for scan.Scan() {
		var packet acpPacket
		if json.Unmarshal(scan.Bytes(), &packet) != nil || packet.JSONRPC != "2.0" {
			continue
		}
		select {
		case c.packets <- packet:
		case <-ctx.Done():
			return
		}
	}
}

func (c *acpClient) close() {
	if c.input != nil {
		_ = c.input.Close()
	}
	if c.cmd.Process != nil && c.cmd.ProcessState == nil {
		// Allow a normal EOF shutdown so the CLI can finish flushing its session.
		timer := time.AfterFunc(450*time.Millisecond, func() { c.cancel(); _ = c.output.Close() })
		for range c.packets {
		}
		_ = c.cmd.Wait()
		if c.turn != nil {
			c.turn.pid.Store(0)
		}
		timer.Stop()
	}
	c.cancel()
	if c.output != nil {
		_ = c.output.Close()
	}
	if c.temporary != "" {
		_ = os.RemoveAll(c.temporary)
	}
}

func (c *acpClient) write(ctx context.Context, frame Frame) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	// A full stdin pipe must not hold a cancelled turn open.
	stop := context.AfterFunc(ctx, func() { c.cancel(); _ = c.input.Close() })
	defer stop()
	return c.encode.Encode(frame)
}

func (c *acpClient) request(ctx context.Context, method string, params Frame, out any) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	c.seq++
	if err := c.write(ctx, Frame{"jsonrpc": "2.0", "id": c.seq, "method": method, "params": params}); err != nil {
		return err
	}
	for {
		p, err := c.receive(ctx)
		if err != nil {
			return err
		}
		if p.Method != "" || string(p.ID) != strconv.Itoa(c.seq) {
			continue
		}
		if len(p.Error) > 0 && !bytes.Equal(p.Error, []byte("null")) {
			return acpError(p.Error)
		}
		if len(p.Result) == 0 {
			return errors.New("智能体未返回 ACP 结果")
		}
		if out != nil {
			return json.Unmarshal(p.Result, out)
		}
		return nil
	}
}

func (c *acpClient) receive(ctx context.Context) (acpPacket, error) {
	select {
	case <-ctx.Done():
		return acpPacket{}, ctx.Err()
	case packet, ok := <-c.packets:
		if !ok {
			return acpPacket{}, io.ErrUnexpectedEOF
		}
		if packet.Method == "" {
			return packet, nil
		}
		if len(packet.ID) > 0 {
			response := Frame{"jsonrpc": "2.0", "id": packet.ID}
			switch packet.Method {
			case "session/request_permission":
				response["result"] = Frame{"outcome": c.permissionOutcome(ctx, packet.Params)}
			case "cursor/ask_question", "cursor/create_plan":
				response["result"] = Frame{"outcome": Frame{"outcome": "cancelled"}}
			case "cursor/task", "cursor/update_todos", "cursor/generate_image":
				response["result"] = Frame{}
			default:
				response["error"] = Frame{"code": -32601, "message": "Method not supported"}
			}
			return packet, c.write(ctx, response)
		}
		if packet.Method == "session/update" || c.agent == "grokbuild" && (packet.Method == "_x.ai/session_notification" || packet.Method == "_x.ai/session/update" || packet.Method == "x.ai/session_notification" || packet.Method == "x.ai/session/update") {
			return packet, c.update(packet.Params)
		}
		return packet, nil
	}
}

// The ACP option ID is opaque. Only use an explicitly offered, one-time
// option from this session, never an allow_always or an unrelated question.
func (c *acpClient) permissionOutcome(ctx context.Context, raw json.RawMessage) Frame {
	cancelled := Frame{"outcome": "cancelled"}
	var p struct {
		SessionID string
		ToolCall  struct {
			Title, Kind, ToolCallID string
			RawInput                json.RawMessage
			Content                 json.RawMessage
			Locations               []struct{ Path string }
		}
		Options []struct{ OptionID, Kind string }
	}
	if c.permissionMode == "" || ctx.Err() != nil || json.Unmarshal(raw, &p) != nil || !validACPID(p.SessionID) || p.SessionID != c.session.SessionID || !validACPID(p.ToolCall.ToolCallID) {
		return cancelled
	}
	// Without ACP forms, agy also uses this method to ask the user a question.
	if c.agent == "antigravity" && strings.HasPrefix(p.ToolCall.ToolCallID, "interaction_") {
		return cancelled
	}
	var allow, reject string
	seen := make(map[string]bool)
	for _, o := range p.Options {
		if !validACPID(o.OptionID) || seen[o.OptionID] || o.OptionID == "__ask_question_skip__" {
			return cancelled
		}
		seen[o.OptionID] = true
		switch o.Kind {
		case "allow_once":
			// Cursor can send a multiple-choice question through this RPC.
			// Even Full access must not choose a user's answer.
			if allow != "" {
				return cancelled
			}
			allow = o.OptionID
		case "reject_once":
			if reject != "" {
				return cancelled
			}
			reject = o.OptionID
		}
	}
	if allow == "" {
		return cancelled
	}
	tool := p.ToolCall
	var detail strings.Builder
	if len(tool.RawInput) == 0 || string(tool.RawInput) == "null" || string(tool.RawInput) == "{}" {
		detail.Write(tool.Content)
	} else {
		detail.WriteString(approvalToolDetail(tool.RawInput))
	}
	for _, loc := range tool.Locations {
		detail.WriteString("\n" + loc.Path)
	}
	if tool.Title == "" {
		tool.Title = toolDisplayLabel(tool.Kind)
	}
	if c.permissionMode == permissionFull && !c.isDecision(tool.ToolCallID) || requestTurnApproval(ctx, tool.Title, strings.TrimSpace(detail.String())) {
		return Frame{"outcome": "selected", "optionId": allow}
	}
	if reject != "" && ctx.Err() == nil {
		return Frame{"outcome": "selected", "optionId": reject}
	}
	return cancelled
}

func (c *acpClient) open(ctx context.Context, dir, instructions string) error {
	servers := append(turnCLI(ctx).acpServers(), turnPluginMCP(ctx).acpServers()...)
	if c.agent == "omp" {
		home, _ := os.UserHomeDir()
		servers = append(servers, readOmpMCP(home, dir, c.version)...)
	}
	params := Frame{"cwd": dir, "mcpServers": servers}
	if c.agent == "antigravity" && instructions != "" && c.caps.Meta.Antigravity.SystemPrompt.Append {
		params["_meta"] = Frame{"antigravity": Frame{"systemPrompt": Frame{"append": instructions}}}
	}
	c.pending = make(map[string]acpUpdates)
	defer func() { c.pending = nil }()
	var session acpSession
	state := workerSessionOf(ctx)
	if c.resume != nil {
		if err := c.resume.validate(c.agent, dir); err != nil {
			return err
		}
		params["sessionId"] = c.resume.ID
		method := "session/load"
		if c.agent == "dsh" || !c.caps.LoadSession && c.caps.SessionCapabilities.Resume != nil {
			method = "session/resume"
		} else if !c.caps.LoadSession {
			return errors.New("智能体当前版本不支持恢复该会话，请新建聊天")
		}
		if err := c.request(ctx, method, params, &session); err != nil {
			return errors.New("无法恢复智能体会话，请检查原会话或新建聊天")
		}
		if session.SessionID != "" && session.SessionID != c.resume.ID {
			return errors.New("智能体返回的会话与请求不一致")
		}
		session.SessionID = c.resume.ID
	} else if state != nil && c.caps.LoadSession && validACPID(state.id) {
		params["sessionId"] = state.id
		if err := c.request(ctx, "session/load", params, &session); err != nil {
			return err
		}
		if session.SessionID != "" && session.SessionID != state.id {
			return errors.New("智能体返回的会话与请求不一致")
		}
		session.SessionID = state.id
		state.mode = "resumed"
	} else if err := c.request(ctx, "session/new", params, &session); err != nil {
		return err
	}
	if !validACPID(session.SessionID) {
		return errors.New("智能体返回的会话标识无效")
	}
	if early, ok := c.pending[session.SessionID]; ok {
		if early.commands != nil {
			session.commands = early.commands
		}
		if early.config != nil {
			session.ConfigOptions = early.config
		}
	}
	if state != nil {
		state.id = session.SessionID
	}
	if len(session.Models.AvailableModels) == 0 {
		session.Models = c.initialModels
	}
	c.session = session
	return nil
}

func validACPID(id string) bool {
	return id != "" && len(id) <= 1024 && !strings.ContainsAny(id, "\x00\n\r")
}

func (c *acpClient) update(raw json.RawMessage) error {
	var p struct {
		SessionID string
		Update    acpUpdate
	}
	if json.Unmarshal(raw, &p) != nil || !validACPID(p.SessionID) {
		return nil
	}
	u := p.Update
	if c.session.SessionID == "" {
		if c.pending == nil {
			return nil
		}
		updates, seen := c.pending[p.SessionID]
		if !seen && len(c.pending) >= 8 {
			return nil
		}
		switch u.SessionUpdate {
		case "available_commands_update":
			updates.commands = u.AvailableCommands
		case "config_option_update":
			updates.config = u.ConfigOptions
		default:
			return nil
		}
		c.pending[p.SessionID] = updates
		return nil
	}
	if p.SessionID != c.session.SessionID {
		return nil
	}
	switch u.SessionUpdate {
	case "available_commands_update":
		c.session.commands = u.AvailableCommands
		if c.emit != nil {
			return c.emit(u)
		}
	case "config_option_update":
		c.session.ConfigOptions = u.ConfigOptions
		if c.emit != nil {
			return c.emit(u)
		}
	default:
		if c.emit != nil {
			return c.emit(u)
		}
	}
	return nil
}
