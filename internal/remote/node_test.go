package remote

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type memoryStore struct{ raw []byte }

func (s *memoryStore) Load() ([]byte, error) { return s.raw, nil }
func (s *memoryStore) Save(b []byte) error   { s.raw = bytes.Clone(b); return nil }

type testHandler struct{ calls atomic.Int32 }

func (h *testHandler) Handle(_ context.Context, _, m string, args json.RawMessage) (any, error) {
	h.calls.Add(1)
	if m != "echo" {
		return nil, errors.New("unknown method")
	}
	return args, nil
}
func (*testHandler) Detach(string) {}
func testNode(t *testing.T, s *memoryStore) *Node {
	t.Helper()
	n, err := New(s, &testHandler{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(n.Close)
	return n
}
func eventually(t *testing.T, f func() bool) {
	t.Helper()
	limit := time.Now().Add(9 * time.Second)
	for !f() {
		if time.Now().After(limit) {
			t.Fatal("timed out")
		}
		time.Sleep(10 * time.Millisecond)
	}
}
func testLAN(t *testing.T, n *Node) {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := l.Addr().(*net.TCPAddr).Port
	l.Close()
	if err = n.Configure(Settings{Enabled: true, Name: "公司电脑", Mode: "lan", Port: port}, ""); err != nil {
		t.Fatal(err)
	}
	n.mu.Lock()
	n.share.route.LAN = []string{"127.0.0.1:" + strconv.Itoa(port)}
	n.mu.Unlock()
}
func testGrant(t *testing.T, host, client *Node) (string, string) {
	t.Helper()
	request, err := client.Request()
	if err != nil {
		t.Fatal(err)
	}
	auth, err := host.Grant(request)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = host.Grant(request); err == nil {
		t.Fatal("reused request")
	}
	return request, auth
}
func testPair(t *testing.T, c *Node, auth string) string {
	t.Helper()
	id, err := c.Pair(t.Context(), "Office", auth)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	if err = c.Wait(ctx, id); err != nil {
		t.Fatalf("pair: %v %+v", err, c.Status().Hosts)
	}
	return id
}
func testEcho(t *testing.T, c *Node, id string, bulk bool) {
	t.Helper()
	data := json.RawMessage(`["机密文件 ` + strings.Repeat("x", 256<<10) + `"]`)
	out, err := c.Call(t.Context(), id, "echo", data, bulk)
	if err != nil || !bytes.Equal(out, data) {
		t.Fatalf("echo: %v, got %d bytes", err, len(out))
	}
}
func TestLANGrantRestartRevoke(t *testing.T) {
	host := testNode(t, &memoryStore{})
	testLAN(t, host)
	storage := &memoryStore{}
	c := testNode(t, storage)
	_, grant := testGrant(t, host, c)
	if _, err := testNode(t, &memoryStore{}).Pair(t.Context(), "", grant); err == nil {
		t.Fatal("wrong device accepted")
	}
	id := testPair(t, c, grant)
	testEcho(t, c, id, false)
	testEcho(t, c, id, true)
	if _, err := c.Pair(t.Context(), "", grant); err == nil {
		t.Fatal("grant reused")
	}
	c.Close()
	c = testNode(t, storage)
	eventually(t, func() bool { return c.Status().Hosts[0].Connected })
	testEcho(t, c, id, false)
	if err := host.Revoke(c.Status().Self.ID); err != nil {
		t.Fatal(err)
	}
	c.Reconnect(id)
	eventually(t, func() bool { return !c.Status().Hosts[0].Connected })
	if _, err := c.Call(t.Context(), id, "echo", nil, false); !errors.Is(err, ErrOffline) {
		t.Fatal(err)
	}
}
func TestWorkPairLinks(t *testing.T) {
	client := testNode(t, &memoryStore{})
	request, err := client.Request()
	if err != nil || !strings.HasPrefix(request, "work://pair/v1#") {
		t.Fatalf("expected a Work pairing link: %v", err)
	}
	for _, scheme := range []string{"work", "chat"} {
		link := scheme + strings.TrimPrefix(request, "work")
		p, err := parseLink(link, time.Now())
		if err != nil || p.Device.ID != client.Status().Self.ID {
			t.Fatalf("failed to read %s link: %v", scheme, err)
		}
	}
	if _, err := parseLink("other"+strings.TrimPrefix(request, "work"), time.Now()); !errors.Is(err, errLink) {
		t.Fatal("accepted an unknown scheme")
	}
}

func TestPairExpiryCancelAndTamper(t *testing.T) {
	h := testNode(t, &memoryStore{})
	testLAN(t, h)
	c := testNode(t, &memoryStore{})
	link, _ := h.Invite()
	if _, err := parseLink(link, time.Now().Add(inviteTTL)); !errors.Is(err, errExpired) {
		t.Fatal(err)
	}
	if _, err := parseLink(link+"A", time.Now()); err == nil {
		t.Fatal("altered link accepted")
	}
	req, grant := testGrant(t, h, c)
	if _, err := parseLink(req, time.Now().Add(requestTTL)); !errors.Is(err, errExpired) {
		t.Fatal(err)
	}
	if err := c.CancelPair("request"); err != nil {
		t.Fatal(err)
	}
	if _, err := c.Pair(t.Context(), "", grant); err == nil {
		t.Fatal("cancelled request accepted")
	}
}
func TestImmediatePairAndDuplicate(t *testing.T) {
	h := testNode(t, &memoryStore{})
	testLAN(t, h)
	c := testNode(t, &memoryStore{})
	link, _ := h.Invite()
	result := make(chan error, 1)
	go func() { _, err := c.Pair(t.Context(), "", link); result <- err }()
	eventually(t, func() bool { return h.Status().Pending != nil })
	if err := h.Decide(c.Status().Self.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	if _, err := c.Pair(t.Context(), "", link); err == nil {
		t.Fatal("invite reused")
	}
	eventually(t, func() bool { return c.Status().Hosts[0].Connected })
	conn, err := c.channel(t.Context(), h.Status().Self.ID, false, 0)
	if err != nil {
		t.Fatal(err)
	}
	id := randomID()
	if _, err := conn.call(t.Context(), id, "echo", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.call(t.Context(), id, "echo", nil); err == nil {
		t.Fatal("duplicate accepted")
	}
	if h.handler.(*testHandler).calls.Load() != 1 {
		t.Fatal("handler repeated")
	}
}
func TestRelayHostStatusChanges(t *testing.T) {
	secret := randomID()
	relay, err := NewRelay(secret, 8, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewTLSServer(relay)
	defer srv.Close()
	defer relay.Close()
	sum := sha256.Sum256(srv.Certificate().Raw)
	s := Settings{Enabled: true, Mode: "relay", Name: "office", Port: 48989, Relay: "wss" + strings.TrimPrefix(srv.URL, "https"), Pin: hex.EncodeToString(sum[:])}
	host := testNode(t, &memoryStore{})
	changes := make(chan Status, 1)
	go host.WatchChanges(func() {
		select {
		case changes <- host.Status():
		case <-t.Context().Done():
		}
	})
	// The settings screen consumes events, not a tight polling loop.
	await := func(online, warning bool) {
		t.Helper()
		timeout := time.After(4 * time.Second)
		for {
			select {
			case status := <-changes:
				if status.RelayOnline == online && (status.Warning != "") == warning {
					return
				}
			case <-timeout:
				t.Fatalf("no relay status notification: want online=%t warning=%t, actual status online=%t warning=%t", online, warning, host.Status().RelayOnline, host.Status().Warning != "")
			}
		}
	}
	await(false, false)
	if err = host.Configure(s, randomID()); err != nil {
		t.Fatal(err)
	}
	await(false, true)
	if err = host.Configure(s, secret); err != nil {
		t.Fatal(err)
	}
	await(true, false)
	relay.Close()
	await(false, true)
}

func TestAutoRelayIndependentWarnings(t *testing.T) {
	secret := randomID()
	relay, err := NewRelay(secret, 8, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewTLSServer(relay)
	defer srv.Close()
	defer relay.Close()
	sum := sha256.Sum256(srv.Certificate().Raw)
	// Reserve the same wildcard address as the LAN listener. Some systems
	// allow a wildcard bind alongside an existing loopback-only listener.
	occupied, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatal(err)
	}
	defer occupied.Close()
	s := Settings{Enabled: true, Mode: "auto", Name: "office", Port: occupied.Addr().(*net.TCPAddr).Port,
		Relay: "wss" + strings.TrimPrefix(srv.URL, "https"), Pin: hex.EncodeToString(sum[:])}
	host := testNode(t, &memoryStore{})
	if err = host.Configure(s, randomID()); err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool { return strings.Contains(host.Status().Warning, "中继密钥不正确") })
	checkLAN := func() {
		t.Helper()
		status := host.Status()
		if len(status.Addresses) != 0 || !strings.Contains(status.Warning, "局域网监听失败") {
			t.Fatalf("missing LAN error: %q", status.Warning)
		}
	}
	checkLAN()
	if err = host.Configure(s, secret); err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool { return host.Status().RelayOnline })
	checkLAN()
	if strings.Contains(host.Status().Warning, "中继密钥不正确") {
		t.Fatal("stale relay error after reconnect")
	}
	if _, err = host.Invite(); err != nil {
		t.Fatal(err)
	}
	s.Name = "renamed"
	if err = host.Configure(s, ""); err != nil {
		t.Fatal(err)
	}
	if status := host.Status(); !status.RelayOnline || status.InviteExpires == 0 {
		t.Fatal("renaming with a LAN warning interrupted the working relay")
	}
	s.Mode = "relay"
	if err = host.Configure(s, ""); err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool { return host.Status().RelayOnline })
	if host.Status().Warning != "" {
		t.Fatal("stale LAN warning in relay-only mode")
	}
}

func TestRelayEndToEnd(t *testing.T) {
	secret := randomID()
	relay, err := NewRelay(secret, 16, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	defer relay.Close()
	var current atomic.Pointer[Relay]
	current.Store(relay)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { current.Load().ServeHTTP(w, r) }))
	defer srv.Close()
	sum := sha256.Sum256(srv.Certificate().Raw)
	route := Route{Relay: "wss" + strings.TrimPrefix(srv.URL, "https"), Pin: hex.EncodeToString(sum[:])}
	bad := route
	bad.Pin = randomID()
	if _, err = bad.socket(t.Context(), "register", randomID(), secret, ""); !errors.Is(err, errPin) {
		t.Fatal(err)
	}
	if _, err = route.socket(t.Context(), "register", randomID(), randomID(), ""); err == nil {
		t.Fatal("wrong deployment key")
	}
	host := testNode(t, &memoryStore{})
	c := testNode(t, &memoryStore{})
	if err = host.Configure(Settings{Enabled: true, Mode: "relay", Name: "office", Port: 48989, Relay: route.Relay, Pin: route.Pin}, secret); err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool { return host.Status().RelayOnline })
	_, grant := testGrant(t, host, c)
	if strings.Contains(grant, secret) {
		t.Fatal("deployment key in grant")
	}
	id := testPair(t, c, grant)
	testEcho(t, c, id, false)
	testEcho(t, c, id, true)
	previous := c.Status().Hosts[0].Generation
	next, _ := NewRelay(secret, 16, 8<<20)
	defer next.Close()
	current.Store(next)
	relay.Close()
	c.Reconnect(id)
	eventually(t, func() bool { return !c.Status().Hosts[0].Connected })
	eventually(t, func() bool { return c.Status().Hosts[0].Connected })
	before := host.handler.(*testHandler).calls.Load()
	for _, bulk := range []bool{false, true} {
		if _, err := c.CallAtGeneration(t.Context(), id, "echo", nil, bulk, previous); !errors.Is(err, ErrOffline) {
			t.Fatalf("stale browser request accepted after relay restart: %v", err)
		}
	}
	if host.handler.(*testHandler).calls.Load() != before {
		t.Fatal("stale request reached host")
	}
	testEcho(t, c, id, false)
}
func TestCancelInstantApproval(t *testing.T) {
	host := testNode(t, &memoryStore{})
	testLAN(t, host)
	c := testNode(t, &memoryStore{})
	link, err := host.Invite()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	result := make(chan error, 1)
	go func() { _, err := c.Pair(ctx, "", link); result <- err }()
	eventually(t, func() bool { return host.Status().Pending != nil })
	cancel()
	if <-result == nil {
		t.Fatal("cancelled pairing accepted")
	}
	eventually(t, func() bool { return host.Status().Pending == nil })
	if len(host.Status().Authorized) != 0 || host.Status().InviteExpires != 0 {
		t.Fatal("cancelled pairing still active")
	}
}

func TestRelayLowBandwidthAndAutoFallback(t *testing.T) {
	secret := randomID()
	relay, err := NewRelay(secret, 8, 375000)
	if err != nil {
		t.Fatal(err)
	}
	defer relay.Close()
	server := httptest.NewTLSServer(relay)
	defer server.Close()
	fp := sha256.Sum256(server.Certificate().Raw)
	host := testNode(t, &memoryStore{})
	client := testNode(t, &memoryStore{})
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	if err = host.Configure(Settings{Name: "office", Port: port, Enabled: true, Mode: "auto", Relay: "wss" + strings.TrimPrefix(server.URL, "https"), Pin: hex.EncodeToString(fp[:])}, secret); err != nil {
		t.Fatal(err)
	}
	eventually(t, func() bool { return host.Status().RelayOnline })
	host.mu.Lock()
	host.share.route.LAN = []string{"127.0.0.1:1"}
	host.mu.Unlock()
	// Attempt a join immediately, without waiting for another registration heartbeat.
	link, err := host.Invite()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() { _, err := client.Pair(ctx, "", link); result <- err }()
	eventually(t, func() bool { return host.Status().Pending != nil })
	if err = host.Decide(client.Status().Self.ID, true); err != nil {
		t.Fatal(err)
	}
	if err = <-result; err != nil {
		t.Fatal(err)
	}
	id := host.Status().Self.ID
	if err = client.Wait(ctx, id); err != nil {
		t.Fatal(err)
	}
	if client.Status().Hosts[0].Via != "relay" {
		t.Fatal("auto fallback failed")
	}
	payload := json.RawMessage("[\"" + strings.Repeat("a", 512<<10) + "\"]")
	go func() {
		reply, e := client.Call(ctx, id, "echo", payload, true)
		if e == nil && !bytes.Equal(reply, payload) {
			e = errors.New("corrupt file")
		}
		result <- e
	}()
	eventually(t, func() bool { client.mu.Lock(); defer client.mu.Unlock(); return client.clients[id].bulk != nil })
	start := time.Now()
	for range 3 {
		if _, err = client.Call(ctx, id, "echo", nil, false); err != nil {
			t.Fatal(err)
		}
	}
	t.Logf("3 interactive round trips alongside 512 KiB upload at 3 Mbps: %s", time.Since(start))
	select {
	case err = <-result:
		t.Fatalf("interactive RPCs waited behind bulk transfer: %v", err)
	default:
	}
	if err = <-result; err != nil {
		t.Fatal(err)
	}
}
