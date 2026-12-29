package backend

import (
	"bytes"
	"encoding/json"
	"errors"
)

// Decode only the old execution envelopes. Business payloads and archived rows
// remain raw JSON, including their key order and integers beyond float64.
func legacyExecutionJSON(raw []byte) ([]byte, bool, error) {
	if !json.Valid(raw) {
		return nil, false, errors.New("执行记录 JSON 无效")
	}
	legacy := false
	names := map[string]string{"bot": "execution", "botSource": "executionSource", "botTopic": "executionTopic", "botFiles": "executionFiles", "botTools": "executionTools", "botToolsTruncated": "executionToolsTruncated", "botWebSuccess": "executionWebSuccess", "botTranscript": "executionTranscript", "botWants": "executionWants", "botQuestion": "executionQuestion"}
	var walk func(json.RawMessage) (json.RawMessage, bool, error)
	walk = func(raw json.RawMessage) (json.RawMessage, bool, error) {
		data := bytes.TrimSpace(raw)
		if len(data) == 0 {
			return raw, false, nil
		}
		changed := false
		if data[0] == '[' {
			var rows []json.RawMessage
			if e := json.Unmarshal(data, &rows); e != nil {
				return nil, false, e
			}
			for i, row := range rows {
				next, dirty, e := walk(row)
				if e != nil {
					return nil, false, e
				}
				if dirty {
					rows[i] = next
					changed = true
				}
			}
			if !changed {
				return raw, false, nil
			}
			out, e := json.Marshal(rows)
			return out, true, e
		}
		if data[0] != '{' {
			return raw, false, nil
		}
		var row map[string]json.RawMessage
		if e := json.Unmarshal(data, &row); e != nil {
			return nil, false, e
		}
		for key, value := range row {
			if next, ok := names[key]; ok {
				if _, exists := row[next]; exists {
					return nil, false, errors.New("执行记录同时包含新旧来源字段")
				}
				delete(row, key)
				if key == "bot" || key == "botSource" {
					legacy = true
					if !bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
						var source map[string]json.RawMessage
						if e := json.Unmarshal(value, &source); e != nil {
							return nil, false, e
						}
						private := map[string]json.RawMessage{}
						if existing := source["private"]; len(existing) > 0 && !bytes.Equal(existing, []byte("null")) {
							if e := json.Unmarshal(existing, &private); e != nil {
								return nil, false, e
							}
						}
						for _, field := range []string{"followId", "onceAt"} {
							if v, ok := source[field]; ok {
								private[field] = v
								delete(source, field)
							}
						}
						if len(private) > 0 {
							source["private"], _ = json.Marshal(private)
						}
						if _, ok := source["pluginKey"]; !ok {
							source["pluginKey"] = json.RawMessage(`"legacy.messages"`)
						}
						value, _ = json.Marshal(source)
					}
				}
				row[next] = value
				changed = true
			}
			if key == "runs" || key == "automations" || key == "workers" || key == "dispatches" || key == "exchanges" {
				next, dirty, e := walk(value)
				if e != nil {
					return nil, false, e
				}
				if dirty {
					row[key] = next
					changed = true
				}
			}
		}
		if !changed {
			return raw, false, nil
		}
		out, e := json.Marshal(row)
		return out, true, e
	}
	out, _, err := walk(raw)
	return out, legacy, err
}
func decodeExecutionRecord(raw []byte, out any) error {
	data, _, err := legacyExecutionJSON(raw)
	if err != nil {
		return err
	}
	return json.Unmarshal(data, out)
}
