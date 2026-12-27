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

const testCodexThread = "00000000-0000-7000-8000-000000000002"

// A real pipe exercises request order and the exact model/effort sent by Go.
// Recording each invocation catches retries after a turn has already been sent.
func codexFixture(t *testing.T, reply string) (*backend.AppService, backend.TurnRequest, string) {
	t.Helper()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("CODEX_HOME", "")
	path := testSessionLogPath(t, "codex", "rollout-"+testCodexThread+".jsonl")
	reply = strings.ReplaceAll(strings.ReplaceAll(reply, `"threadId":"local"`, `"threadId":"`+testCodexThread+`"`), "thread local already", "thread "+testCodexThread+" already")
	svc, req, log := codexOpenFixture(t, `printf '%s\n' "$WORK_TEST_OPEN"
read_request
if [ -n "${WORK_TEST_SEED:-}" ]; then
  echo '{"id":4,"result":{}}'
  read_request
fi
printf '%s\n' "$WORK_TEST_META" > "$WORK_TEST_JOURNAL"
`+reply)
	meta := backend.Frame{"id": testCodexThread, "cwd": req.Path}
	content, _ := json.Marshal(backend.Frame{"type": "session_meta", "payload": meta})
	meta["path"] = path
	response, _ := json.Marshal(backend.Frame{"id": 2, "result": backend.Frame{"thread": meta}})
	t.Setenv("WORK_TEST_OPEN", string(response))
	t.Setenv("WORK_TEST_JOURNAL", path)
	t.Setenv("WORK_TEST_META", string(content))
	return svc, req, log
}

func codexOpenFixture(t *testing.T, reply string) (*backend.AppService, backend.TurnRequest, string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("POSIX fixture")
	}
	svc, dir := repository(t)
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	log := filepath.Join(bin, "requests")
	t.Setenv("WORK_TEST_REQUESTS", log)
	script := `#!/bin/sh
set -eu
printf '%s\n' "$1" >> "$WORK_TEST_REQUESTS"
[ "$1" = 'app-server' ] || exit 1
read_request() { IFS= read -r req; printf '%s\n' "$req" >> "$WORK_TEST_REQUESTS"; }
read_request
echo '{"id":1,"result":{}}'
read_request
read_request
` + reply
	if err := os.WriteFile(filepath.Join(bin, "codex"), []byte(script), 0700); err != nil {
		t.Fatal(err)
	}
	svc.Models.Models = []backend.Model{{Agent: "codex", Value: "fixture", Efforts: []string{"low", "high", "persistent"}}}
	return svc, backend.TurnRequest{Path: dir, Branch: "main", Agent: "codex", Model: "fixture", Effort: "high", Prompt: "你好"}, log
}

func TestCodexResume(t *testing.T) {
	const id = "00000000-0000-7000-8000-000000000001"
	for _, scenario := range []string{"resumed", "occupied", "wrong owner", "unsupported", "changed log", "changed workspace", "wrong thread", "wrong path"} {
		t.Run(scenario, func(t *testing.T) {
			t.Setenv("HOME", t.TempDir())
			svc, req, log := codexOpenFixture(t, `printf '%s\n' "$WORK_TEST_OPEN"
read_request
echo '{"id":3,"result":{"turn":{"id":"t"}}}'
echo '{"method":"item/agentMessage/delta","params":{"threadId":"`+id+`","turnId":"t","itemId":"a","delta":"ok"}}'
echo '{"method":"turn/completed","params":{"threadId":"`+id+`","turn":{"id":"t","status":"completed"}}}'
`)
			path := testSessionLogPath(t, "codex", "rollout-"+id+".jsonl")
			req.Resume = &backend.CodexResume{ThreadID: id, FilePath: path}
			meta := backend.Frame{"id": id, "cwd": req.Path}
			thread := backend.Frame{"id": id, "cwd": req.Path, "path": path}
			opened := backend.Frame{"id": 2, "result": backend.Frame{"thread": thread}}
			switch scenario {
			case "occupied", "wrong owner":
				owner := id
				if scenario == "wrong owner" {
					owner = "another"
				}
				opened = backend.Frame{"id": 2, "error": backend.Frame{"code": -32600, "message": "thread " + owner + " already has an active writer"}}
			case "unsupported":
				opened = backend.Frame{"id": 2, "error": backend.Frame{"code": -32601, "message": "unsupported"}}
			case "wrong thread":
				thread["id"] = "other"
			case "wrong path":
				thread["path"] = log
			case "changed log":
				meta["id"] = "replaced"
			case "changed workspace":
				meta["cwd"] = t.TempDir()
			}
			content, _ := json.Marshal(backend.Frame{"type": "session_meta", "payload": meta})
			if err := os.WriteFile(path, content, 0600); err != nil {
				t.Fatal(err)
			}
			response, _ := json.Marshal(opened)
			t.Setenv("WORK_TEST_OPEN", string(response))
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			var answer string
			_, err := backend.RunTurn(svc, ctx, req, func(delta string) error { answer += delta; return nil }, nil)
			if scenario == "resumed" {
				if err != nil || answer != "ok" {
					t.Fatalf("got answer %q, error %v", answer, err)
				}
			} else if err == nil || answer != "" {
				t.Fatalf("unexpected delivery %q %v", answer, err)
			}
			if _, rejected := err.(*backend.TurnRejection); rejected != (scenario == "occupied") {
				t.Fatalf("unexpected retry classification: %v", err)
			}
			raw, readErr := os.ReadFile(log)
			if strings.HasPrefix(scenario, "changed ") {
				if !os.IsNotExist(readErr) {
					t.Fatal("CLI started for mismatched record")
				}
				return
			}
			frames := string(raw)
			if readErr != nil || strings.Count(frames, "app-server") != 1 || strings.Contains(frames, "thread/start") ||
				strings.Count(frames, "thread/resume") != 1 || !strings.Contains(frames, `"threadId":"`+id+`"`) ||
				!strings.Contains(frames, `"sandbox":"read-only"`) || !strings.Contains(frames, `"excludeTurns":true`) ||
				strings.Contains(frames, "turn/start") != (scenario == "resumed") || strings.Contains(frames, req.Prompt) != (scenario == "resumed") {
				t.Fatalf("unexpected requests %q", frames)
			}
		})
	}
}

func TestCodexServerTurn(t *testing.T) {
	svc, req, log := codexFixture(t, `
echo '{"method":"configWarning","params":{"summary":"Configured service tier priority will be omitted"}}'
echo '{"method":"warning","params":{"threadId":"local","message":"Configured service tier priority will be omitted"}}'
echo '{"method":"turn/started","params":{"threadId":"local","turn":{"id":"t1"}}}'
echo '{"method":"item/agentMessage/delta","params":{"threadId":"local","turnId":"t1","itemId":"a","delta":"你"}}'
echo '{"id":3,"result":{"turn":{"id":"t1"}}}'
echo '{"method":"error","params":{"threadId":"local","willRetry":true,"error":{"message":"stream disconnected"}}}'
echo '{"method":"item/agentMessage/delta","params":{"threadId":"other","itemId":"a","delta":"wrong thread"}}'
echo '{"method":"item/agentMessage/delta","params":{"threadId":"local","turnId":"other","itemId":"a","delta":"wrong turn"}}'
echo '{"method":"item/agentMessage/delta","params":{"threadId":"local","turnId":"t1","itemId":"a","delta":"好"}}'
echo '{"method":"item/completed","params":{"threadId":"local","turnId":"t1","item":{"type":"agentMessage","id":"a","text":"你好！"}}}'
echo '{"method":"item/completed","params":{"threadId":"local","turnId":"t1","item":{"type":"agentMessage","id":"b","text":"再见"}}}'
echo '{"method":"thread/tokenUsage/updated","params":{"threadId":"local","turnId":"t1","tokenUsage":{"modelContextWindow":1000,"last":{"totalTokens":76}}}}'
echo '{"method":"turn/completed","params":{"threadId":"local","turn":{"id":"t1","status":"completed"}}}'
`)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	var got []string
	usage, err := backend.RunTurn(svc, ctx, req, func(text string) error { got = append(got, text); return nil }, nil)
	if err != nil || len(got) != 5 || !strings.HasPrefix(got[0], backend.CodexWarningPrefix) || strings.Join(got[1:], "") != "你好！再见" || usage != (backend.TurnUsage{Tokens: 76, Window: 1000}) {
		t.Fatalf("chunks=%q usage=%+v err=%v", got, usage, err)
	}
	raw, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	rows := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(rows) != 5 || rows[0] != "app-server" {
		t.Fatalf("unexpected requests %q", rows)
	}
	for i, method := range []string{"initialize", "initialized", "thread/start", "turn/start"} {
		var rpc struct {
			Method string
			Params map[string]any
		}
		if err := json.Unmarshal([]byte(rows[i+1]), &rpc); err != nil || rpc.Method != method {
			t.Fatalf("request %d = %s", i, rows[i+1])
		}
		p := rpc.Params
		if method == "thread/start" && (p["model"] != req.Model || p["cwd"] != req.Path || p["sandbox"] != "read-only" || p["approvalPolicy"] != "never" || p["ephemeral"] != false || p["threadSource"] != "user") {
			t.Fatal(p)
		}
		if method == "turn/start" && (p["effort"] != "high" || p["threadId"] != testCodexThread || p["model"] != req.Model || p["serviceTier"] != nil || !strings.Contains(rows[i+1], req.Prompt)) {
			t.Fatal(p)
		}
	}
}

func TestCodexServerErrorsDoNotResend(t *testing.T) {
	for _, tc := range []struct{ name, reply, want string }{
		{"rpc", `echo '{"id":3,"error":{"code":-32601,"message":"private"}}'`, "-32601"},
		{"failure", `echo '{"method":"turn/completed","params":{"threadId":"local","turn":{"status":"failed","error":{"codexErrorInfo":"usageLimitExceeded","message":"private"}}}}'`, "额度"},
		{"error before exit", `echo '{"method":"error","params":{"threadId":"local","willRetry":false,"error":{"codexErrorInfo":"unauthorized","message":"private"}}}'`, "登录"},
		{"unexpected exit", `exit 1`, "意外退出"},
		{"no assistant text", `echo '{"method":"warning","params":{"message":"service tier omitted"}}'
echo '{"method":"turn/completed","params":{"threadId":"local","turn":{"status":"completed"}}}'`, "未返回回复正文"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc, req, log := codexFixture(t, tc.reply)
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			_, err := backend.RunTurn(svc, ctx, req, func(string) error { return nil }, nil)
			if err == nil || !strings.Contains(err.Error(), tc.want) || strings.Contains(err.Error(), "private") {
				t.Fatalf("error=%v want %s", err, tc.want)
			}
			raw, err := os.ReadFile(log)
			if err != nil || strings.Count(string(raw), "\n") != 5 {
				t.Fatalf("unexpected retry %q %v", raw, err)
			}
		})
	}
}

func TestCodexWriterRefusal(t *testing.T) {
	for _, tc := range []struct {
		name, reply string
		rejected    bool
	}{
		{"refused", `echo '{"id":3,"error":{"code":-32600,"message":"private thread local already has an active writer private"}}'`, true},
		{"local writer", `echo '{"id":3,"error":{"code":-32603,"message":"thread local already has a live local writer"}}'`, true},
		{"different thread", `echo '{"id":3,"error":{"code":-32600,"message":"thread other already has an active writer"}}'`, false},
		{"different code", `echo '{"id":3,"error":{"code":-32000,"message":"thread local already has an active writer"}}'`, false},
		{"already started", `echo '{"method":"turn/started","params":{"threadId":"local","turn":{"id":"turn1"}}}'
echo '{"id":3,"error":{"code":-32600,"message":"thread local already has an active writer"}}'`, false},
		{"after acceptance", `echo '{"id":3,"result":{"turn":{"id":"turn1"}}}'
echo '{"method":"turn/completed","params":{"threadId":"local","turn":{"id":"turn1","status":"failed","error":{"code":-32600,"message":"thread local already has an active writer"}}}}'`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			svc, req, log := codexFixture(t, tc.reply)
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			result, err := backend.StreamTurn(svc, ctx, req, func(backend.TurnUpdate) error { return nil })
			if tc.rejected {
				r := result.Rejection
				if err != nil || r == nil || r.Code != "codex_active_writer" || r.Message != backend.WriterMessage || strings.Contains(r.Detail, "private") || strings.Contains(r.Detail, "thread local") {
					t.Fatalf("unexpected result %+v err=%v", r, err)
				}
			} else if result.Rejection != nil || err == nil {
				t.Fatalf("unconfirmed error marked as rejected %+v err=%v", result, err)
			}
			raw, err := os.ReadFile(log)
			if err != nil || strings.Count(string(raw), "\n") != 5 {
				t.Fatalf("unexpected retry %q %v", raw, err)
			}
		})
	}
}

func TestCodexDiagnosticsExposeOnlyExpectedFields(t *testing.T) {
	id := "00000000-0000-7000-8000-000000000000"
	detail := "thread " + id + " already has an active writer"
	err := backend.CodexFailure{Code: -32600, Message: "private " + detail + " private"}
	r := err.WriterRejection(id)
	if r == nil || r.Detail != detail {
		t.Fatalf("unexpected rejection %+v", r)
	}
	text := "Configured service tier `priority` is not advertised as supported for model `example` and will be omitted from requests."
	if got := backend.CodexTierWarning("private "+text+" private", "example"); got != text {
		t.Fatal(got)
	}
	if got := backend.CodexTierWarning(text, "other"); strings.Contains(got, "example") {
		t.Fatal(got)
	}
}

func TestCodexHistorySettingsAndDuration(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	path := testSessionLogPath(t, "codex", "fixture.jsonl")
	raw := `{"type":"session_meta","payload":{"id":"fixture","cwd":"/tmp/demo"}}
{"type":"event_msg","payload":{"type":"task_started","turn_id":"one"}}
{"type":"turn_context","payload":{"model":"fixture","effort":"high"}}
{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"你好"}]}}
{"type":"event_msg","payload":{"type":"user_message","message":"你好"}}
{"type":"event_msg","payload":{"type":"agent_message","message":"你好呀"}}
{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"你好呀"}]}}
{"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"total_tokens":512},"model_context_window":12000}}}
{"type":"event_msg","payload":{"type":"task_complete","turn_id":"one","duration_ms":8530}}
{"type":"event_msg","payload":{"type":"task_started","turn_id":"two"}}
{"type":"event_msg","payload":{"type":"task_complete","turn_id":"two","duration_ms":12000}}`
	for _, effort := range []string{"high", "medium"} {
		if effort == "medium" {
			raw += "\n" + `{"type":"event_msg","payload":{"type":"thread_settings_applied","thread_settings":{"model":"fixture","reasoning_effort":"medium"}}}`
		}
		if err := os.WriteFile(path, []byte(raw), 0600); err != nil {
			t.Fatal(err)
		}
		rec, ok := backend.ParseSessionPreview(strings.NewReader(raw), backend.SessionCandidate{Agent: "codex", Path: path})
		if !ok || rec.Model != "fixture" || rec.Effort != effort || rec.MessageCount != 2 {
			t.Fatal(rec)
		}
		svc := &backend.AppService{}
		detail, err := svc.SessionDetail(t.Context(), path, "codex")
		if err != nil {
			t.Fatal(err)
		}
		if detail.Effort != effort || detail.Usage == nil || *detail.Usage != (backend.TurnUsage{Tokens: 512, Window: 12000}) ||
			len(detail.Messages) != 2 || detail.Messages[1].Markdown != "你好呀" || detail.Messages[1].WorkedSeconds == nil || *detail.Messages[1].WorkedSeconds != 8 {
			t.Fatalf("%+v", detail)
		}
	}
}
