//go:build !js

package remote

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"golang.org/x/time/rate"
)

// MobileGateway adapts the browser's first frame to the native join headers.
// It can only join a single, operator-pinned loopback relay on behalf of a
// device. It has no registration path, shared secret or RPC implementation.
type MobileGateway struct {
	origin    string
	route     Route
	slots     chan struct{}
	joins     *rate.Limiter
	bandwidth *rate.Limiter
}

func NewMobileGateway(origin string, localRelay Route, connections, bytesPerSecond int) (*MobileGateway, error) {
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || origin != "https://"+u.Host {
		return nil, errors.New("expected a single HTTPS origin")
	}
	upstream, err := url.Parse(localRelay.Relay)
	if err != nil || localRelay.validate() != nil || !validID(localRelay.Pin) || len(localRelay.LAN) != 0 {
		return nil, errors.New("expected a pinned relay")
	}
	addr, err := netip.ParseAddr(upstream.Hostname())
	if err != nil || !addr.IsLoopback() || addr.Zone() != "" {
		return nil, errors.New("relay must use a loopback IP")
	}
	if connections < 2 || connections > 256 || bytesPerSecond < maxFrame {
		return nil, errors.New("invalid gateway limits")
	}
	return &MobileGateway{origin: origin, route: localRelay, slots: make(chan struct{}, connections), joins: rate.NewLimiter(5, 16), bandwidth: rate.NewLimiter(rate.Limit(bytesPerSecond), maxFrame)}, nil
}

func (g *MobileGateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet || r.URL.RequestURI() != MobilePath || len(r.Header.Values("Origin")) != 1 || r.Header.Get("Origin") != g.origin || !strings.EqualFold("https://"+r.Host, g.origin) {
		rejectUpgrade(w, http.StatusForbidden)
		return
	}
	if !g.joins.Allow() {
		rejectUpgrade(w, http.StatusTooManyRequests)
		return
	}
	select {
	case g.slots <- struct{}{}:
		defer func() { <-g.slots }()
	default:
		rejectUpgrade(w, http.StatusServiceUnavailable)
		return
	}
	client, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer client.CloseNow()
	client.SetReadLimit(512)
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	var hello mobileJoin
	err = wsjson.Read(ctx, client, &hello)
	cancel()
	if err != nil || !validID(hello.ID) || !validID(hello.Token) {
		return
	}
	status := "ready"
	if hello.Pin != "" && !match(hello.Pin, g.route.Pin) {
		status = "pin"
	} else {
		upstream, e := g.route.socket(r.Context(), "join", hello.ID, hello.Token, "")
		switch {
		case e == nil:
			defer upstream.CloseNow()
			if sendMobileStatus(r.Context(), client, status) {
				client.SetReadLimit(maxFrame)
				forward(r.Context(), client, upstream, g.bandwidth)
			}
			return
		case errors.Is(e, errUnregistered):
			status = "denied"
		case errors.Is(e, errPin):
			status = "pin"
		default:
			status = "unavailable"
		}
	}
	if sendMobileStatus(r.Context(), client, status) {
		_ = client.Close(websocket.StatusNormalClosure, "")
	}
}
func sendMobileStatus(ctx context.Context, c *websocket.Conn, status string) bool {
	write, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	return wsjson.Write(write, c, mobileReply{Status: status}) == nil
}
