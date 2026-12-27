//go:build !js

package remote

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

func TestMobileAdmission(t *testing.T) {
	secret := randomID()
	relay, _ := NewRelay(secret, 12, 1<<20)
	defer relay.Close()
	server := httptest.NewTLSServer(relay)
	defer server.Close()
	fp := sha256.Sum256(server.Certificate().Raw)
	route := Route{Relay: "wss" + strings.TrimPrefix(server.URL, "https"), Pin: hex.EncodeToString(fp[:])}
	front := httptest.NewUnstartedServer(nil)
	origin := "https://" + front.Listener.Addr().String()
	g, err := NewMobileGateway(origin, route, 6, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	front.Config.Handler = g
	front.StartTLS()
	defer front.Close()
	for _, bad := range []Route{{Relay: "wss://example.com", Pin: route.Pin}, {Relay: route.Relay}, {Relay: "wss://192.168.1.1", Pin: route.Pin}} {
		if _, err := NewMobileGateway(origin, bad, 6, 1<<20); err == nil {
			t.Fatal("accepted nonlocal or unpinned upstream")
		}
	}
	ctx, stop := context.WithTimeout(t.Context(), 10*time.Second)
	defer stop()
	dial := func(src, path string) (*websocket.Conn, *http.Response, error) {
		return websocket.Dial(ctx, "wss"+strings.TrimPrefix(origin, "https")+path, &websocket.DialOptions{HTTPClient: front.Client(), HTTPHeader: http.Header{"Origin": {src}}})
	}
	for _, bad := range [][2]string{{"", MobilePath}, {"https://example.com", MobilePath}, {origin, MobilePath + "?x=1"}, {origin, RelayPath}} {
		c, res, e := dial(bad[0], bad[1])
		if e == nil || c != nil || res == nil || res.StatusCode != http.StatusForbidden {
			t.Fatal("unexpected admission", e)
		}
	}
	id := randomID()
	grant := randomID()
	registration, err := route.socket(ctx, "register", id, secret, "")
	if err != nil {
		t.Fatal(err)
	}
	defer registration.CloseNow()
	var n notice
	if sendRegistration(ctx, registration, []string{digest(grant)}) != nil || wsjson.Read(ctx, registration, &n) != nil || !n.Ready {
		t.Fatal("registration failed")
	}
	join := func(token, pin, want string) *websocket.Conn {
		c, _, e := dial(origin, MobilePath)
		if e != nil {
			t.Fatal(e)
		}
		t.Cleanup(func() { _ = c.CloseNow() })
		if e = wsjson.Write(ctx, c, mobileJoin{ID: id, Token: token, Pin: pin}); e != nil {
			t.Fatal(e)
		}
		var reply mobileReply
		if e = wsjson.Read(ctx, c, &reply); e != nil || reply.Status != want {
			t.Fatalf("join = %s %v, want %s", reply.Status, e, want)
		}
		return c
	}
	_ = join(grant, randomID(), "pin").CloseNow()
	_ = join(randomID(), route.Pin, "denied").CloseNow()
	c := join(grant, route.Pin, "ready")
	defer c.CloseNow()
	if err = wsjson.Read(ctx, registration, &n); err != nil || !validID(n.Ticket) {
		t.Fatal("missing rendezvous", err)
	}
	peer, err := route.socket(ctx, "accept", id, secret, n.Ticket)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.CloseNow()
	for _, pair := range [][2]*websocket.Conn{{peer, c}, {c, peer}} {
		body := randomID()
		if err = pair[0].Write(ctx, websocket.MessageBinary, []byte(body)); err != nil {
			t.Fatal(err)
		}
		kind, data, e := pair[1].Read(ctx)
		if e != nil || kind != websocket.MessageBinary || string(data) != body {
			t.Fatal("binary forwarding failed", e)
		}
	}
}

func TestMobilePreviewVerifiesOriginKindAndSignature(t *testing.T) {
	d, _ := newIdentity(make([]byte, 32))
	p := pairing{Kind: "invite", Device: Device{ID: d.id, Name: "Mac"}, Nonce: randomID(), Proof: randomID(), Expires: time.Now().Add(time.Minute).Unix(), Route: Route{Relay: "wss://example.com:443", Pin: randomID()}}
	origin := "https://example.com:9443"
	good := d.sign(p)
	if view, e := InspectMobile(good, origin); e != nil || view.Device.ID != d.id {
		t.Fatal(e)
	}
	for _, bad := range []string{"https://other.example", "http://example.com", "https://example.com/foo"} {
		if _, e := InspectMobile(good, bad); e == nil {
			t.Fatal("bad origin accepted")
		}
	}
	if _, e := InspectMobile(good[:28]+"xy"+good[30:], origin); e == nil {
		t.Fatal("bad signature accepted")
	}
	p.Route = Route{LAN: []string{"192.168.1.1:1234"}}
	if _, e := InspectMobile(d.sign(p), origin); e == nil {
		t.Fatal("LAN-only invitation accepted")
	}
	p.Kind = "request"
	if _, e := InspectMobile(d.sign(p), origin); e == nil {
		t.Fatal("request accepted as invite")
	}
}
