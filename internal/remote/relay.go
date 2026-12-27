// Package remote implements Work's device transport. The relay has no access
// to RPC handlers, device private keys, project data or application settings.
package remote

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"golang.org/x/time/rate"
)

const (
	RelayPath = "/v1/relay"
	heartbeat = 20 * time.Second
	maxFrame  = 64 << 10
	maxGrants = 64
)

func randomID() string       { var b [32]byte; rand.Read(b[:]); return hex.EncodeToString(b[:]) }
func digest(s string) string { d := sha256.Sum256([]byte(s)); return hex.EncodeToString(d[:]) }
func validID(s string) bool {
	if len(s) != 64 {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}

type registration struct{ Keys []string }
type notice struct {
	Ticket string
	Ready  bool
}
type rendezvous struct {
	peer  chan *websocket.Conn
	done  chan struct{}
	owner *registrationConn
}
type registrationConn struct {
	conn *websocket.Conn
	keys map[string]bool
}

// Relay accepts an authenticated control socket from each host. Joining
// clients present a random, independently revocable capability, never the
// deployment secret. Each connection gets a single-use rendezvous ticket.
type Relay struct {
	secret    [32]byte
	slots     chan struct{}
	bandwidth *rate.Limiter
	mu        sync.Mutex
	hosts     map[string]*registrationConn
	pending   map[string]*rendezvous
	active    map[*websocket.Conn]bool
	closed    bool
}

func validRelayToken(secret string) bool {
	return len(secret) >= 32 && len(secret) <= 512 && !strings.ContainsAny(secret, " \r\n\t")
}

func NewRelay(secret string, maxConnections, bytesPerSecond int) (*Relay, error) {
	if !validRelayToken(secret) {
		return nil, errors.New("WORK_RELAY_TOKEN must contain 32–512 characters without whitespace")
	}
	if maxConnections < 3 || maxConnections > 4096 || bytesPerSecond < maxFrame {
		return nil, errors.New("invalid connection or bandwidth limit")
	}
	return &Relay{secret: sha256.Sum256([]byte(secret)), slots: make(chan struct{}, maxConnections), bandwidth: rate.NewLimiter(rate.Limit(bytesPerSecond), maxFrame), hosts: make(map[string]*registrationConn), pending: make(map[string]*rendezvous), active: make(map[*websocket.Conn]bool)}, nil
}
func (r *Relay) Close() {
	r.mu.Lock()
	r.closed = true
	conns := make([]*websocket.Conn, 0, len(r.active))
	for c := range r.active {
		conns = append(conns, c)
	}
	r.mu.Unlock()
	for _, c := range conns {
		_ = c.CloseNow()
	}
}

// A failed upgrade won't be reused by the next WebSocket dial. Don't let
// retries occupy the relay's bounded TCP listener until IdleTimeout.
func rejectUpgrade(w http.ResponseWriter, code int) {
	w.Header().Set("Connection", "close")
	w.WriteHeader(code)
}

func (r *Relay) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	if req.URL.Path == "/healthz" && req.Method == http.MethodGet {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if req.URL.Path != RelayPath || req.Method != http.MethodGet || req.Header.Get("Origin") != "" || req.URL.RawQuery != "" {
		http.NotFound(w, req)
		return
	}
	id, kind := req.Header.Get("Chat-Host"), req.Header.Get("Chat-Role")
	token, ok := strings.CutPrefix(req.Header.Get("Authorization"), "Bearer ")
	if !ok || !validID(id) || len(token) > 512 {
		rejectUpgrade(w, http.StatusUnauthorized)
		return
	}
	hash := sha256.Sum256([]byte(token))
	admin := subtle.ConstantTimeCompare(hash[:], r.secret[:]) == 1
	ticket := req.Header.Get("Chat-Ticket")
	r.mu.Lock()
	owner := r.hosts[id]
	pending := r.pending[ticket]
	allowed := false
	switch kind {
	case "register":
		allowed = admin
	case "accept":
		allowed = admin && owner != nil && pending != nil && pending.owner == owner
	case "join":
		allowed = owner != nil && validID(token) && owner.keys[digest(token)]
	}
	if r.closed {
		allowed = false
	}
	r.mu.Unlock()
	if !allowed {
		rejectUpgrade(w, http.StatusForbidden)
		return
	}
	select {
	case r.slots <- struct{}{}:
		defer func() { <-r.slots }()
	default:
		rejectUpgrade(w, http.StatusServiceUnavailable)
		return
	}
	c, err := websocket.Accept(w, req, nil)
	if err != nil {
		return
	}
	defer c.CloseNow()
	c.SetReadLimit(maxFrame)
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.active[c] = true
	r.mu.Unlock()
	defer func() { r.mu.Lock(); delete(r.active, c); r.mu.Unlock() }()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	switch kind {
	case "register":
		r.register(ctx, id, c)
	case "accept":
		r.mu.Lock()
		if r.pending[ticket] != pending {
			r.mu.Unlock()
			return
		}
		delete(r.pending, ticket)
		r.mu.Unlock()
		select {
		case pending.peer <- c:
			<-pending.done
		case <-pending.done:
		}
	case "join":
		r.join(ctx, owner, c)
	}
}
func keepAlive(ctx context.Context, c *websocket.Conn) {
	t := time.NewTicker(heartbeat)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			deadline, cancel := context.WithTimeout(ctx, 8*time.Second)
			err := c.Ping(deadline)
			cancel()
			if err != nil {
				_ = c.CloseNow()
				return
			}
		}
	}
}
func (r *Relay) register(ctx context.Context, id string, c *websocket.Conn) {
	owner := &registrationConn{conn: c}
	c.SetReadLimit(8 << 10)
	defer func() {
		r.mu.Lock()
		if r.hosts[id] == owner {
			delete(r.hosts, id)
		}
		r.mu.Unlock()
	}()
	go keepAlive(ctx, c)
	first := true
	for {
		var reg registration
		read := ctx
		cancel := func() {}
		if first {
			read, cancel = context.WithTimeout(ctx, 8*time.Second)
		}
		err := wsjson.Read(read, c, &reg)
		cancel()
		if err != nil || len(reg.Keys) > maxGrants {
			return
		}
		keys := make(map[string]bool, len(reg.Keys))
		for _, k := range reg.Keys {
			if !validID(k) {
				return
			}
			keys[k] = true
		}
		r.mu.Lock()
		old := r.hosts[id]
		if !first && old != owner {
			r.mu.Unlock()
			return
		}
		owner.keys = keys
		r.hosts[id] = owner
		r.mu.Unlock()
		if old != nil && old != owner {
			_ = old.conn.CloseNow()
		}
		first = false
		if sendNotice(ctx, c, notice{Ready: true}) != nil {
			return
		}
	}
}
func sendNotice(ctx context.Context, c *websocket.Conn, n notice) error {
	write, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return wsjson.Write(write, c, n)
}
func (r *Relay) join(ctx context.Context, owner *registrationConn, client *websocket.Conn) {
	key := randomID()
	p := &rendezvous{peer: make(chan *websocket.Conn), done: make(chan struct{}), owner: owner}
	r.mu.Lock()
	r.pending[key] = p
	r.mu.Unlock()
	defer func() { r.mu.Lock(); delete(r.pending, key); r.mu.Unlock(); close(p.done) }()
	if sendNotice(ctx, owner.conn, notice{Ticket: key}) != nil {
		return
	}
	select {
	case host := <-p.peer:
		forward(ctx, client, host, r.bandwidth)
	case <-time.After(12 * time.Second):
	}
}

// At most one bounded frame per direction waits for its destination. Back
// pressure reaches the sender even when the other end goes to sleep.
func forward(ctx context.Context, a, b *websocket.Conn, bandwidth *rate.Limiter) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go keepAlive(ctx, a)
	go keepAlive(ctx, b)
	pipe := func(src, dst *websocket.Conn) {
		defer cancel()
		for {
			kind, data, err := src.Read(ctx)
			if err != nil || kind != websocket.MessageBinary || len(data) == 0 {
				return
			}
			if bandwidth.WaitN(ctx, len(data)) != nil {
				return
			}
			next, stop := context.WithTimeout(ctx, 15*time.Second)
			err = dst.Write(next, kind, data)
			stop()
			if err != nil {
				return
			}
		}
	}
	done := make(chan struct{})
	go func() { pipe(a, b); close(done) }()
	pipe(b, a)
	<-done
}
