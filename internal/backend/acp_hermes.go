package backend

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
)

var hermesTerminalResult = regexp.MustCompile("(?s)^terminal result\\n(?:- \\*\\*output:\\*\\* (.*?)\\n)?- \\*\\*exit_code:\\*\\* (-?[0-9]+)(?:\\n- \\*\\*(?:approval|error):\\*\\* [^\\n]*)*$")

func normalizeHermesTool(u acpUpdate) acpUpdate {
	if u.SessionUpdate != "tool_call" && u.SessionUpdate != "tool_call_update" {
		return u
	}
	var blocks []struct {
		Type    string
		Content acpText
	}
	if json.Unmarshal(u.Content, &blocks) != nil {
		return u
	}
	for i, block := range blocks {
		if block.Type != "content" || block.Content.Type != "text" {
			continue
		}
		text := block.Content.Text
		if u.Status != "completed" && u.Status != "failed" {
			if u.RawInput != nil {
				return u
			}
			if u.Kind == "execute" && strings.HasPrefix(text, "$ ") {
				u.RawInput = map[string]any{"command": strings.TrimPrefix(text, "$ ")}
				blocks = append(blocks[:i], blocks[i+1:]...)
				u.Content, _ = json.Marshal(blocks)
			} else if len(u.Locations) > 0 {
				u.RawInput = map[string]any{"path": u.Locations[0].Path}
			}
		} else if strings.Count(text, "\n- **exit_code:** ") == 1 {
			if match := hermesTerminalResult.FindStringSubmatch(text); match != nil {
				code, _ := strconv.Atoi(match[2])
				u.RawOutput, _ = json.Marshal(Frame{"stdout": match[1], "exitCode": code})
				blocks = append(blocks[:i], blocks[i+1:]...)
				u.Content, _ = json.Marshal(blocks)
			}
		}
		break
	}
	return u
}
