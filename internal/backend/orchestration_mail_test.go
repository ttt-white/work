package backend

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/orchestration"
)

func TestOrchestrationMailSharedDelivery(t *testing.T) {
	s := &AppService{Projects: &ProjectStore{File: filepath.Join(t.TempDir(), "projects.json")}}
	t.Cleanup(func() { StopOrchestrations(s) })
	if _, err := s.ListOrchestrations(); err != nil {
		t.Fatal(err)
	}
	type delivery struct {
		Messages   []WorkerMessage
		DeliveryID string
		Empty      bool
	}
	invoke := func(name string, args map[string]string) delivery {
		t.Helper()
		raw, err := s.handleCommand(t.Context(), orchestration.Command{Name: name, ID: rand.Text(), Args: args})
		var out delivery
		if err != nil || json.Unmarshal(raw, &out) != nil {
			t.Fatalf("%s: %v %s", name, err, raw)
		}
		return out
	}
	invoke("run-create", map[string]string{"objective": "同时等待消息"})
	readers := func() int {
		o := &s.orchestration
		o.mu.Lock()
		defer o.mu.Unlock()
		return len(o.readers)
	}
	// Do not race the send against registration of the second request.
	type result struct {
		delivery
		err error
	}
	answers := make(chan result, 2)
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	for range 2 {
		go func() {
			raw, err := s.handleCommand(ctx, orchestration.Command{Name: "check", ID: rand.Text(), Args: map[string]string{"wait": "true", "types": "escalation"}})
			var d delivery
			if err == nil {
				err = json.Unmarshal(raw, &d)
			}
			answers <- result{d, err}
		}()
	}
	for readers() != 2 {
		if ctx.Err() != nil {
			t.Fatal("未注册两个等待者")
		}
		time.Sleep(time.Millisecond)
	}
	invoke("send", map[string]string{"subject": "普通进展"})
	if d := invoke("check", map[string]string{"peek": "true"}); len(d.Messages) != 1 || d.DeliveryID != "" {
		t.Fatal(d)
	}
	invoke("send", map[string]string{"type": "escalation", "subject": "需要决定"})
	first, second := <-answers, <-answers
	for _, d := range []result{first, second} {
		if d.err != nil || d.DeliveryID == "" || d.DeliveryID != first.DeliveryID || len(d.Messages) != 2 || d.Messages[0].Subject != "普通进展" || d.Messages[1].Subject != "需要决定" {
			t.Fatal(d)
		}
	}
	if readers() != 0 || !invoke("check", nil).Empty {
		t.Fatal("新调用重复收到了已处理的投递")
	}
	_, err := s.handleCommand(ctx, orchestration.Command{Name: "check", ID: rand.Text(), Args: map[string]string{"wait": "true", "timeout-ms": "30"}})
	if err == nil || !strings.Contains(err.Error(), "timeout") || readers() != 0 {
		t.Fatal("超时监听未清理", err)
	}
}
