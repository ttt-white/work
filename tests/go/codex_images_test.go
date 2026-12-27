package backend_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestCodexImageFrameBoundaries(t *testing.T) {
	// No trailing bytes are required after the newline: the peer is waiting
	// for its next command. Exercise more than one 64 KiB read per data URL.
	in, out := io.Pipe()
	defer in.Close()
	defer out.Close()
	result := make(chan string, 1)
	go func() { s := bufio.NewScanner(backend.CodexImageStream(in, 0)); s.Scan(); result <- s.Text() }()
	data := "data:image/png;base64," + strings.Repeat("A", 180000)
	const text = `a "url":"data:image/png;base64,QUJD" in prose`
	line, _ := json.Marshal(backend.Frame{"text": text, "image_url": data, "url": data, "link": "https://example.invalid"})
	go func() { _, _ = out.Write(append(line, '\n')) }()
	select {
	case raw := <-result:
		var msg map[string]string
		if json.Unmarshal([]byte(raw), &msg) != nil || msg["text"] != text || msg["image_url"] != "" || msg["url"] != "" || msg["link"] != "https://example.invalid" {
			t.Fatalf("unexpected frame %d", len(raw))
		}
	case <-time.After(2 * time.Second):
		t.Fatal("waiting for bytes after a complete RPC")
	}
}

func TestNewCodexThreadResolvesProfileAlias(t *testing.T) {
	profile, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(t.TempDir(), "配置别名")
	if err := os.Symlink(profile, alias); err != nil {
		t.Skip(err)
	}
	t.Setenv("CODEX_HOME", alias)
	workspace := t.TempDir()
	journal := filepath.Join("sessions", "2026", "rollout-"+testCodexThread+".jsonl")
	// The first thread/start response arrives before any session files exist.
	thread, err := backend.NewCodexThread(testCodexThread, filepath.Join(profile, journal), workspace, workspace, false)
	if err != nil || thread.FilePath != filepath.Join(alias, journal) {
		t.Fatal(thread, err)
	}
	if _, err := backend.NewCodexThread(testCodexThread, filepath.Join(t.TempDir(), journal), workspace, workspace, false); err == nil {
		t.Fatal("accepted another profile")
	}
}

func TestCodexPictureHistory(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("CODEX_HOME", "")
	path := testSessionLogPath(t, "codex", "rollout-"+testCodexThread+".jsonl")
	picture := "data:image/png;base64," + base64.StdEncoding.EncodeToString(append(makeTestPNG(t, 8, 12), make([]byte, 4<<20)...))
	raw := `{"type":"session_meta","payload":{"id":"` + testCodexThread + `","cwd":"/tmp/example"}}
{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"查看图片"},{"type":"input_image","image_url":"` + picture + `"}]}}
{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","content":[{"type":"image","url":"` + picture + `"}]}}}
{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"收到"}]}}`
	rec, ok := backend.ParseSessionPreview(strings.NewReader(raw), backend.SessionCandidate{Path: path, Agent: "codex"})
	if !ok || rec.Title != "查看图片" || rec.Preview != "收到" || rec.MessageCount != 2 {
		t.Fatalf("bad preview %v %d", ok, rec.MessageCount)
	}
	if err := os.WriteFile(path, []byte(raw), 0600); err != nil {
		t.Fatal(err)
	}
	detail, err := (&backend.AppService{}).SessionDetail(t.Context(), path, "codex")
	if err != nil || len(detail.Messages) != 2 || len(detail.Messages[0].Images) != 1 || detail.Messages[0].Images[0] != picture || detail.Messages[1].Markdown != "收到" {
		t.Fatalf("incomplete detail len %d: %v", len(detail.Messages), err)
	}
}

func TestCodexInputAndPersistentHandle(t *testing.T) {
	svc, req, log := codexFixture(t, `echo '{"id":3,"result":{"turn":{"id":"t"}}}'
echo '{"method":"item/completed","params":{"threadId":"local","turnId":"t","item":{"id":"a","type":"agentMessage","text":"ok"}}}'
echo '{"method":"turn/completed","params":{"threadId":"local","turn":{"id":"t","status":"completed"}}}'`)
	req.Images = []backend.TurnImage{{Mime: "image/png", Data: base64.StdEncoding.EncodeToString(makeTestPNG(t, 4, 3))}}
	req.History = []backend.SessionMessagePreview{{Role: "user", Text: "previous"}, {Role: "assistant", Text: "earlier"}}
	req.Effort = "default"
	req.Fast = true
	m := &svc.Models.Models[0]
	m.Fast = true
	m.FastTier = "priority"
	m.DefaultEffort = "high"
	t.Setenv("WORK_TEST_SEED", "yes")
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	var updates []backend.TurnUpdate
	_, err := backend.StreamTurn(svc, ctx, req, func(update backend.TurnUpdate) error { updates = append(updates, update); return nil })
	if err != nil || len(updates) != 2 || updates[0].Resume == nil || updates[0].Resume.ThreadID != testCodexThread || updates[0].Resume.FilePath != os.Getenv("WORK_TEST_JOURNAL") || updates[1].Delta != "ok" {
		t.Fatalf("failed to bind native thread %v %v", updates, err)
	}
	raw, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	for _, part := range []string{"thread/start", "thread/inject_items", "turn/start", "previous", "earlier", `"type":"output_text"`, req.Prompt, `"effort":"high"`, `"serviceTier":"priority"`, `"type":"image"`, "data:image/png;base64," + req.Images[0].Data} {
		if bytes.Count(raw, []byte(part)) != 1 {
			t.Fatalf("missing or repeated input %s", part)
		}
	}
	req.Resume = updates[0].Resume
	if _, err := backend.CodexHistory(req); err == nil {
		t.Fatal("injected history into a resumed thread")
	}
	for _, pair := range []struct {
		cwd  string
		temp bool
		file string
	}{{req.Path, true, req.Resume.FilePath}, {t.TempDir(), false, req.Resume.FilePath}, {req.Path, false, log + ".jsonl"}} {
		if _, err := backend.NewCodexThread(testCodexThread, pair.file, pair.cwd, req.Path, pair.temp); err == nil {
			t.Fatal("accepted foreign or ephemeral thread")
		}
	}
}
func TestCodexRejectsInvalidImageWithoutFallback(t *testing.T) {
	svc, req, log := codexOpenFixture(t, `echo '{"id":2,"error":{"code":-32601,"message":"unsupported"}}'`)
	png := base64.StdEncoding.EncodeToString(makeTestPNG(t, 4, 3))
	for _, bad := range []backend.TurnImage{{Mime: "image/webp", Data: png}, {Mime: "image/svg+xml", Data: png}, {Mime: "image/png", Data: "not base64"}, {Mime: "image/png", Data: png + "\n"}} {
		req.Images = []backend.TurnImage{bad}
		if _, err := backend.CodexTurnInput(req, backend.Model{}); err == nil {
			t.Fatal("accepted invalid image")
		}
	}
	req.Images = []backend.TurnImage{{Mime: "image/png", Data: png}}
	if _, err := backend.CodexTurnInput(req, backend.Model{TextOnly: true}); err == nil {
		t.Fatal("text only accepted image")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	_, err := backend.RunTurn(svc, ctx, req, func(string) error { return nil }, nil)
	if err == nil || !strings.Contains(err.Error(), "图片") {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(log)
	if err != nil || bytes.Contains(raw, []byte(req.Prompt)) || bytes.Contains(raw, []byte("exec")) {
		t.Fatal("legacy fallback silently dropped image")
	}
}
