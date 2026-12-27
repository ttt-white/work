package orchestration

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func commandTool(t *testing.T, mode, input string) (string, string, int) {
	t.Helper()
	var out, failed bytes.Buffer
	code := CLI(t.Context(), []string{"orchestration", mode}, strings.NewReader(input), &out, &failed)
	return out.String(), failed.String(), code
}

func TestOrchestrationToolRejectsUnscopedAndFileInput(t *testing.T) {
	t.Setenv("WORK_ORCHESTRATION_PROFILE", t.TempDir())
	t.Setenv("WORK_ORCHESTRATION_CAPABILITY", "")
	for _, mode := range []string{"--tool", "--stdio"} {
		if out, failed, code := commandTool(t, mode, `{"args":["run-current"]}`); code == 0 || !strings.Contains(failed, "身份") || out != "" {
			t.Fatal(mode, out, failed, code)
		}
	}
	t.Setenv("WORK_ORCHESTRATION_CAPABILITY", "turn")
	for _, flag := range []string{"--from=someone", "--dispatch-capability", "--body-file", "--note-file=-", "--spec-file=private", "--resume", "--wait"} {
		if out, failed, code := commandTool(t, "--tool", fmt.Sprintf(`{"args":["send",%q]}`, flag)); code == 0 || !strings.Contains(failed, "不支持") || out != "" {
			t.Fatal(flag, out, failed, code)
		}
	}
	for _, body := range []string{`{"args":["run-current","--environment","remote"]}`, `{"args":["sh","-c","pwd"]}`, `{"args":["orchestration","--stdio"]}`, `{"args":[]}`, `{"args":"run-current"}`, strings.Repeat(" ", 512<<10) + "{}"} {
		if out, failed, code := commandTool(t, "--tool", body); code == 0 || strings.Contains(failed, "connection") || out != "" {
			t.Fatal(out, failed, code)
		}
	}
}

func TestOrchestrationToolsUseLocalCLI(t *testing.T) {
	root := t.TempDir()
	t.Setenv("WORK_ORCHESTRATION_PROFILE", root)
	t.Setenv("WORK_ORCHESTRATION_CAPABILITY", "test-identity")
	t.Setenv("WORK_ORCHESTRATION_TERMINAL", "")
	received := make(chan Command, 4)
	stop, err := Serve(t.Context(), root, func(_ context.Context, c Command) (json.RawMessage, error) {
		received <- c
		return json.RawMessage(`{"runId":"run_fixture"}`), nil
	})
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	body := `{"args":["run-current","--environment","local"]}`
	out, failed, code := commandTool(t, "--tool", body)
	if code != 0 || failed != "" || !strings.Contains(out, "run_fixture") {
		t.Fatal(code, out, failed)
	}
	lines := strings.Join([]string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":"list","method":"tools/list"}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"other"}}`,
		`{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"orchestration","arguments":{"args":["send","--from","another"]}}}`,
		`{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"orchestration","arguments":` + body + `}}`,
		`{"jsonrpc":"2.0","id":6,"method":"ping"}`,
	}, "\n")
	out, failed, code = commandTool(t, "--stdio", lines)
	rows := strings.Split(strings.TrimSpace(out), "\n")
	if failed != "" || code != 0 || len(rows) != 6 || strings.Contains(out, "test-identity") || strings.Contains(out, root) {
		t.Fatal(code, out, failed)
	}
	var list struct {
		ID     string
		Result struct{ Tools []struct{ Name string } }
	}
	if json.Unmarshal([]byte(rows[1]), &list) != nil || list.ID != "list" || len(list.Result.Tools) != 1 || list.Result.Tools[0].Name != "orchestration" {
		t.Fatal(out)
	}
	if !strings.Contains(rows[0], "2025-06-18") || !strings.Contains(rows[2], "-32602") || !strings.Contains(rows[3], `"isError":true`) || !strings.Contains(rows[4], "run_fixture") || !strings.Contains(rows[5], `"id":6`) {
		t.Fatal(out)
	}
	if len(received) != 2 {
		t.Fatal("expected only the two validated commands", len(received))
	}
	for range 2 {
		cmd := <-received
		if cmd.Name != "run-current" || cmd.Capability != "test-identity" || cmd.Terminal != "" || cmd.Args["environment"] != "local" || cmd.ID == "" {
			t.Fatal(cmd)
		}
	}
}

func TestOrchestrationGuideReferences(t *testing.T) {
	for _, name := range []string{"coordinator-loop", "parallel-start", "messaging-and-gates", "recovery-and-cleanup", "../orchestration", "missing"} {
		var out, failed bytes.Buffer
		code := CLI(t.Context(), []string{"skills", "get", "orchestration", "--reference", name}, strings.NewReader(""), &out, &failed)
		if name == "../orchestration" || name == "missing" {
			if code == 0 || out.Len() != 0 {
				t.Fatal(name, out.String())
			}
			continue
		}
		if code != 0 || !strings.HasPrefix(out.String(), "# ") || strings.Contains(strings.ToLower(out.String()), "orca") {
			t.Fatal(name, code, failed.String())
		}
	}
}
