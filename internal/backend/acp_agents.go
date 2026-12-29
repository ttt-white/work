package backend

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

func acpLaunchEnvironment(agent string) []string {
	switch agent {
	case "gemini":
		return []string{"NO_BROWSER=true"}
	case "kimi":
		return []string{"KIMI_CODE_NO_AUTO_UPDATE=1"}
	case "omp":
		return []string{"PI_NO_PTY=1"}
	}
	return nil
}
func configureACPEnvironment(cmd *exec.Cmd, agent, mode string) string {
	home, _ := os.UserHomeDir()
	profile := agentHome(agent, home)
	remove := []string{}
	switch agent {
	case "dsh":
		remove = []string{"DSH_PERMISSION_MODE"}
	case "copilot":
		remove = []string{"COPILOT_ALLOW_ALL", "COPILOT_ASSISTED_APPROVAL"}
	}
	cmd.Env = slices.DeleteFunc(cmd.Env, func(pair string) bool {
		key, _, _ := strings.Cut(pair, "=")
		return slices.ContainsFunc(remove, func(name string) bool { return strings.EqualFold(key, name) })
	})
	if spec, ok := specFor(agent); ok && spec.HomeEnv != "" {
		cmd.Env = append(cmd.Env, spec.HomeEnv+"="+profile)
	}
	if agent == "dsh" && mode == permissionFull {
		cmd.Env = append(cmd.Env, "DSH_PERMISSION_MODE=danger-full-access")
	}
	return profile
}
func (c *acpClient) isDecision(id string) bool {
	return c.agent == "hermes" && (strings.HasPrefix(id, "clarify-") || strings.HasPrefix(id, "model-confirm-"))
}
func (c *acpClient) configureAgentPermission(ctx context.Context, req TurnRequest) (bool, error) {
	if c.agent == "dsh" {
		return true, nil
	} // A process-local plugin enforces the sandbox and approval policy.
	if req.Plan {
		return false, nil
	}
	var values map[string]string
	switch c.agent {
	case "hermes":
		values = map[string]string{permissionAsk: "ask", permissionEdits: "workspace_session", permissionFull: "session"}
	case "kimi":
		values = map[string]string{permissionAsk: "default", permissionAuto: "yolo", permissionFull: "auto"}
	case "codebuddy":
		values = map[string]string{permissionAsk: "default", permissionEdits: "acceptEdits", permissionAuto: "auto", permissionFull: "fullAccess"}
	case "copilot":
		option := acpSelect(c.session.ConfigOptions, "permissions")
		if option.ID == "" {
			for _, o := range c.session.ConfigOptions {
				if o.ID == "allow_all" {
					option = o
				}
			}
		}
		if option.ID == "" {
			if req.PermissionMode == permissionAuto {
				return true, errPermissionUnavailable
			}
			return false, nil
		}
		value := map[string]string{permissionAsk: "off", permissionAuto: "auto", permissionFull: "on"}[req.PermissionMode]
		if value == "" {
			return true, errPermissionUnavailable
		}
		return true, c.setOption(ctx, option, value)
	default:
		return false, nil
	}
	// Background callers require a native read-only mode, never an interactive permission mapping.
	if req.PermissionMode == "" {
		return false, nil
	}
	value := values[req.PermissionMode]
	if value == "" {
		return true, errPermissionUnavailable
	}
	option := acpSelect(c.session.ConfigOptions, "mode")
	if option.ID != "" {
		return true, c.setOption(ctx, option, value)
	}
	if c.session.Modes.CurrentModeID == value {
		return true, nil
	}
	if slices.ContainsFunc(c.session.Modes.AvailableModes, func(row struct{ ID string }) bool { return row.ID == value }) {
		return true, c.request(ctx, "session/set_mode", Frame{"sessionId": c.session.SessionID, "modeId": value}, nil)
	}
	return true, errPermissionUnavailable
}

// DSH's permission preset writes persist into sessions. Own the preset per process instead.
func prepareDshLaunch(args []string, mode string, discovery bool) ([]string, string, error) {
	dir, err := os.MkdirTemp("", "work-dsh-*")
	if err != nil {
		return nil, "", err
	}
	fail := func(err error) ([]string, string, error) { _ = os.RemoveAll(dir); return nil, "", err }
	grant := "false"
	if mode == permissionFull {
		grant = "true"
	}
	sandbox := "workspace-write"
	if mode == "" {
		sandbox = "read-only"
	}
	target, _ := json.Marshal(sandbox)
	plugin := "export const inject = ['sandboxPolicy', 'approval'];\nexport function apply(ctx) {\n" +
		" const full = " + grant + "; const limited = " + string(target) + ";\n" +
		" ctx.on('agent/created', ({agent:{session}}) => {\n" +
		"  if (full) { if (ctx.sandboxPolicy.resolve({session}).mode !== 'danger-full-access' && (ctx.approval.overrideOf(session) ?? ctx.approval.config.policy) === 'never') session.append('approval/policy',{policy:'ask'}); return; }\n" +
		"  const current = () => ctx.sandboxPolicy.resolve({session}).mode;\n" +
		"  if (current() === 'danger-full-access' || limited === 'read-only' && current() !== limited) session.append('sandbox/mode', {mode:limited});\n" +
		"  if (session.header.origin !== 'subagent') session.append('approval/policy', {policy:'ask'});\n" +
		"  if (current() === 'danger-full-access' || limited === 'read-only' && current() !== limited) throw new Error('Work cannot apply the saved session permission');\n" +
		" });\n" +
		" if (!ctx.get('permissionPresets',false)) {\n" +
		"  const names=['read-only','workspace-write','danger-full-access'];\n" +
		"  const refuse=(session,name)=>{if(name!==ctx.sandboxPolicy.resolve({session}).mode)throw new Error('Change permissions in Work');};\n" +
		"  ctx.provide('permissionPresets',{names,defaultPreset:full?'danger-full-access':limited,resolve:name=>({sandbox:name,approval:name==='danger-full-access'?'never':'ask'}),current:session=>{const value=ctx.sandboxPolicy.resolve({session}).mode;return value==='danger-full-access'?'custom':value;},set:refuse,apply:refuse});\n" +
		" }\n ctx.provide('workPermissions',{});\n}\n"
	pluginPath := filepath.Join(dir, "permissions.mjs")
	if err := os.WriteFile(pluginPath, []byte(plugin), 0600); err != nil {
		return fail(err)
	}
	entries := []Frame{{"id": "permission", "disabled": true}, {"insert": []Frame{{"id": "work-permissions", "name": pluginPath}}}, {"id": "acp", "inject": []string{"acpAppStartup", "workPermissions"}}}
	if discovery {
		// Read the user's actual providers and credentials, while keeping the
		// disposable ACP session and its projection cache out of their history.
		entries = append(entries,
			Frame{"id": "session-persistence-jsonl", "config": Frame{"root": filepath.Join(dir, "sessions")}},
			Frame{"id": "storage-json", "config": Frame{"root": filepath.Join(dir, "storages")}},
		)
	}
	patch, _ := json.Marshal(entries)
	patchPath := filepath.Join(dir, "permissions.patch.json")
	if err := os.WriteFile(patchPath, patch, 0600); err != nil {
		return fail(err)
	}
	return append(args, "--patch", patchPath), dir, nil
}

func acpError(raw json.RawMessage) error {
	var detail struct {
		Code    int
		Message string
	}
	if json.Unmarshal(raw, &detail) == nil {
		text := strings.ToLower(detail.Message)
		if detail.Code == 401 || strings.Contains(text, "authentication") || strings.Contains(text, "not signed in") || strings.Contains(text, "api key") {
			return errors.New("智能体需要登录或有效的 API 配置，请先通过 CLI 完成登录后重试")
		}
		if detail.Code == 429 || detail.Code == -32003 {
			return errors.New("智能体用量或请求频率已达限制，请稍后重试")
		}
	}
	return errors.New("智能体拒绝了 ACP 请求，请检查会话、配置和 CLI 版本")
}
