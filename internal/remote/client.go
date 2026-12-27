package remote

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"net"
	"runtime"
	"sync"
	"time"

	"golang.org/x/net/http2"
)

type connection struct {
	raw  net.Conn
	http *http2.ClientConn
	via  string
	once sync.Once
}

func (c *connection) close() {
	if c != nil {
		c.once.Do(func() {
			_ = c.raw.Close()
			if c.http != nil {
				_ = c.http.Close()
			}
		})
	}
}
func (n *Node) secure(ctx context.Context, raw net.Conn, id string) (*tls.Conn, error) {
	conn := tls.Client(raw, n.identity.tlsConfig(false, func(pub string) bool { return match(pub, id) }))
	if err := conn.HandshakeContext(ctx); err != nil {
		raw.Close()
		return nil, err
	}
	return conn, nil
}

// Race only pinned TLS handshakes on the advertised private addresses. Send a
// pairing request once, after selecting a single authenticated transport.
func (n *Node) direct(ctx context.Context, host credential) (*tls.Conn, error) {
	if runtime.GOOS == "js" || len(host.Route.LAN) == 0 {
		return nil, ErrOffline
	}
	timeout := 2 * time.Second
	if host.Route.Relay == "" {
		timeout = 6 * time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	result := make(chan *tls.Conn)
	for _, address := range host.Route.LAN {
		go func() {
			raw, err := (&net.Dialer{}).DialContext(ctx, "tcp", address)
			var conn *tls.Conn
			if err == nil {
				conn, _ = n.secure(ctx, raw, host.Device.ID)
			}
			select {
			case result <- conn:
			case <-ctx.Done():
				if conn != nil {
					conn.NetConn().Close()
				}
			}
		}()
	}
	for range host.Route.LAN {
		select {
		case <-ctx.Done():
			return nil, ErrOffline
		case conn := <-result:
			if conn != nil {
				return conn, nil
			}
		}
	}
	return nil, ErrOffline
}
func (n *Node) connect(ctx context.Context, host credential, self Device, pair bool) (*connection, string, error) {
	if err := host.Route.validate(); err != nil {
		return nil, "", err
	}
	via := "lan"
	conn, err := n.direct(ctx, host)
	if err != nil && host.Route.Relay != "" {
		via = "relay"
		socket, e := host.Route.socket(ctx, "join", host.Device.ID, relayKey(host.Proof), "")
		// The control socket may still be publishing a freshly issued invite.
		// Retry only admission at the relay, before sending any application data.
		for retry := 0; pair && retry < 3 && errors.Is(e, errUnregistered); retry++ {
			select {
			case <-ctx.Done():
				return nil, "", ctx.Err()
			case <-time.After(time.Duration(1<<retry) * 200 * time.Millisecond):
			}
			socket, e = host.Route.socket(ctx, "join", host.Device.ID, relayKey(host.Proof), "")
		}
		if e != nil {
			return nil, "", e
		}
		hs, stop := context.WithTimeout(ctx, 15*time.Second)
		defer stop()
		conn, err = n.secure(hs, wrapSocket(n.ctx, socket), host.Device.ID)
		if err != nil {
			return nil, "", errors.New("无法验证主机身份，设备可能已撤销授权")
		}
	}
	if err != nil {
		return nil, "", err
	}
	c := &connection{raw: conn.NetConn(), via: via}
	success := false
	defer func() {
		if !success {
			c.close()
		}
	}()
	cancel := context.AfterFunc(ctx, func() { _ = conn.NetConn().Close() })
	defer cancel()
	limit := time.Now().Add(15 * time.Second)
	if pair {
		limit = time.Now().Add(inviteTTL)
	}
	_ = conn.SetDeadline(limit)
	if writeHello(conn, greeting{self, host.Proof, pair}) != nil {
		return nil, "", ErrOffline
	}
	var response welcome
	if readHello(conn, &response) != nil || response.Error != "" {
		return nil, "", errDenied
	}
	_ = conn.SetDeadline(time.Time{})
	if pair {
		if !validID(response.Proof) {
			return nil, "", errDenied
		}
	} else {
		transport := http2.Transport{ReadIdleTimeout: heartbeat, PingTimeout: 8 * time.Second, WriteByteTimeout: 30 * time.Second, DisableCompression: true}
		c.http, err = transport.NewClientConn(conn)
		if err != nil {
			return nil, "", ErrOffline
		}
	}
	success = true
	return c, response.Proof, nil
}
func (n *Node) startClient(host credential, initial *connection) {
	if old := n.clients[host.Device.ID]; old != nil {
		old.stop()
	}
	ctx, cancel := context.WithCancel(n.ctx)
	c := &client{status: Host{Device: host.Device}, stop: cancel, wake: make(chan struct{}, 1)}
	n.clients[host.Device.ID] = c
	n.notify()
	go n.maintain(ctx, c, host, n.self(), initial)
}
func (n *Node) maintain(ctx context.Context, c *client, host credential, self Device, conn *connection) {
	delay := time.Second
	for ctx.Err() == nil {
		var err error
		if conn == nil {
			conn, _, err = n.connect(ctx, host, self, false)
		}
		if err == nil {
			for ctx.Err() == nil {
				ping, stop := context.WithTimeout(ctx, 8*time.Second)
				start := time.Now()
				err = conn.http.Ping(ping)
				stop()
				elapsed := time.Since(start)
				if err != nil {
					err = ErrOffline
					break
				}
				n.mu.Lock()
				if ctx.Err() != nil {
					n.mu.Unlock()
					break
				}
				if c.link != conn {
					c.generation++
				}
				c.link = conn
				c.status = Host{Generation: c.generation, Device: host.Device, Connected: true, Via: conn.via, Latency: max(1, elapsed.Milliseconds())}
				n.notify()
				n.mu.Unlock()
				delay = time.Second
				select {
				case <-ctx.Done():
				case <-c.wake:
				case <-time.After(heartbeat):
				}
			}
		}
		n.mu.Lock()
		bulk := c.bulk
		c.link = nil
		c.bulk = nil
		c.status = Host{Device: host.Device}
		if err != nil {
			c.status.Error = err.Error()
		}
		n.notify()
		n.mu.Unlock()
		conn.close()
		conn = nil
		bulk.close()
		select {
		case <-ctx.Done():
			return
		case <-c.wake:
		case <-time.After(delay):
			delay = min(delay*2, 30*time.Second)
		}
	}
}
func (n *Node) Reconnect(id string) {
	n.mu.Lock()
	defer n.mu.Unlock()
	if c := n.clients[id]; c != nil {
		select {
		case c.wake <- struct{}{}:
		default:
		}
	}
}
func (n *Node) Wait(ctx context.Context, id string) error {
	for {
		n.mu.Lock()
		c := n.clients[id]
		changed := n.changed
		ready := c != nil && c.link != nil
		n.mu.Unlock()
		if c == nil || n.ctx.Err() != nil {
			return ErrOffline
		}
		if ready {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-changed:
		}
	}
}

// Use an independent connection for file transfers so flow control and large
// writes on that stream cannot hold terminal input or AI events behind them.
func (n *Node) channel(ctx context.Context, id string, bulk bool, expected uint64) (*connection, error) {
	n.mu.Lock()
	c := n.clients[id]
	if n.ctx.Err() != nil || c == nil || c.link == nil || (expected != 0 && expected != c.generation) {
		n.mu.Unlock()
		return nil, ErrOffline
	}
	link := c.link
	host := n.state.Hosts[id]
	self := n.self()
	n.mu.Unlock()
	if !bulk {
		return link, nil
	}
	c.bulkMu.Lock()
	defer c.bulkMu.Unlock()
	n.mu.Lock()
	cached := c.bulk
	active := c.link == link && n.clients[id] == c
	n.mu.Unlock()
	if !active {
		return nil, ErrOffline
	}
	if cached != nil && cached.http.CanTakeNewRequest() {
		return cached, nil
	}
	cached.close()
	other, _, err := n.connect(ctx, host, self, false)
	if err != nil {
		return nil, err
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if c.link != link || n.clients[id] != c {
		other.close()
		return nil, ErrOffline
	}
	c.bulk = other
	return other, nil
}
func (n *Node) Call(ctx context.Context, id, method string, args json.RawMessage, bulk bool) (json.RawMessage, error) {
	return n.CallAtGeneration(ctx, id, method, args, bulk, 0)
}

// CallAtGeneration binds queued browser input to the connection the user saw.
// Check under the same lock as channel selection. A quick reconnect between
// status polls must never send old keystrokes over the new transport.
func (n *Node) CallAtGeneration(ctx context.Context, id, method string, args json.RawMessage, bulk bool, expected uint64) (json.RawMessage, error) {
	conn, err := n.channel(ctx, id, bulk, expected)
	if err != nil {
		return nil, err
	}
	data, err := conn.call(ctx, randomID(), method, args)
	if errors.Is(err, ErrUnknown) {
		n.Reconnect(id)
	}
	return data, err
}
