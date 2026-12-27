package remote

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

const maxPayload = 32 << 20

var errTooLarge = errors.New("远程数据超过 32 MiB，请缩小文件或附件")

type replayCache struct {
	mu    sync.Mutex
	ids   map[string]time.Time
	order []string
}

// Keep only request IDs, never workspace data. A lost reply may correspond to
// an accepted write. A duplicate must never launch another process or turn.
func (c *replayCache) accept(key string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.ids == nil {
		c.ids = make(map[string]time.Time)
	}
	now := time.Now()
	for len(c.order) > 0 && (len(c.order) >= 65536 || now.Sub(c.ids[c.order[0]]) > 30*time.Minute) {
		delete(c.ids, c.order[0])
		c.order = c.order[1:]
	}
	if _, found := c.ids[key]; found {
		return false
	}
	c.ids[key] = now
	c.order = append(c.order, key)
	return true
}
func (n *Node) handleRPC(peer string, w http.ResponseWriter, r *http.Request) {
	id := r.Header.Get("Chat-Request")
	method, ok := strings.CutPrefix(r.URL.Path, "/v1/")
	if !ok || r.Method != http.MethodPost || len(method) == 0 || len(method) > 80 || !validID(id) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if r.ContentLength < 0 || r.ContentLength > maxPayload {
		w.WriteHeader(http.StatusRequestEntityTooLarge)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxPayload))
	if err != nil || !json.Valid(body) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	if !n.seen.accept(peer + id) {
		http.Error(w, "重复请求已拒绝，请检查上次操作结果", http.StatusConflict)
		return
	}
	result, err := n.handler.Handle(r.Context(), peer, method, body)
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnprocessableEntity)
		return
	}
	out, err := json.Marshal(result)
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	if len(out) > maxPayload {
		w.WriteHeader(http.StatusRequestEntityTooLarge)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(out)
}
func (c *connection) call(ctx context.Context, id, method string, body json.RawMessage) (json.RawMessage, error) {
	if len(body) > maxPayload {
		return nil, errTooLarge
	}
	if body == nil {
		body = json.RawMessage("[]")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://device/v1/"+method, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Chat-Request", id)
	// Direct RoundTrip on one authenticated connection, no transport retries,
	// redirects, fallback to a local service, or automatic resubmission.
	res, err := c.http.RoundTrip(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, ErrUnknown
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusRequestEntityTooLarge {
		return nil, errTooLarge
	}
	out, err := io.ReadAll(io.LimitReader(res.Body, maxPayload+1))
	if err != nil {
		return nil, ErrUnknown
	}
	if len(out) > maxPayload {
		return nil, errTooLarge
	}
	if res.StatusCode != http.StatusOK {
		if len(out) > 0 && len(out) < 16384 {
			return nil, errors.New(strings.TrimSpace(string(out)))
		}
		return nil, ErrUnknown
	}
	if !json.Valid(out) {
		return nil, ErrUnknown
	}
	return out, nil
}
