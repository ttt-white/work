package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo/plugins/sqlite"
	"github.com/klauspost/compress/zstd"
)

func usageTestService(t *testing.T) *AppService {
	t.Helper()
	return &AppService{Projects: &ProjectStore{File: filepath.Join(t.TempDir(), "projects.json")}}
}
func usageTestRow(t *testing.T, agent, raw string, state *usageParseState) usageReceipt {
	t.Helper()
	var row map[string]any
	if err := json.Unmarshal([]byte(raw), &row); err != nil {
		t.Fatal(err)
	}
	r, ok := parseUsageRow(agent, row, state)
	if !ok {
		t.Fatalf("no receipt for %s", agent)
	}
	return r
}
func TestUsageParsersAndCacheAccounting(t *testing.T) {
	cases := []struct {
		agent, raw                                string
		total, input, prompt, output, read, write int64
	}{
		{"pi", `{"type":"message","id":"e","timestamp":"2026-12-01T12:00:00Z","message":{"role":"assistant","model":"m","responseId":"r","usage":{"input":10,"output":5,"cacheRead":20,"cacheWrite":3,"totalTokens":38}}}`, 38, 10, 33, 5, 20, 3},
		{"claude", `{"type":"assistant","sessionId":"s","message":{"id":"msg_1","model":"m","usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":20,"cache_creation_input_tokens":3}}}`, 38, 10, 33, 5, 20, 3},
		{"dsh", `{"type":"assistant/message","seq":1,"time":1796126400000,"data":{"message":{"source":{"model":"m"}},"usage":{"inputTokens":10,"outputTokens":5,"cacheReadTokens":20,"cacheWriteTokens":3,"reasoningTokens":4}}}`, 38, 10, 33, 5, 20, 3},
		{"opencode", `{"id":"msg_1","sessionID":"s","role":"assistant","modelID":"m","time":{"created":1796126400000},"tokens":{"input":10,"output":5,"reasoning":4,"cache":{"read":20,"write":3}}}`, 38, 10, 33, 5, 20, 3},
		{"gemini", `{"type":"gemini","id":"g1","model":"m","tokens":{"input":33,"output":3,"thoughts":2,"cached":20,"total":38}}`, 38, 13, 33, 5, 20, 0},
	}
	for _, tc := range cases {
		t.Run(tc.agent, func(t *testing.T) {
			r := usageTestRow(t, tc.agent, tc.raw, &usageParseState{Session: "s"})
			if r.Total != tc.total || r.Input != tc.input || r.Prompt != tc.prompt || r.Output != tc.output || r.CacheRead != tc.read || r.CacheWrite != tc.write {
				t.Fatalf("wrong normalization: %+v", r)
			}
			totals := emptyUsageTotals()
			totals.add(r)
			if totals.CacheHitRate < 60 || totals.CacheHitRate > 61 {
				t.Fatal(totals.CacheHitRate)
			}
		})
	}
	r := usageTestRow(t, "claude", `{"type":"assistant","message":{"id":"missing-cache","usage":{"input_tokens":4,"output_tokens":2}}}`, &usageParseState{})
	totals := emptyUsageTotals()
	totals.add(r)
	if totals.Known["cacheRead"] != 0 || totals.Known["total"] != 0 || totals.CacheHitRate != -1 {
		t.Fatalf("invented counts: %+v", totals)
	}
}
func TestUsageCodexHistoryAndLiveDeduplicate(t *testing.T) {
	s := usageTestService(t)
	ctx, done := s.meter(t.Context(), TurnRequest{Agent: "codex", Model: "m", Path: "/work"}, nil)
	state := usageParseState{Session: "thread", Turn: "turn", Model: "m", Project: "/work"}
	raw := `{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":125},"last_token_usage":{"input_tokens":100,"cached_input_tokens":80,"output_tokens":25,"reasoning_output_tokens":5,"total_tokens":125}},"latest_token_usage_record":{"response_id":"r"}}}`
	imported := usageTestRow(t, "codex", raw, &state)
	imported.Imported = true
	var event codexEvent
	a, b, c := 100, 25, 80
	event.ThreadID = "thread"
	event.TurnID = "turn"
	event.TokenUsage.Total.TotalTokens = 125
	event.TokenUsage.Last.TotalTokens = 125
	event.TokenUsage.Last.InputTokens = &a
	event.TokenUsage.Last.OutputTokens = &b
	event.TokenUsage.Last.CachedInputTokens = &c
	captureCodexUsage(ctx, "m", event)
	captureCodexUsage(ctx, "m", event)
	done()
	done()
	if err := s.saveUsageReceipts(t.Context(), "history", []usageReceipt{imported, imported}, true, nil); err != nil {
		t.Fatal(err)
	}
	rows, _, err := s.readUsageReceipts(t.Context())
	if err != nil || len(rows) != 1 || rows[0].Total != 125 || rows[0].Requests != 1 || rows[0].Origin != "work" || !rows[0].Imported {
		t.Fatalf("dedup: %+v %v", rows, err)
	}
	snapshot, err := s.ReadUsageStats(t.Context(), UsageQuery{Period: "all"})
	if err != nil || snapshot.Legacy.Records != 0 || snapshot.Totals.Total != 125 {
		t.Fatalf("legacy linkage: %+v %v", snapshot, err)
	}
	// A reset in a different turn is a new request; an unchanged watermark is not.
	var decoded map[string]any
	_ = json.Unmarshal([]byte(raw), &decoded)
	if _, ok := parseUsageRow("codex", decoded, &state); ok {
		t.Fatal("duplicate watermark")
	}
	state.Turn = "next"
	decoded["payload"].(map[string]any)["info"].(map[string]any)["total_token_usage"].(map[string]any)["total_tokens"] = float64(50)
	if r, ok := parseUsageRow("codex", decoded, &state); !ok || r.Key == imported.Key {
		t.Fatal("reset request lost")
	}
}
func TestUsageIncrementalRewriteArchiveAndPartialLines(t *testing.T) {
	s := usageTestService(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "a.jsonl")
	header := "{\"type\":\"session\",\"id\":\"s\",\"cwd\":\"/work\"}\n"
	entry := func(id string) string {
		return `{"type":"message","id":"` + id + `","message":{"role":"assistant","model":"m","responseId":"` + id + `","usage":{"input":10,"output":5,"cacheRead":0,"cacheWrite":0,"totalTokens":15}}}` + "\n"
	}
	write := func(content string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	importFile := func() {
		t.Helper()
		old, err := s.usageFileCursor(t.Context(), path)
		if err != nil {
			t.Fatal(err)
		}
		if err := s.importUsageFile(t.Context(), "pi", path, old, nil); err != nil {
			t.Fatal(err)
		}
	}
	count := func(want int) {
		t.Helper()
		rows, _, err := s.readUsageReceipts(t.Context())
		if err != nil || len(rows) != want {
			t.Fatalf("receipts=%d want=%d err=%v", len(rows), want, err)
		}
	}
	second := entry("r2")
	write(header + entry("r1") + second[:24])
	importFile()
	count(1)
	write(header + entry("r1") + second)
	importFile()
	count(2)
	importFile()
	count(2)
	archive := filepath.Join(dir, "archive.jsonl")
	if err := os.Rename(path, archive); err != nil {
		t.Fatal(err)
	}
	if err := s.importUsageFile(t.Context(), "pi", archive, usageCursor{}, nil); err != nil {
		t.Fatal(err)
	}
	count(2)
	if err := os.Remove(archive); err != nil {
		t.Fatal(err)
	}
	count(2)
	// Rewrite replaces only the rewritten file's receipts, preserving the archive.
	write(header + entry("r3"))
	importFile()
	count(3)
	write(header)
	importFile()
	count(2)
	// Complete JSON without a trailing newline is consumed once.
	state := usageParseState{}
	raw := strings.TrimSuffix(entry("tail"), "\n")
	rows, offset, err := parseUsageLines(t.Context(), strings.NewReader(raw), "pi", &state, 0)
	if err != nil || len(rows) != 1 || offset != int64(len(raw)) {
		t.Fatal(rows, offset, err)
	}
}
func TestUsageCompressedDSHAndSourceCoverage(t *testing.T) {
	s := usageTestService(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "events.jsonl.zstd")
	data := `{"type":"session","id":"s","cwd":"/dsh"}
{"type":"assistant/message","seq":4,"time":"2026-12-01T12:00:00Z","data":{"usage":{"inputTokens":10,"outputTokens":5,"cacheReadTokens":20,"cacheWriteTokens":3}}}
`
	encoder, _ := zstd.NewWriter(nil)
	compressed := encoder.EncodeAll([]byte(data), nil)
	encoder.Close()
	if err := os.WriteFile(path, compressed, 0600); err != nil {
		t.Fatal(err)
	}

	if err := s.scanUsageSources(t.Context(), []usageRoot{{"dsh", dir}}); err != nil {
		t.Fatal(err)
	}
	rows, sources, err := s.readUsageReceipts(t.Context())
	if err != nil || len(rows) != 1 || rows[0].Prompt != 33 || rows[0].Origin != "local" {
		t.Fatal(rows, err)
	}
	for _, source := range sources {
		if source.Agent == "dsh" && (source.Status != "ready" || source.Records != 1) {
			t.Fatal(source)
		}
	}
	if err := s.scanUsageSources(t.Context(), []usageRoot{{"dsh", dir}}); err != nil {
		t.Fatal(err)
	}
	rows, _, _ = s.readUsageReceipts(t.Context())
	if len(rows) != 1 {
		t.Fatal("compressed reimport duplicated")
	}
}
func TestUsageReadOnlyOpenCodeDatabase(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "opencode.db")
	db, err := sqlite.Open(ctx, path, sqlite.OpenOptions{})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, sql := range []string{"CREATE TABLE session(id TEXT,directory TEXT)", "CREATE TABLE message(id TEXT,session_id TEXT,time_created INTEGER,data TEXT)", "INSERT INTO session VALUES('s','/repo')"} {
		if _, err := db.Execute(ctx, sql); err != nil {
			t.Fatal(err)
		}
	}
	message := `{"role":"assistant","modelID":"m","tokens":{"input":10,"output":5,"reasoning":4,"cache":{"read":0,"write":0}}}`
	if _, err := db.Execute(ctx, "INSERT INTO message VALUES(?,?,?,?)", "msg", "s", int64(1796126400000), message); err != nil {
		t.Fatal(err)
	}
	rows, err := readUsageDatabase(ctx, "opencode", path)
	if err != nil || len(rows) != 1 || rows[0].Total != 15 || rows[0].Project != "/repo" {
		t.Fatal(rows, err)
	}
	if _, err := readUsageDatabase(ctx, "dsh", path); err == nil {
		t.Fatal("unknown schema accepted")
	}
	// Updating only the WAL must still be seen on a second import.
	s := usageTestService(t)
	if err := s.importUsageFile(ctx, "opencode", path, usageCursor{}, nil); err != nil {
		t.Fatal(err)
	}
	cursor, _ := s.usageFileCursor(ctx, path)
	if _, err := db.Execute(ctx, "INSERT INTO message VALUES(?,?,?,?)", "msg2", "s", int64(1796126500000), message); err != nil {
		t.Fatal(err)
	}
	if err := s.importUsageFile(ctx, "opencode", path, cursor, nil); err != nil {
		t.Fatal(err)
	}
	imported, _, err := s.readUsageReceipts(ctx)
	if err != nil || len(imported) != 2 {
		t.Fatal(imported, err)
	}
}
func TestUsageDatesFiltersUnknownAndLegacy(t *testing.T) {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 3, 9, 12, 0, 0, 0, loc)
	start, end, err := usageQueryRange(UsageQuery{Period: "7"}, now)
	if err != nil || end.Sub(start) != 167*time.Hour {
		t.Fatal(start, end, err)
	}
	if _, _, err := usageQueryRange(UsageQuery{Period: "custom", Start: "2026-03-10", End: "2026-03-09"}, now); err == nil {
		t.Fatal("inverted range")
	}
	if _, _, err := usageQueryRange(UsageQuery{Period: "custom", Start: "bad", End: "2026-03-09"}, now); err == nil {
		t.Fatal("invalid range")
	}
	r := newUsageReceipt("pi", usageParseState{Model: "m", Project: "/a"}, now.UnixMilli())
	r.Total = 30
	r.Prompt = 20
	r.CacheRead = 10
	r.Output = 10
	r2 := r
	r2.Agent = "claude"
	r2.At = start.UnixMilli() - 1
	r3 := r
	r3.At = 0
	r3.Requests = -1
	r3.CacheRead = -1
	snapshot, err := buildUsageSnapshot([]usageReceipt{r, r2, r3}, nil, UsageQuery{Period: "7", Agent: "pi", Group: "model"}, now)
	if err != nil || snapshot.Totals.Records != 1 || len(snapshot.Series) != 7 || snapshot.Groups[0].Key != "m" || snapshot.Totals.CacheHitRate != 50 || snapshot.Undated != 1 {
		t.Fatalf("snapshot %+v %v", snapshot, err)
	}
	snapshot, err = buildUsageSnapshot([]usageReceipt{r, r3}, nil, UsageQuery{Period: "all", Group: "source"}, now)
	if err != nil || snapshot.Totals.Known["requests"] != 1 || snapshot.Totals.Records != 2 || snapshot.Totals.CacheRecords != 1 || snapshot.Totals.Requests != 1 {
		t.Fatal(snapshot, err)
	}
	s := usageTestService(t)
	s.recordUsage([]UsageRecord{{ID: "old", At: now.UnixMilli(), Agent: "pi", Total: 99, Input: 40, Output: 20, Cache: 39}})
	snapshot, err = s.ReadUsageStats(t.Context(), UsageQuery{Period: "all"})
	if err != nil || snapshot.Totals.Records != 0 || snapshot.Legacy.Total != 99 || snapshot.Legacy.Known["requests"] != 0 {
		t.Fatal(snapshot, err)
	}
}
func TestUsageClaudeBlocksCaptureAndSafePersistence(t *testing.T) {
	s := usageTestService(t)
	ctx, done := s.meter(t.Context(), TurnRequest{Agent: "claude", Model: "alias", Path: "/work", Prompt: "PRIVATE_MESSAGE"}, nil)
	for _, output := range []float64{2, 5, 5} {
		row := map[string]any{"type": "assistant", "session_id": "s", "message": map[string]any{"id": "msg", "model": "actual", "content": "PRIVATE_MESSAGE", "usage": map[string]any{"input_tokens": float64(10), "output_tokens": output, "cache_read_input_tokens": float64(20), "cache_creation_input_tokens": float64(0)}}}
		captureUsageFrame(ctx, row)
	}
	n := 10
	captureUsage(ctx, "alias", 35, &n, &n, &n, false)
	done()
	snapshot, err := s.ReadUsageStats(t.Context(), UsageQuery{Period: "all"})
	if err != nil || snapshot.Totals.Total != 35 || snapshot.Totals.Requests != 1 || snapshot.Legacy.Records != 0 {
		t.Fatalf("%+v %v", snapshot, err)
	}
	rows, _, _ := s.readUsageReceipts(t.Context())
	if len(rows) != 1 {
		t.Fatal(rows)
	}
	encoded, _ := json.Marshal(rows)
	if bytes.Contains(encoded, []byte("PRIVATE_MESSAGE")) {
		t.Fatal("conversation content retained")
	}
}
func TestUsageConcurrentSavesAndCancelledImport(t *testing.T) {
	s := usageTestService(t)
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Go(func() {
			r := newUsageReceipt("pi", usageParseState{}, time.Now().UnixMilli())
			r.Key = string(rune('a' + i))
			r.Total = 1
			if err := s.saveUsageReceipts(t.Context(), "work", []usageReceipt{r}, false, nil); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	rows, _, err := s.readUsageReceipts(t.Context())
	if err != nil || len(rows) != 8 {
		t.Fatal(len(rows), err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, _, err := parseUsageLines(ctx, strings.NewReader("{}\n"), "pi", &usageParseState{}, 0); err == nil {
		t.Fatal("cancellation ignored")
	}
}

func TestUsageWorkSummaryReconciliationAndResumedOrigin(t *testing.T) {
	s := usageTestService(t)
	aggregate := newUsageReceipt("dsh", usageParseState{Session: "resumed", Model: "m", Project: "/repo"}, 200)
	aggregate.Key = "work-summary"
	aggregate.Origin = "work"
	aggregate.Total = 30
	aggregate.Requests = -1
	aggregate.Summary = true
	aggregate.Started = 100
	aggregate.Legacy = "ledger"
	if err := s.saveUsageReceipts(t.Context(), "work", []usageReceipt{aggregate}, true, nil); err != nil {
		t.Fatal(err)
	}
	snapshot, err := s.ReadUsageStats(t.Context(), UsageQuery{Period: "all"})
	if err != nil || snapshot.Totals.Total != 30 || snapshot.Totals.Known["requests"] != 0 {
		t.Fatal(snapshot, err)
	}
	// The pre-existing CLI request is outside the Work interval and stays local.
	prior := aggregate
	prior.Key = "earlier"
	prior.At = 50
	prior.Origin = "local"
	prior.Total = 20
	prior.Requests = 1
	prior.Imported = true
	prior.Summary = false
	prior.Legacy = ""
	native := prior
	native.Key = "native"
	native.At = 150
	native.Total = 30
	if err := s.saveUsageReceipts(t.Context(), "history", []usageReceipt{prior, native}, true, nil); err != nil {
		t.Fatal(err)
	}
	snapshot, err = s.ReadUsageStats(t.Context(), UsageQuery{Period: "all"})
	if err != nil || snapshot.Totals.Total != 50 || snapshot.Totals.Requests != 2 || snapshot.Legacy.Records != 0 {
		t.Fatalf("reconcile: %+v %v", snapshot, err)
	}
	work, err := s.ReadUsageStats(t.Context(), UsageQuery{Period: "all", Source: "work"})
	if err != nil || work.Totals.Total != 30 || work.Totals.Requests != 1 {
		t.Fatalf("Work attribution: %+v %v", work, err)
	}
	local, err := s.ReadUsageStats(t.Context(), UsageQuery{Period: "all", Source: "local"})
	if err != nil || local.Totals.Total != 20 {
		t.Fatalf("CLI attribution: %+v %v", local, err)
	}
	// Partial native coverage must never be added to the same Work aggregate.
	native.Total = 15
	if err := s.saveUsageReceipts(t.Context(), "history", []usageReceipt{prior, native}, true, nil); err != nil {
		t.Fatal(err)
	}
	snapshot, err = s.ReadUsageStats(t.Context(), UsageQuery{Period: "all"})
	if err != nil || snapshot.Totals.Total != 35 || snapshot.Legacy.Total != 30 {
		t.Fatalf("partial overlap: %+v %v", snapshot, err)
	}
}

func TestUsageQueryCacheInvalidation(t *testing.T) {
	s := usageTestService(t)
	ctx := t.Context()
	r := newUsageReceipt("pi", usageParseState{Model: "m"}, time.Now().UnixMilli())
	r.Key = "a"
	r.Total = 10
	if err := s.saveUsageReceipts(ctx, "history", []usageReceipt{r}, true, nil); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		snapshot, err := s.ReadUsageStats(ctx, UsageQuery{Period: "all"})
		if err != nil || snapshot.Totals.Total != 10 {
			t.Fatal(snapshot, err)
		}
	}
	r.Key = "b"
	if err := s.saveUsageReceipts(ctx, "history", []usageReceipt{r}, false, nil); err != nil {
		t.Fatal(err)
	}
	snapshot, err := s.ReadUsageStats(ctx, UsageQuery{Period: "all"})
	if err != nil || snapshot.Totals.Total != 20 {
		t.Fatal(snapshot, err)
	}
	if err := s.saveUsageSources(ctx, []UsageSource{{Agent: "pi", Status: "ready"}}); err != nil {
		t.Fatal(err)
	}
	snapshot, err = s.ReadUsageStats(ctx, UsageQuery{Period: "all"})
	if err != nil || len(snapshot.Sources) != 1 || snapshot.Sources[0].Status != "ready" {
		t.Fatal(snapshot, err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := s.ReadUsageStats(cancelled, UsageQuery{Period: "all"}); err == nil {
		t.Fatal("cached query ignored cancellation")
	}
}

func BenchmarkUsageStatsGrouping(b *testing.B) {
	s := &AppService{Projects: &ProjectStore{File: filepath.Join(b.TempDir(), "projects.json")}}
	for i := range 20000 {
		r := newUsageReceipt("pi", usageParseState{Model: "m", Project: strconv.Itoa(i % 40)}, time.Now().UnixMilli())
		r.Key = strconv.Itoa(i)
		r.Total = 1000
		r.Prompt = 900
		r.CacheRead = 800
		r.Output = 100
		s.usage.cachedReceipts = append(s.usage.cachedReceipts, r)
	}
	s.usage.cached = true
	b.ResetTimer()
	for range b.N {
		if _, err := s.ReadUsageStats(b.Context(), UsageQuery{Period: "7", Group: "project"}); err != nil {
			b.Fatal(err)
		}
	}
}
