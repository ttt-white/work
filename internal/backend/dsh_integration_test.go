package backend

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// WORK_TEST_DSH_CLI=1 go test ./internal/backend -run '^TestDshInstalledCLI$' -v
// Uses the installed npm CLI with private profile/history directories; no login
// or remote provider request is made; message streaming uses a loopback fixture.
func TestDshInstalledCLI(t *testing.T) {
	if os.Getenv("WORK_TEST_DSH_CLI") != "1" {
		t.Skip("set WORK_TEST_DSH_CLI=1 to verify the installed DeepSeek Harness")
	}
	root := t.TempDir()
	profile := filepath.Join(root, "dsh")
	t.Setenv("DSH_HOME", profile)
	ctx, stop := context.WithTimeout(t.Context(), 60*time.Second)
	defer stop()
	t.Run("inventory", func(t *testing.T) {
		row := readCLI(ctx, "dsh", root)
		if row.Path == "" || row.Version == "" {
			t.Fatalf("installed launcher was not detected: %+v", row)
		}
		t.Logf("detected %s (%s)", row.Path, row.Version)
	})
	t.Run("model-discovery", func(t *testing.T) {
		models := ListACPModels(ctx, "dsh", root)
		if len(models) == 0 {
			t.Fatal("the model picker cannot discover the installed DSH models")
		}
		for _, name := range []string{"sessions", "storages"} {
			if _, err := os.Stat(filepath.Join(profile, name)); !os.IsNotExist(err) {
				t.Fatalf("model discovery touched persistent %s: %v", name, err)
			}
		}
		t.Logf("discovered %d model(s) before the first chat, without persistent history", len(models))
	})
	t.Run("ACP", func(t *testing.T) {
		var ref *AgentSessionRef
		for _, mode := range []string{permissionAsk, permissionFull} {
			func() {
				c, err := startACP(ctx, "dsh", root, false, mode)
				if err != nil {
					t.Fatal(mode, err)
				}
				defer c.close()
				c.resume = ref
				if err := c.open(ctx, root, ""); err != nil {
					t.Fatal(mode, err)
				}
				choices, current := c.session.modelList()
				if len(choices) == 0 || current == "" {
					t.Fatal("session did not advertise selectable models")
				}
				ref = &AgentSessionRef{Agent: "dsh", ID: c.session.SessionID, Workspace: root, Profile: profile}
				if err := c.request(ctx, "session/close", Frame{"sessionId": ref.ID}, nil); err != nil {
					t.Fatal(err)
				}
				t.Logf("%s: initialized, %d model(s), session opened and closed", mode, len(choices))
			}()
		}
	})
	t.Run("messages", func(t *testing.T) {
		var requests atomic.Int32
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost || r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer work-local-fixture" {
				t.Error("unexpected provider request", r.Method, r.URL.Path)
				http.Error(w, "unexpected request", http.StatusBadRequest)
				return
			}
			body, _ := io.ReadAll(io.LimitReader(r.Body, 1<<20))
			if !strings.Contains(string(body), "work-validation-prompt") {
				t.Error("provider did not receive the Work prompt")
			}
			requests.Add(1)
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"id\":\"work-check\",\"object\":\"chat.completion.chunk\",\"model\":\"work-test\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"WORK_DSH_OK\"},\"finish_reason\":null}]}\n\n")
			fmt.Fprint(w, "data: {\"id\":\"work-check\",\"object\":\"chat.completion.chunk\",\"model\":\"work-test\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}],\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":3,\"total_tokens\":8}}\n\ndata: [DONE]\n\n")
		}))
		defer server.Close()
		t.Setenv("WORK_DSH_TEST_API_KEY", "work-local-fixture")
		patch := []Frame{
			{"insert": []Frame{{"id": "work-test-provider", "name": "@deepseek-ai/dsh-llm-pi-ai/provider", "config": Frame{
				"provider": "work-validation", "api": "openai-completions", "baseURL": server.URL + "/v1",
				"apiKeyEnv": "WORK_DSH_TEST_API_KEY", "defaultMaxTokens": 128,
				"retryPolicy": Frame{"mode": "normal", "maxRetries": 0},
				"models":      []Frame{{"id": "work-test", "contextWindow": 4096}},
			}}}},
			{"id": "acp", "config": Frame{"provider": "work-validation", "model": "work-test"}},
		}
		raw, err := json.Marshal(patch)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(profile, "cordis.patch.yml"), raw, 0600); err != nil {
			t.Fatal(err)
		}
		var ref *AgentSessionRef
		chat := context.WithValue(ctx, approvalSinkKey{}, approvalSink{send: func(update TurnUpdate) error {
			if update.Session != nil {
				if ref != nil && ref.ID != update.Session.ID {
					t.Error("continuation created a different session")
				}
				ref = update.Session
			}
			return nil
		}})
		for _, mode := range []string{permissionAsk, permissionFull} {
			var answer strings.Builder
			usage := &TurnUsage{}
			req := TurnRequest{Agent: "dsh", Path: root, Model: "work-validation/work-test", PermissionMode: mode, Prompt: "work-validation-prompt", AgentSession: ref}
			err := acpTurn(chat, req, func(text string) error { answer.WriteString(text); return nil }, usage, nil, "")
			if err != nil || answer.String() != "WORK_DSH_OK" || ref == nil {
				t.Fatalf("%s message failed: err=%v, answer=%q, session=%v", mode, err, answer.String(), ref != nil)
			}
			t.Logf("%s: Work received the streamed reply through the installed DSH", mode)
		}
		if requests.Load() != 2 {
			t.Fatal("unexpected number of model requests", requests.Load())
		}
	})
}

// Explicitly opt in: this runs the Settings npm installer against the local
// machine's global prefix, just like clicking Install in Work.
func TestDshNpmInstallation(t *testing.T) {
	if os.Getenv("WORK_TEST_DSH_INSTALL") != "1" {
		t.Skip("set WORK_TEST_DSH_INSTALL=1 to run the real global npm installation")
	}
	s := &AppService{}
	ctx, stop := context.WithTimeout(t.Context(), 60*time.Second)
	defer stop()
	status, err := s.InstallAgentCLI(ctx, "dsh", "npm")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.cliInstall.session.closePTY() })
	ticker := time.NewTicker(50 * time.Millisecond)
	defer ticker.Stop()
	for status.Phase == "installing" || status.Phase == "checking" {
		select {
		case <-ctx.Done():
			t.Fatal("npm installation timed out")
		case <-ticker.C:
		}
		status, err = s.GetAgentCLIInstallation(ctx, status.ID)
		if err != nil {
			t.Fatal(err)
		}
	}
	if status.Phase != "succeeded" || status.CLI == nil || status.CLI.Version == "" {
		t.Fatalf("npm installation did not pass Work's completion check: %+v", status)
	}
	t.Logf("Settings installer succeeded: %s (%s)", status.CLI.Path, status.CLI.Version)
}

// Read the local user's provider configuration through the isolated discovery
// path. No prompt, login, credential copy, or persistent session is involved.
func TestDshConfiguredModelDiscovery(t *testing.T) {
	if os.Getenv("WORK_TEST_DSH_USER_MODELS") != "1" {
		t.Skip("set WORK_TEST_DSH_USER_MODELS=1 to inspect configured model names")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithTimeout(t.Context(), 20*time.Second)
	defer stop()
	models := ListACPModels(ctx, "dsh", home)
	if len(models) == 0 {
		t.Fatal("the configured DSH returned no models")
	}
	for _, model := range models {
		t.Logf("%s: %s (reasoning: %v)", model.Label, model.Value, model.Efforts)
	}
}

// Explicitly opted-in live check: sends one fixed prompt to the selected model,
// with an empty temporary workspace and disposable ACP history.
func TestDshConfiguredProvider(t *testing.T) {
	if os.Getenv("WORK_TEST_DSH_PROVIDER") != "1" {
		t.Skip("set WORK_TEST_DSH_PROVIDER=1 and WORK_TEST_DSH_MODEL for a live provider check")
	}
	model := os.Getenv("WORK_TEST_DSH_MODEL")
	if model == "" {
		t.Fatal("WORK_TEST_DSH_MODEL must identify the provider and model")
	}
	ctx, stop := context.WithTimeout(t.Context(), 60*time.Second)
	defer stop()
	root := t.TempDir()
	c, err := startACP(ctx, "dsh", root, true, "")
	if err != nil {
		t.Fatal(err)
	}
	defer c.close()
	if err := c.open(ctx, root, "Do not use tools. This is a fixed connectivity check."); err != nil {
		t.Fatal(err)
	}
	if err := c.configure(ctx, TurnRequest{Agent: "dsh", Model: model, Effort: os.Getenv("WORK_TEST_DSH_EFFORT"), PermissionMode: permissionAsk}); err != nil {
		t.Fatal(err)
	}
	_, current := c.session.modelList()
	if current != model {
		t.Fatal("ACP did not select the requested provider model")
	}
	var reply strings.Builder
	c.emit = func(update acpUpdate) error {
		if update.SessionUpdate == "agent_message_chunk" {
			var content acpText
			if json.Unmarshal(update.Content, &content) == nil && content.Type == "text" {
				reply.WriteString(content.Text)
			}
		}
		return nil
	}
	var result struct{ StopReason string }
	if err := c.request(ctx, "session/prompt", Frame{"sessionId": c.session.SessionID, "prompt": []Frame{{"type": "text", "text": "Reply with exactly WORK_DSH_OK. Do not call any tools."}}}, &result); err != nil {
		t.Fatal(err)
	}
	if result.StopReason != "end_turn" || !strings.Contains(reply.String(), "WORK_DSH_OK") {
		t.Fatal("provider did not complete the fixed connectivity check")
	}
	t.Log("selected provider returned WORK_DSH_OK through the installed DSH ACP stream")
}
