package backend

import "encoding/json"

// Only the envelope identifies a retired record. Do not interpret old payloads
// or look for these names inside user data.
type retiredExecutionFields struct {
	Bot       json.RawMessage `json:"bot"`
	BotSource json.RawMessage `json:"botSource"`
}

func (f retiredExecutionFields) present() bool { return f.Bot != nil || f.BotSource != nil }

func decodeExecutionRecord(raw []byte, run *OrchestrationRun) error {
	row := struct {
		*OrchestrationRun
		retiredExecutionFields
	}{OrchestrationRun: run}
	if err := json.Unmarshal(raw, &row); err != nil {
		return err
	}
	if row.present() {
		// A nil source means ordinary, schedulable work. Reserve the old IDs
		// without giving the record an owner, even for mixed envelopes.
		run.Execution = &ExecutionRunSource{}
	}
	return nil
}
