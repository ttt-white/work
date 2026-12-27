package backend_test

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestCodexFastServiceTierIsModelSpecific(t *testing.T) {
	fastNamed := []struct{ ID, Name string }{{ID: "priority", Name: "Fast"}}
	if got := backend.CodexFastServiceTier(fastNamed, nil); got != "priority" {
		t.Fatalf("fast tier = %q, want provider tier priority", got)
	}
	fastId := []struct{ ID, Name string }{{ID: "fast", Name: "Priority"}}
	if got := backend.CodexFastServiceTier(fastId, nil); got != "fast" {
		t.Fatalf("fast id = %q, want fast", got)
	}
	if got := backend.CodexFastServiceTier(nil, []string{"standard", "fast"}); got != "fast" {
		t.Fatalf("additional speed tier = %q, want fast", got)
	}
	if got := backend.CodexFastServiceTier([]struct{ ID, Name string }{{ID: `fast\"\nexec=true`, Name: "Fast"}}, nil); got != "" {
		t.Fatalf("unsafe fast tier accepted: %q", got)
	}
	if got := backend.CodexFastServiceTier([]struct{ ID, Name string }{{ID: "standard", Name: "Standard"}}, nil); got != "" {
		t.Fatalf("unsupported model exposed Fast tier %q", got)
	}
}

func TestCodexReadsLaunchDefaultsAfterLastPage(t *testing.T) {
	for _, tc := range []struct {
		label, config       string
		first, second, fast bool
		effort              string
	}{
		{"configured", `{"id":100,"result":{"config":{"model":"chosen","model_reasoning_effort":"high","service_tier":"priority"}}}`, false, true, true, "high"},
		{"omitted", `{"id":100,"result":{"config":{"model":"unlisted","model_reasoning_effort":"high"}}}`, false, false, false, "low"},
		{"old CLI", `{"id":100,"error":{"code":-32601}}`, true, false, false, "low"},
		{"invalid", `{"id":100,"result":{"config":{"model":"chosen","model_reasoning_effort":42}}}`, true, false, false, "low"},
	} {
		t.Run(tc.label, func(t *testing.T) {
			_, req, log := codexOpenFixture(t, `echo '{"id":2,"result":{"data":[{"id":"suggested","isDefault":true,"inputModalities":["text"]}],"nextCursor":"second"}}'
 read_request
 echo '{"id":3,"result":{"data":[{"id":"chosen","defaultReasoningEffort":"low","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"high"}],"inputModalities":["text","image"],"serviceTiers":[{"id":"priority","name":"Fast"}]}]}}'
 read_request
 echo '`+tc.config+`'`)
			ctx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
			defer cancel()
			rows := backend.ListCodexForDirectory(ctx, t.TempDir(), req.Path)
			if len(rows) != 2 || rows[0].Default != tc.first || rows[1].Default != tc.second || rows[1].DefaultFastMode != tc.fast || rows[1].DefaultEffort != tc.effort || !rows[0].TextOnly || rows[1].TextOnly {
				t.Fatalf("wrong defaults %+v", rows)
			}
			raw, err := os.ReadFile(log)
			if err != nil || strings.Count(string(raw), "config/read") != 1 || !strings.Contains(string(raw), req.Path) || strings.Count(string(raw), "model/list") != 2 {
				t.Fatal("wrong config read order")
			}
		})
	}
}
