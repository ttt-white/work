package backend

import (
	"context"
	"encoding/json"
	"strings"
	"time"
)

// Background turns use the same model, branch, authorization and activity
// checks as interactive chat. Tool traffic never becomes a later prompt.
type backgroundResult struct {
	tool            *StreamedToolEvent
	output, warning string
	truncated       bool
	tokens          int
	thread          *CodexResume
}

func (result backgroundResult) apply(d *AutomationRunDetail) {
	d.Output = result.output
	d.Truncated = result.truncated
	d.Run.Tokens = result.tokens
	d.Thread = result.thread
	if result.warning != "" {
		d.Warning = result.warning
	}
}
func (m *automationManager) publishOutput(id string, result backgroundResult) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if live := m.live[id]; live != nil {
		result.apply(&live.detail)
	}
}
func (s *AppService) streamBackground(ctx context.Context, target automationTarget, req TurnRequest, update func(backgroundResult)) (backgroundResult, error) {
	var result backgroundResult
	var last time.Time
	output := cappedWriter{limit: 256 << 10}
	snapshot := func() {
		result.output = strings.ToValidUTF8(output.buffer.String(), "�")
		result.truncated = output.exceeded
	}
	emit := func(delta string) error {
		switch {
		case strings.HasPrefix(delta, ReasoningChunkPrefix):
			return ctx.Err()
		case strings.HasPrefix(delta, ToolChunkPrefix):
			if update != nil && (workerSessionOf(ctx) != nil || isExecutionTurn(ctx)) {
				var event StreamedToolEvent
				if json.Unmarshal([]byte(strings.TrimPrefix(delta, ToolChunkPrefix)), &event) == nil && event.Label != "" {
					update(backgroundResult{tool: &event})
				}
			}
			return ctx.Err()
		case strings.HasPrefix(delta, CodexWarningPrefix):
			result.warning = strings.TrimPrefix(delta, CodexWarningPrefix)
			return ctx.Err()
		}
		_, _ = output.Write([]byte(delta))
		if update != nil && time.Since(last) >= 200*time.Millisecond {
			last = time.Now()
			snapshot()
			update(result)
		}
		return ctx.Err()
	}
	usage, err := runTargetTurn(s, ctx, req, emit, func(thread CodexResume) error { result.thread = &thread; return nil }, nil, &target)
	snapshot()
	result.tokens = usage.Tokens
	return result, err
}
