package backend

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func TestUsageLedgerConcurrent(t *testing.T) {
	dir := t.TempDir()
	s := &AppService{Projects: &ProjectStore{File: filepath.Join(dir, "projects.json")}}
	if err := s.SetUsagePolicy(0, "m", UsagePrice{1, 2, 3}, "/a", 1); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := range 12 {
		wg.Go(func() {
			req := TurnRequest{Path: fmt.Sprint(i), Agent: "pi", TabID: fmt.Sprint(i), Model: "m", Prompt: "PRIVATE_MESSAGE"}
			ctx, done := s.meter(t.Context(), req, nil)
			n := 10
			captureUsage(ctx, "m", 30, &n, &n, &n, false)
			captureUsage(ctx, "m", 30, &n, &n, &n, false)
			done()
			done()
		})
	}
	wg.Wait()
	if err := s.SetUsagePolicy(1, "m", UsagePrice{4, 5, 6}, "/a", 1); err != nil {
		t.Fatal(err)
	}
	if err := s.SetUsagePolicy(1, "m", UsagePrice{}, "/a", 1); err == nil {
		t.Fatal("stale edit")
	}
	_, done := s.meter(t.Context(), TurnRequest{Model: "m"}, nil)
	done()
	l, err := s.ReadUsage()
	if err != nil || len(l.Records) != 13 {
		t.Fatal(err, len(l.Records))
	}
	for _, r := range l.Records[:12] {
		if r.Total != 30 || r.Task != r.Project || r.Price.Input != 1 {
			t.Fatal(r)
		}
	}
	if l.Records[12].Total != -1 || l.Records[12].Price.Input != 4 {
		t.Fatal("price or unknown")
	}
	b, _ := os.ReadFile(filepath.Join(dir, "usage-v1.json"))
	if bytes.Contains(b, []byte("PRIVATE_MESSAGE")) {
		t.Fatal("content retained")
	}
}

func TestUsageCodexWatermark(t *testing.T) {
	s := &AppService{}
	ctx, _ := s.meter(t.Context(), TurnRequest{}, nil)
	var e codexEvent
	a, b, c := 20, 5, 10
	e.TokenUsage.Last.InputTokens = &a
	e.TokenUsage.Last.OutputTokens = &b
	e.TokenUsage.Last.CachedInputTokens = &c
	e.TokenUsage.Last.TotalTokens = 25
	for _, v := range []int{200, 200, 225, 200} {
		e.TokenUsage.Total.TotalTokens = v
		captureCodexUsage(ctx, "x", e)
	}
	if r := ctx.Value(usageKey{}).(*usageCapture).byModel["x"]; r.Total != 50 || r.Cache != 20 || r.Input != 20 || r.Output != 10 {
		t.Fatal(r)
	}
}
