package backend_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"ttjl/work/internal/backend"
)

func TestLiveToolResultCorrelation(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses POSIX shell scripts")
	}
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	type test struct {
		name, script string
		want         []backend.StreamedToolEvent
		other        []string
	}
	tests := []test{
		{
			name: "pi",
			script: `IFS= read -r line
printf '%s\n' '{"type":"response","command":"set_model","success":true}'
IFS= read -r line
emit '{"type":"tool_execution_start","toolCallId":"a","toolName":"read","args":{"path":"a.txt"}}'
emit '{"type":"tool_execution_start","toolCallId":"b","toolName":"read","args":{"path":"b.txt"}}'
emit '{"type":"tool_execution_update","toolCallId":"a","partialResult":{"content":[{"type":"text","text":"first preview"}]}}'
emit '{"type":"tool_execution_end","toolCallId":"b","isError":false,"result":{"content":[{"type":"text","text":"literal exit 1"}]}}'
emit '{"type":"tool_execution_end","toolCallId":"a","isError":true,"result":{"content":[{"type":"text","text":"<literal>"},{"type":"image","data":"not forwarded"}]}}'
emit '{"type":"tool_execution_update","toolCallId":"a","partialResult":{"content":"late update"}}'
emit '{"type":"tool_execution_end","toolCallId":"unknown","isError":true,"result":{"content":"unpaired"}}'
emit '{"type":"message_update","assistantMessageEvent":{"type":"thinking_delta","delta":"thinking"}}'
emit '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"answer"}}'
emit '{"type":"agent_end"}'`,
			want: []backend.StreamedToolEvent{
				{CallID: "a", Kind: "read", Label: "读取", Detail: "a.txt", State: "running"},
				{CallID: "b", Kind: "read", Label: "读取", Detail: "b.txt", State: "running"},
				{CallID: "a", Kind: "read", Label: "读取", Detail: "a.txt", State: "running", Output: "first preview"},
				{CallID: "b", Kind: "read", Label: "读取", Detail: "b.txt", State: "completed", Output: "literal exit 1"},
				{CallID: "a", Kind: "read", Label: "读取", Detail: "a.txt", State: "failed", Output: "<literal>"},
			},
			other: []string{backend.ReasoningChunkPrefix + "thinking", "answer"},
		},
		{
			name: "claude",
			script: `IFS= read -r line
emit '{"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"a","name":"Read","input":{}}}}'
emit '{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"file_path\":\"a.txt\"}"}}}'
emit '{"type":"stream_event","event":{"type":"content_block_stop","index":0}}'
emit '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"a","name":"Read","input":{"file_path":"a.txt"}},{"type":"tool_use","id":"b","name":"Read","input":{"file_path":"b.txt"}}]}}'
emit '{"type":"user","message":{"content":"ordinary user message"}}'
emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"b","content":"literal exit 1"},{"type":"tool_result","tool_use_id":"a","is_error":true,"content":[{"type":"text","text":"<literal>"}]}]}}'
emit '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"unknown","is_error":true,"content":"unpaired"},{"type":"tool_result","tool_use_id":"a","content":"duplicate"}]}}'
emit '{"type":"result","subtype":"success","is_error":false,"result":"answer"}'`,
			want: []backend.StreamedToolEvent{
				{CallID: "a", Kind: "read", Label: "读取", Detail: "a.txt", State: "running"},
				{CallID: "b", Kind: "read", Label: "读取", Detail: "b.txt", State: "running"},
				{CallID: "b", Kind: "read", Label: "读取", Detail: "b.txt", State: "completed", Output: "literal exit 1"},
				{CallID: "a", Kind: "read", Label: "读取", Detail: "a.txt", State: "failed", Output: "<literal>"},
			},
			other: []string{"answer"},
		},
		{
			name: "codex",
			script: `IFS= read -r line
emit '{"type":"item.started","item":{"id":"a","type":"command_execution","command":"fixture A","status":"in_progress"}}'
emit '{"type":"item.updated","item":{"id":"a","type":"command_execution","aggregated_output":"first preview"}}'
emit '{"type":"item.completed","item":{"id":"b","type":"command_execution","command":"fixture B","status":"completed","exit_code":0,"aggregated_output":"literal exit 1"}}'
emit '{"type":"item.completed","item":{"id":"a","type":"command_execution","status":"completed","exit_code":1,"aggregated_output":"<literal>"}}'
emit '{"type":"item.completed","item":{"id":"c","type":"command_execution","command":"fixture C","status":"failed","exit_code":null}}'
emit '{"type":"item.completed","item":{"type":"agent_message","text":"answer"}}'
emit '{"type":"turn.completed"}'`,
			want: []backend.StreamedToolEvent{
				{CallID: "a", Kind: "run", Label: "执行命令", Detail: "fixture A", State: "running"},
				{CallID: "a", Kind: "run", Label: "执行命令", Detail: "fixture A", State: "running", Output: "first preview"},
				{CallID: "b", Kind: "run", Label: "执行命令", Detail: "fixture B", State: "completed", Output: "literal exit 1"},
				{CallID: "a", Kind: "run", Label: "执行命令", Detail: "fixture A", State: "failed", Output: "<literal>"},
				{CallID: "c", Kind: "run", Label: "执行命令", Detail: "fixture C", State: "failed"},
			},
			other: []string{"answer"},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if err := os.WriteFile(filepath.Join(bin, tc.name), []byte("#!/bin/sh\nemit() { printf '%s\\n' \"$1\"; }\n"+tc.script+"\n"), 0700); err != nil {
				t.Fatal(err)
			}
			var tools []backend.StreamedToolEvent
			var other []string
			send := func(chunk string) error {
				if raw, ok := strings.CutPrefix(chunk, backend.ToolChunkPrefix); ok {
					var tool backend.StreamedToolEvent
					if err := json.Unmarshal([]byte(raw), &tool); err != nil {
						return err
					}
					tools = append(tools, tool)
				} else {
					other = append(other, chunk)
				}
				return nil
			}
			ctx := t.Context()
			req := backend.TurnRequest{Path: bin, Model: "fixture/local", Prompt: "fixture"}
			var usage backend.TurnUsage
			var err error
			switch tc.name {
			case "pi":
				err = backend.PiTurn(ctx, req, send, &usage)
			case "claude":
				err = backend.ClaudeTurn(ctx, req, send, &usage)
			case "codex":
				err = backend.CodexTurn(ctx, req, backend.Model{}, send)
			}
			if err != nil {
				t.Fatal(err)
			}
			if len(tools) != len(tc.want) {
				t.Fatalf("got %d snapshots, want %d: %+v", len(tools), len(tc.want), tools)
			}
			for i, want := range tc.want {
				if tools[i] != want {
					t.Errorf("snapshot %d: got %+v, want %+v", i, tools[i], want)
				}
			}
			if strings.Join(other, "\n") != strings.Join(tc.other, "\n") {
				t.Errorf("unrelated chunks changed: %q", other)
			}
		})
	}
}
