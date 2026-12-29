package backend

import (
	"encoding/json"
	"slices"
	"strings"
)

// Only an unambiguous DSH route may resolve to an opaque provider/model tuple.
func dshModelID(value string, choices []acpChoice) string {
	for _, choice := range choices {
		if choice.Value == value {
			return value
		}
	}
	provider, model, qualified := strings.Cut(value, "/")
	match := ""
	for _, choice := range choices {
		var tuple []string
		if json.Unmarshal([]byte(choice.Value), &tuple) != nil || len(tuple) != 2 {
			continue
		}
		if qualified && tuple[0] == provider && tuple[1] == model {
			return choice.Value
		}
		if !qualified && tuple[1] == value {
			if match != "" {
				return value
			}
			match = choice.Value
		}
	}
	if match != "" {
		return match
	}
	return value
}

func grokModelMetadata(model *Model, state acpModelState) {
	for _, info := range state.AvailableModels {
		if info.ModelID != model.Value {
			continue
		}
		model.ContextWindow = info.Meta.TotalContextTokens
		if !info.Meta.SupportsReasoningEffort || len(model.Efforts) > 0 {
			return
		}
		for _, raw := range info.Meta.ReasoningEfforts {
			var value string
			var option struct {
				ID, Value string
				Default   bool
			}
			if json.Unmarshal(raw, &value) != nil {
				if json.Unmarshal(raw, &option) != nil {
					continue
				}
				value = option.ID
				if value == "" {
					value = option.Value
				}
			}
			if !validACPID(value) || slices.Contains(model.Efforts, value) {
				continue
			}
			model.Efforts = append(model.Efforts, value)
			if value == info.Meta.ReasoningEffort || option.Value == info.Meta.ReasoningEffort || option.Default && info.Meta.ReasoningEffort == "" {
				model.DefaultEffort = value
			}
		}
	}
}
