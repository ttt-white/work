package backend

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"strconv"
	"strings"
	"time"
)

type usageParseState struct {
	Malformed int    `json:"malformed,omitempty"`
	Session   string `json:"session"`
	Project   string `json:"project"`
	Model     string `json:"model"`
	Turn      string `json:"turn"`
	Watermark int64  `json:"watermark"`
	Segment   int    `json:"segment"`
}
type usageCursor struct {
	Identity    string          `json:"identity"`
	Size        int64           `json:"size"`
	Mtime       int64           `json:"mtime"`
	Offset      int64           `json:"offset"`
	Prefix      string          `json:"prefix"`
	PrefixBytes int             `json:"prefixBytes"`
	State       usageParseState `json:"state"`
}

func usageObject(v any) map[string]any { m, _ := v.(map[string]any); return m }
func usageString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if s, ok := m[k].(string); ok && len(s) <= 8192 && s != "" {
			return s
		}
	}
	return ""
}
func usageNumber(m map[string]any, keys ...string) int64 {
	for _, k := range keys {
		if n, ok := m[k].(float64); ok && !math.IsNaN(n) && !math.IsInf(n, 0) && n >= 0 && n <= 9e15 && math.Trunc(n) == n {
			return int64(n)
		}
	}
	return -1
}
func usageSum(values ...int64) int64 {
	var n int64
	for _, v := range values {
		if v < 0 || n > 9e15-v {
			return -1
		}
		n += v
	}
	return n
}
func usageTime(m map[string]any) int64 {
	for _, k := range []string{"timestamp", "time", "createdAt", "created_at"} {
		if s, ok := m[k].(string); ok {
			if t, e := time.Parse(time.RFC3339Nano, s); e == nil {
				return t.UnixMilli()
			}
		}
		if n := usageNumber(m, k); n >= 0 {
			if n < 1e11 {
				n *= 1000
			}
			return n
		}
	}
	return 0
}
func usageRequestKey(agent, session, request string) string {
	if strings.HasPrefix(request, "message:") || strings.HasPrefix(request, "response:") {
		session = ""
	}
	sum := sha256.Sum256([]byte(agent + "\x00" + session + "\x00" + request))
	return hex.EncodeToString(sum[:])
}
func newUsageReceipt(agent string, state usageParseState, at int64) usageReceipt {
	return usageReceipt{At: at, Agent: agent, Model: state.Model, Project: state.Project, Session: state.Session, Origin: "local", Total: -1, Input: -1, Prompt: -1, Output: -1, CacheRead: -1, CacheWrite: -1, Requests: 1}
}
func finishUsageReceipt(r usageReceipt, request string) (usageReceipt, bool) {
	if request == "" || len(request) > 8192 {
		return r, false
	}
	if r.Prompt < 0 {
		r.Prompt = usageSum(r.Input, r.CacheRead, r.CacheWrite)
	}
	if r.Total < 0 {
		r.Total = usageSum(r.Prompt, r.Output)
	}
	if r.Total < 0 && r.Input < 0 && r.Output < 0 && r.CacheRead < 0 && r.CacheWrite < 0 {
		return r, false
	}
	r.Key = usageRequestKey(r.Agent, r.Session, request)
	return r, true
}

// Parse only each format's accounting frames. Tool output and quoted JSON are
// deliberately never traversed looking for something named "usage".
func parseUsageRow(agent string, row map[string]any, state *usageParseState) (usageReceipt, bool) {
	typ := usageString(row, "type")
	at := usageTime(row)
	message := usageObject(row["message"])
	if at == 0 {
		at = usageTime(message)
	}
	if s := usageString(row, "sessionId", "session_id", "sessionID"); s != "" {
		state.Session = s
	}
	if p := usageString(row, "cwd"); p != "" {
		state.Project = p
	}
	r := newUsageReceipt(agent, *state, at)
	switch agent {
	case "claude", "codebuddy", "qoder", "qoder-cn":
		if typ != "assistant" {
			return r, false
		}
		u := usageObject(message["usage"])
		if u == nil {
			return r, false
		}
		r.Model = usageString(message, "model")
		r.Input = usageNumber(u, "input_tokens")
		r.Output = usageNumber(u, "output_tokens")
		r.CacheRead = usageNumber(u, "cache_read_input_tokens")
		r.CacheWrite = usageNumber(u, "cache_creation_input_tokens")
		// A provider message can be repeated for its individual content blocks.
		id := usageString(message, "id")
		if id == "" {
			return r, false
		}
		return finishUsageReceipt(r, "message:"+id)
	case "pi", "omp", "openclaw":
		if typ == "session" {
			if v := usageString(row, "id"); v != "" {
				state.Session = v
			}
			return r, false
		}
		if typ != "message" || usageString(message, "role") != "assistant" {
			return r, false
		}
		u := usageObject(message["usage"])
		if u == nil {
			return r, false
		}
		r.Model = usageString(message, "model")
		r.Input = usageNumber(u, "input")
		r.Output = usageNumber(u, "output")
		r.CacheRead = usageNumber(u, "cacheRead")
		r.CacheWrite = usageNumber(u, "cacheWrite")
		r.Total = usageNumber(u, "totalTokens")
		id := usageString(message, "responseId")
		if id != "" {
			return finishUsageReceipt(r, "response:"+id)
		}
		id = usageString(row, "id")
		if id == "" {
			return r, false
		}
		return finishUsageReceipt(r, "entry:"+id)
	case "codex":
		p := usageObject(row["payload"])
		if typ == "session_meta" {
			if id := usageString(p, "id"); id != "" {
				state.Session = id
			}
			if cwd := usageString(p, "cwd"); cwd != "" {
				state.Project = cwd
			}
			return r, false
		}
		if typ == "turn_context" {
			if model := usageString(p, "model"); model != "" {
				state.Model = model
			}
			state.Turn = usageString(p, "turn_id", "turnId")
			return r, false
		}
		if typ != "event_msg" || usageString(p, "type") != "token_count" {
			return r, false
		}
		info := usageObject(p["info"])
		u := usageObject(info["last_token_usage"])
		total := usageNumber(usageObject(info["total_token_usage"]), "total_tokens")
		latest := usageObject(p["latest_token_usage_record"])
		if model := usageString(latest, "model"); model != "" {
			state.Model = model
		}
		if u == nil && latest != nil {
			u = usageObject(latest["usage"])
			total = usageNumber(usageObject(latest["thread_token_usage"]), "total_tokens")
		}
		if u == nil {
			return r, false
		}
		if total >= 0 && total == state.Watermark {
			return r, false
		}
		if total >= 0 && total < state.Watermark {
			state.Segment++
		}
		state.Watermark = total
		r = newUsageReceipt(agent, *state, at)
		input := usageNumber(u, "input_tokens")
		r.CacheRead = usageNumber(u, "cached_input_tokens")
		r.Prompt = input
		// Codex versions before cache-write reporting include all non-read input
		// in input_tokens. Keep that exact input bucket, with write unknown.
		r.CacheWrite = usageNumber(u, "cache_write_input_tokens")
		if input >= 0 && r.CacheRead >= 0 && r.CacheWrite >= 0 && input >= r.CacheRead+r.CacheWrite {
			r.Input = input - r.CacheRead - r.CacheWrite
		}
		r.Output = usageNumber(u, "output_tokens")
		r.Total = usageNumber(u, "total_tokens")
		request := ""
		if total < 0 {
			r.Requests = -1
			request = "turn:" + state.Turn
		} else {
			request = "counter:" + state.Turn + ":" + strconv.FormatInt(total, 10)
		}
		return finishUsageReceipt(r, request)
	case "dsh":
		data := usageObject(row["data"])
		if typ == "session" {
			if id := usageString(row, "id"); id != "" {
				state.Session = id
			}
			if id := usageString(data, "id"); id != "" {
				state.Session = id
			}
			if cwd := usageString(data, "cwd", "workingDirectory"); cwd != "" {
				state.Project = cwd
			}
			return r, false
		}
		if typ == "model/selection" {
			if model := usageString(data, "model"); model != "" {
				state.Model = model
			}
			return r, false
		}
		if typ != "assistant/message" && typ != "compaction/summary" && typ != "session/title-llm-request" {
			return r, false
		}
		u := usageObject(data["usage"])
		if u == nil {
			return r, false
		}
		src := usageObject(usageObject(data["message"])["source"])
		if model := usageString(src, "model"); model != "" {
			r.Model = model
		}
		if r.Model == "" {
			r.Model = usageString(data, "model")
		}
		// DSH TokenUsage defines disjoint input/output/cache buckets.
		r.Input = usageNumber(u, "inputTokens")
		r.CacheRead = usageNumber(u, "cacheReadTokens")
		r.CacheWrite = usageNumber(u, "cacheWriteTokens")
		r.Output = usageNumber(u, "outputTokens")
		r.Total = usageNumber(u, "totalTokens")
		seq := usageNumber(row, "seq")
		if seq < 0 {
			return r, false
		}
		return finishUsageReceipt(r, "event:"+strconv.FormatInt(seq, 10))
	case "opencode":
		if usageString(row, "role") != "assistant" {
			return r, false
		}
		u := usageObject(row["tokens"])
		if u == nil {
			return r, false
		}
		r.Model = usageString(row, "modelID")
		r.Input = usageNumber(u, "input")
		r.Output = usageNumber(u, "output")
		cache := usageObject(u["cache"])
		r.CacheRead = usageNumber(cache, "read")
		r.CacheWrite = usageNumber(cache, "write")
		// Older file stores included reasoning in output; newer stores split it.
		// Use the provider total to disambiguate, never add reasoning twice.
		r.Total = usageNumber(u, "total")
		base := usageSum(r.Input, r.CacheRead, r.CacheWrite, r.Output)
		reasoning := usageNumber(u, "reasoning")
		if base >= 0 && reasoning >= 0 && r.Total == usageSum(base, reasoning) && r.Total != base {
			r.Output = usageSum(r.Output, reasoning)
		}
		times := usageObject(row["time"])
		if n := usageNumber(times, "created"); n >= 0 {
			r.At = n
		}
		if path := usageString(usageObject(row["path"]), "cwd", "root"); path != "" {
			r.Project = path
		}
		if id := usageString(row, "id"); id != "" {
			return finishUsageReceipt(r, "message:"+id)
		}
	case "gemini":
		if typ != "gemini" {
			return r, false
		}
		u := usageObject(row["tokens"])
		if u == nil {
			return r, false
		}
		r.Model = usageString(row, "model")
		input := usageNumber(u, "input")
		r.CacheRead = usageNumber(u, "cached")
		r.CacheWrite = 0
		r.Prompt = input
		if input >= 0 && r.CacheRead >= 0 && input >= r.CacheRead {
			r.Input = input - r.CacheRead
		}
		r.Output = usageSum(usageNumber(u, "output"), usageNumber(u, "thoughts"))
		r.Total = usageNumber(u, "total")
		if id := usageString(row, "id"); id != "" {
			return finishUsageReceipt(r, "message:"+id)
		}
	}
	return r, false
}

func parseUsageJSON(ctx context.Context, reader io.Reader, agent string, state *usageParseState) ([]usageReceipt, error) {
	raw, err := io.ReadAll(io.LimitReader(reader, 32<<20+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > 32<<20 {
		return nil, errors.New("历史文件超过单文件读取限制")
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	var row map[string]any
	if json.Unmarshal(raw, &row) != nil {
		return nil, errors.New("历史 JSON 格式无法读取")
	}
	rows := []usageReceipt{}
	if r, ok := parseUsageRow(agent, row, state); ok {
		rows = append(rows, r)
	}
	if agent == "gemini" {
		if s := usageString(row, "sessionId"); s != "" {
			state.Session = s
		}
		if messages, ok := row["messages"].([]any); ok {
			for _, m := range messages {
				if r, ok := parseUsageRow(agent, usageObject(m), state); ok {
					rows = append(rows, r)
				}
			}
		}
	}
	return rows, nil
}

// Offset stops before an unfinished last line. Appending the rest later is
// safe, including after a restart; no partial JSON is ever marked consumed.
func parseUsageLines(ctx context.Context, reader io.Reader, agent string, state *usageParseState, offset int64) ([]usageReceipt, int64, error) {
	b := bufio.NewReaderSize(reader, 64<<10)
	rows := []usageReceipt{}
	for {
		if err := ctx.Err(); err != nil {
			return nil, offset, err
		}
		var line []byte
		for {
			part, err := b.ReadSlice('\n')
			if len(line)+len(part) > 16<<20 {
				return nil, offset, errors.New("历史记录单行过大")
			}
			line = append(line, part...)
			if err == bufio.ErrBufferFull {
				continue
			}
			if err != nil && err != io.EOF {
				return nil, offset, err
			}
			var row map[string]any
			if len(strings.TrimSpace(string(line))) > 0 {
				if json.Unmarshal(line, &row) == nil {
					if r, ok := parseUsageRow(agent, row, state); ok {
						rows = append(rows, r)
					}
				} else if err != io.EOF {
					state.Malformed++
				}
			}
			if err == io.EOF {
				if len(line) > 0 && (row != nil || len(strings.TrimSpace(string(line))) == 0) {
					offset += int64(len(line))
				}
				return rows, offset, nil
			}
			offset += int64(len(line))
			break
		}
	}
}
