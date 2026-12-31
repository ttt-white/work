package remote

import (
	"context"
	"crypto/ed25519"
	"crypto/subtle"
	"crypto/tls"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"golang.org/x/net/http2"
)

func (n *Node) startHost() {
	s := n.state.Settings
	ctx, cancel := context.WithCancel(n.ctx)
	h := &sharing{ctx: ctx, stop: cancel, token: n.state.Token, update: make(chan struct{}, 1)}
	n.share = h
	if s.Mode != "relay" {
		l, err := net.Listen("tcp", ":"+strconv.Itoa(s.Port))
		if err != nil {
			h.lanWarning = "局域网监听失败，请检查端口是否占用"
		} else {
			h.listener = l
			h.route.LAN = lanCandidates(s.Port)
			if len(h.route.LAN) == 0 {
				h.lanWarning = "未找到可用的局域网地址"
			}
			go n.listen(h, l)
		}
	}
	if s.Mode != "lan" {
		h.route.Relay = s.Relay
		h.route.Pin = s.Pin
		go n.registerHost(h)
	}
}
func (n *Node) stopHost() {
	if n.share == nil {
		return
	}
	h := n.share
	n.share = nil
	h.stop()
	n.clearInvite()
	if h.listener != nil {
		_ = h.listener.Close()
	}
	for conn := range n.sessions {
		_ = conn.Close()
	}

}
func (n *Node) listen(h *sharing, l net.Listener) {
	for {
		conn, err := l.Accept()
		if err != nil {
			return
		}
		addr, ok := conn.RemoteAddr().(*net.TCPAddr)
		if !ok || !localIP(addr.AddrPort().Addr()) {
			conn.Close()
			continue
		}
		select {
		case n.slots <- struct{}{}:
			go n.serve(h, conn)
		default:
			conn.Close()
		}
	}
}
func (n *Node) keys() []string {
	n.mu.Lock()
	defer n.mu.Unlock()
	now := time.Now().Unix()
	var keys []string
	for _, a := range n.state.Authorized {
		if a.Expires == 0 || a.Expires > now {
			keys = append(keys, digest(relayKey(a.Proof)))
		}
	}
	if n.invite != nil && n.invite.Expires > now {
		keys = append(keys, digest(relayKey(n.invite.Proof)))
	}
	return keys
}
func (n *Node) registerHost(h *sharing) {
	delay := time.Second
	for h.ctx.Err() == nil {
		c, err := h.route.socket(h.ctx, "register", n.identity.id, h.token, "")
		if err == nil {
			err = n.control(h, c)
			_ = c.CloseNow()
		}
		n.mu.Lock()
		if n.share != h {
			n.mu.Unlock()
			return
		}
		if h.online {
			delay = time.Second
		}
		if h.online || h.relayWarning != err.Error() {
			h.online = false
			h.relayWarning = err.Error()
			n.notify()
		}
		n.mu.Unlock()
		if !waitRetry(h.ctx, &delay) {
			return
		}
	}
}
func (n *Node) control(h *sharing, c *websocket.Conn) error {
	lost := errors.New("中继已断开，正在重连")
	ctx, cancel := context.WithCancel(h.ctx)
	defer cancel()
	if sendRegistration(ctx, c, n.keys()) != nil {
		return lost
	}
	go keepAlive(ctx, c)
	go func() {
		t := time.NewTicker(heartbeat)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-h.update:
			case <-t.C:
			}
			if sendRegistration(ctx, c, n.keys()) != nil {
				c.CloseNow()
				return
			}
		}
	}()
	for {
		var msg notice
		if wsjson.Read(ctx, c, &msg) != nil {
			return lost
		}
		if msg.Ready {
			n.mu.Lock()
			// A heartbeat also receives Ready. Only wake the UI on a transition.
			if n.share == h && !h.online {
				h.online = true
				h.relayWarning = ""
				n.notify()
			}
			n.mu.Unlock()
			continue
		}
		if !validID(msg.Ticket) {
			return lost
		}
		select {
		case n.slots <- struct{}{}:
			go func(ticket string) {
				socket, err := h.route.socket(h.ctx, "accept", n.identity.id, h.token, ticket)
				if err != nil {
					<-n.slots
					return
				}
				n.serve(h, wrapSocket(h.ctx, socket))
			}(msg.Ticket)
		default:
		}
	}
}

// A small length-delimited greeting precedes HTTP/2. The proof is only sent
// after the pinned mutual TLS handshake, including for a LAN connection.
type greeting struct {
	Device Device
	Proof  string
	Pair   bool
}
type welcome struct {
	Proof string
	Error string
}

func writeHello(w io.Writer, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	if len(b) > 4096 {
		return errLink
	}
	header := binary.BigEndian.AppendUint16(nil, uint16(len(b)))
	_, err = w.Write(append(header, b...))
	return err
}
func readHello(r io.Reader, v any) error {
	var size [2]byte
	if _, err := io.ReadFull(r, size[:]); err != nil {
		return err
	}
	l := binary.BigEndian.Uint16(size[:])
	if l == 0 || l > 4096 {
		return errLink
	}
	b := make([]byte, l)
	if _, err := io.ReadFull(r, b); err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}
func match(a, b string) bool {
	return validID(a) && validID(b) && subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}
func (n *Node) eligible(h *sharing, id string) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	a, ok := n.state.Authorized[id]
	now := time.Now().Unix()
	return n.share == h && (ok && (a.Expires == 0 || a.Expires > now) || n.invite != nil && n.invite.Expires > now)
}
func (n *Node) authenticate(h *sharing, hello greeting, peer string, conn net.Conn) (string, error) {
	if hello.Device.ID != peer || !validName(hello.Device.Name) || len(hello.Device.OS) > 24 {
		return "", errDenied
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.share != h {
		return "", errDenied
	}
	if !hello.Pair {
		a, ok := n.state.Authorized[peer]
		if !ok || !match(a.Proof, hello.Proof) || a.Expires != 0 && a.Expires <= time.Now().Unix() {
			return "", errDenied
		}
		if a.Expires != 0 {
			a.Expires = 0
			if err := n.authorize(a, ""); err != nil {
				return "", err
			}
			n.notify() // The first connection completed an offline grant.
		}
		session := n.sessions[conn]
		session.peer = peer
		n.sessions[conn] = session
		return "", nil
	}
	inv := n.invite
	if inv == nil || inv.Expires <= time.Now().Unix() || !match(inv.Proof, hello.Proof) || n.pending != nil {
		return "", errDenied
	}
	request := &confirmation{Approval{hello.Device, inv.Expires}, make(chan bool, 1)}
	n.pending = request
	n.notify()
	n.mu.Unlock()
	timer := time.NewTimer(time.Until(time.Unix(inv.Expires, 0)))
	defer timer.Stop()
	// A client can cancel while the user is reading the fingerprint. No
	// other client data is legal until we return the one-shot welcome.
	disconnected := make(chan struct{})
	go func() { var one [1]byte; _, _ = conn.Read(one[:]); close(disconnected) }()
	accepted := false
	select {
	case <-disconnected:
	case accepted = <-request.answer:
	case <-timer.C:
	case <-h.ctx.Done():
	}
	n.mu.Lock()
	if n.pending != request || n.invite != inv || n.share != h {
		return "", errDenied
	}
	n.clearInvite()
	if !accepted || inv.Expires <= time.Now().Unix() {
		return "", errDenied
	}
	proof := randomID()
	if err := n.authorize(credential{Device: hello.Device, Proof: proof}, ""); err != nil {
		return "", err
	}
	return proof, nil
}
func (n *Node) serve(h *sharing, raw net.Conn) {
	defer func() { _ = raw.Close(); n.mu.Lock(); delete(n.sessions, raw); n.mu.Unlock(); <-n.slots }()
	n.mu.Lock()
	if n.share != h {
		n.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(h.ctx)
	defer cancel()
	n.sessions[raw] = peerSession{stop: cancel}
	n.mu.Unlock()
	_ = raw.SetDeadline(time.Now().Add(15 * time.Second))
	conn := tls.Server(raw, n.identity.tlsConfig(true, func(id string) bool { return n.eligible(h, id) }))
	if conn.HandshakeContext(h.ctx) != nil {
		return
	}
	peer := hex.EncodeToString(conn.ConnectionState().PeerCertificates[0].PublicKey.(ed25519.PublicKey))
	var hello greeting
	if readHello(conn, &hello) != nil {
		return
	}
	if hello.Pair {
		_ = raw.SetDeadline(time.Now().Add(inviteTTL))
	}
	proof, err := n.authenticate(h, hello, peer, raw)
	_ = raw.SetDeadline(time.Now().Add(8 * time.Second))
	if err != nil {
		_ = writeHello(conn, welcome{Error: errDenied.Error()})
		return
	}
	if writeHello(conn, welcome{Proof: proof}) != nil || hello.Pair {
		return
	}
	_ = raw.SetDeadline(time.Time{})
	server := http2.Server{MaxConcurrentStreams: 32, MaxUploadBufferPerConnection: 1 << 20, MaxUploadBufferPerStream: 128 << 10, ReadIdleTimeout: heartbeat, PingTimeout: 8 * time.Second, WriteByteTimeout: 30 * time.Second}
	server.ServeConn(conn, &http2.ServeConnOpts{Context: ctx, BaseConfig: &http.Server{MaxHeaderBytes: 8192}, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n.mu.Lock()
		a, ok := n.state.Authorized[peer]
		allowed := ok && n.share == h && a.Proof == hello.Proof && n.sessions[raw].peer == peer
		n.mu.Unlock()
		if !allowed {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		n.handleRPC(peer, w, r)
	})})
}
