package backend_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

// Launch an actual child process with the service entry point. The fixture
// acknowledges only a leading /demo token, so a prompt suffix cannot pass.
func commandTurn(t *testing.T, agent, script string) (string, string, []byte, error) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	svc, dir := repository(t)
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("TEST_CLI_DIR", bin)
	writePickerFixture(t, filepath.Join(bin, agent), `#!/bin/sh
set -eu
printf '%s\n' "$@" > "$TEST_CLI_DIR/args"
read_frame() { IFS= read -r line; }
record() { printf '%s\n' "$line" > "$TEST_CLI_DIR/prompt"; }
`+script)
	svc.Models.Models = []backend.Model{{Agent: agent, Value: "demo/model", Efforts: []string{"high"}}}
	req := backend.TurnRequest{Agent: agent, Path: dir, Branch: "main", Prompt: "/demo 参数\n第二行", Model: "demo/model", Plan: true, AllowEdits: true, Effort: "high", Images: []backend.TurnImage{{Mime: "image/png", Data: "YQ=="}}}
	var output strings.Builder
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	_, err := backend.RunTurn(svc, ctx, req, func(text string) error { output.WriteString(text); return nil }, nil)
	if ctx.Err() != nil {
		t.Fatal(ctx.Err())
	}
	args, e := os.ReadFile(filepath.Join(bin, "args"))
	if e != nil {
		t.Fatal(e)
	}
	prompt, e := os.ReadFile(filepath.Join(bin, "prompt"))
	if e != nil {
		t.Fatal(e)
	}
	if strings.Contains(string(args), "/demo") || strings.Contains(string(args), "YQ==") || !strings.Contains(string(args), "--append-system-prompt\n请默认使用简体中文回复。\n只做分析并给出计划，不要修改文件。\n") {
		t.Fatalf("incorrect command-line instructions: %s", args)
	}
	return output.String(), string(args), prompt, err
}

const piCommandPreamble = `read_frame
case "$line" in *set_model*) ;; *) exit 2;;esac
echo '{"type":"extension_ui_request","method":"notify","message":"启动提示"}'
echo '{"type":"response","command":"set_model","success":true}'
read_frame
case "$line" in *set_thinking_level*high*|*high*set_thinking_level*) ;; *) exit 3;;esac
echo '{"type":"response","command":"set_thinking_level","success":true}'
read_frame
record
case "$line" in *'"message":"/demo '*) ;; *) exit 4;;esac
`

func TestPiCommandTurn(t *testing.T) {
	const handled = `echo '{"type":"response","command":"prompt","success":true,"data":{"disposition":"handled"}}'
`
	for _, tc := range []struct {
		name, events, want string
		failure            bool
	}{
		{"notification", `echo '{"type":"extension_ui_request","method":"notify","message":"命令结果","notifyType":"info"}'
` + handled, "命令结果", false},
		{"visible custom message", `echo '{"type":"message_end","message":{"role":"custom","display":false,"content":"隐藏"}}'
echo '{"type":"message_end","message":{"role":"custom","display":true,"content":[{"type":"text","text":"扩展结果"}]}}'
` + handled, "扩展结果", false},
		{"silent command", handled, "Pi 已处理此命令。", false},
		{"extension error", `echo '{"type":"extension_error","event":"command","error":"private detail"}'
` + handled, "", true},
		{"error notification", `echo '{"type":"extension_ui_request","method":"notify","message":"private detail","notifyType":"error"}'
` + handled, "", true},
		{"background turn", `echo '{"type":"agent_start"}'
` + handled + `echo '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"完整回复"}}'
echo '{"type":"agent_end"}'
`, "完整回复", false},
		{"cancel dialog", `echo '{"type":"extension_ui_request","method":"confirm","id":"check"}'
read_frame
case "$line" in *'"cancelled":true'*'"id":"check"'*) ;; *) exit 5;;esac
` + handled, "Pi 已处理此命令。", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			output, args, prompt, err := commandTurn(t, "pi", piCommandPreamble+tc.events)
			if tc.failure != (err != nil) || (err != nil && (!strings.Contains(err.Error(), "Pi 扩展命令执行失败") || strings.Contains(err.Error(), "private"))) || output != tc.want {
				t.Fatalf("output=%q err=%v", output, err)
			}
			if strings.Contains(args, "--no-extensions") || !strings.Contains(args, "--tools\nread,grep,find,ls\n") {
				t.Fatalf("wrong Pi tool scope: %s", args)
			}
			var input struct {
				Type, Message string
				Images        []struct{ Type, MimeType, Data string }
			}
			if json.Unmarshal(prompt, &input) != nil || input.Type != "prompt" || input.Message != "/demo 参数\n第二行" || len(input.Images) != 1 || input.Images[0].Data != "YQ==" || input.Images[0].MimeType != "image/png" {
				t.Fatalf("wrong command: %s", prompt)
			}
		})
	}
}

func TestClaudeCommandTurn(t *testing.T) {
	output, args, prompt, err := commandTurn(t, "claude", `read_frame
record
case "$line" in *'"text":"/demo '*) ;; *) exit 4;;esac
echo '{"type":"result","subtype":"success","is_error":false,"result":"已执行项目命令"}'
`)
	if err != nil || output != "已执行项目命令" {
		t.Fatalf("output=%q err=%v", output, err)
	}
	for _, flag := range []string{"--setting-sources\nuser,project,local\n", "--strict-mcp-config\n", `"disableAllHooks":true`, "--tools\nRead,Grep,Glob\n", "--permission-mode\ndontAsk\n", "--effort\nhigh\n"} {
		if !strings.Contains(args, flag) {
			t.Errorf("missing %q in %s", flag, args)
		}
	}
	var input struct {
		Message struct {
			Content []struct {
				Type, Text string
				Source     struct{ Data string }
			}
		}
	}
	if err := json.Unmarshal(prompt, &input); err != nil {
		t.Fatal(err)
	}
	blocks := input.Message.Content
	if len(blocks) != 2 || blocks[0].Type != "image" || blocks[0].Source.Data != "YQ==" || blocks[1].Type != "text" || blocks[1].Text != "/demo 参数\n第二行" {
		t.Fatalf("wrong block order: %s", prompt)
	}
}
