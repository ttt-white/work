package backend_test

import (
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"

	"ttjl/work/internal/backend"
)

func TestTerminalHandoffLaunch(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("requires a POSIX pseudo-terminal")
	}
	svc, root := repository(t)
	bin := t.TempDir()
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	cases := []struct {
		agent, binary, model, effort string
		fast                         bool
		args                         []string
	}{
		{"pi", "pi", "demo/mock", "high", false, []string{"--model", "demo/mock", "--thinking", "high"}},
		{"claude", "claude", "sonnet", "high", true, []string{"--model", "sonnet", "--effort", "high", "--settings", `{"fastMode":true}`}},
		{"codex", "codex", "example", "low", true, []string{"-m", "example", "-c", `model_reasoning_effort="low"`, "-c", `service_tier="priority"`}},
		{"cursor", "cursor-agent", "claude-example", "extra-high", true, []string{"--model", "claude-example-thinking-xhigh-fast"}},
		{"cursor", "cursor-agent", "default", "", false, []string{"--model", "auto"}},
		{"opencode", "opencode", "demo/first", "medium", false, []string{"--model", "demo/first#medium"}},
		{"antigravity", "agy", "demo-low", "high", false, []string{"--model", "demo", "--effort", "high"}},
		{"antigravity", "agy", "demo:low", "low", false, []string{"--model", "demo:low"}},
	}
	for _, tc := range cases {
		writePickerFixture(t, filepath.Join(bin, tc.binary), "#!/bin/sh\nread -r line\n")
		svc.Models.Models = []backend.Model{{Agent: tc.agent, Value: tc.model, Efforts: []string{tc.effort}, Fast: tc.fast, FastTier: "priority"}}
		req := backend.TerminalStartRequest{Agent: tc.agent, WorkspacePath: root, Model: tc.model, Handoff: &backend.TerminalHandoffOptions{Effort: tc.effort, Fast: tc.fast}}
		result, err := svc.TerminalStart(t.Context(), req)
		if err != nil {
			t.Fatalf("%s: %v", tc.agent, err)
		}
		svc.Terminals.Mu.Lock()
		session := svc.Terminals.Sessions[result.ID]
		svc.Terminals.Mu.Unlock()
		if session == nil || session.Cmd.Path != filepath.Join(bin, tc.binary) || !slices.Equal(session.Cmd.Args[1:], tc.args) {
			t.Fatalf("%s wrong command: %s", tc.agent, result.Command)
		}
		if err := svc.TerminalClose(t.Context(), result.ID); err != nil {
			t.Fatal(err)
		}
	}
}

func TestTerminalHandoffGuards(t *testing.T) {
	svc, root := repository(t)
	svc.Models.Models = []backend.Model{{Agent: "pi", Value: "demo"}}
	for _, change := range []func(*backend.TerminalStartRequest){
		func(r *backend.TerminalStartRequest) { r.Agent = "other" },
		func(r *backend.TerminalStartRequest) { r.Command = "echo unexpected" },
		func(r *backend.TerminalStartRequest) { r.SessionID = "existing" },
		func(r *backend.TerminalStartRequest) { r.WorkspacePath = t.TempDir() },
		func(r *backend.TerminalStartRequest) { r.Model = "missing" },
		func(r *backend.TerminalStartRequest) { r.Handoff.Effort = "unsupported" },
		func(r *backend.TerminalStartRequest) { r.Handoff.Fast = true },
	} {
		req := backend.TerminalStartRequest{Agent: "pi", WorkspacePath: root, Model: "demo", Handoff: &backend.TerminalHandoffOptions{}}
		change(&req)
		if result, err := svc.TerminalStart(t.Context(), req); err == nil {
			_ = svc.TerminalClose(t.Context(), result.ID)
			t.Fatalf("unexpected launch: %#v", req)
		}
	}
}
