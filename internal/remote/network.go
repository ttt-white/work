package remote

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

type Route struct {
	LAN   []string
	Relay string
	Pin   string
}

func localIP(ip netip.Addr) bool { ip = ip.Unmap(); return ip.IsPrivate() || ip.IsLoopback() }
func lanCandidates(port int) []string {
	var addresses []string
	interfaces, _ := net.Interfaces()
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		list, _ := iface.Addrs()
		for _, addr := range list {
			prefix, err := netip.ParsePrefix(addr.String())
			if err != nil || !prefix.Addr().IsPrivate() {
				continue
			}
			addresses = append(addresses, netip.AddrPortFrom(prefix.Addr(), uint16(port)).String())
			if len(addresses) == 12 {
				return addresses
			}
		}
	}
	return addresses
}
func (r Route) validate() error {
	if len(r.LAN) > 12 {
		return errLink
	}
	for _, address := range r.LAN {
		ip, err := netip.ParseAddrPort(address)
		if err != nil || ip.Port() == 0 || !localIP(ip.Addr()) || ip.Addr().Zone() != "" {
			return errLink
		}
	}
	if r.Relay == "" {
		if len(r.LAN) == 0 {
			return errors.New("未找到可用的局域网地址")
		}
		return nil
	}
	if len(r.Relay) > 512 || (r.Pin != "" && !validID(r.Pin)) {
		return errors.New("请填写 64 位 SHA-256 证书指纹")
	}
	u, err := url.Parse(r.Relay)
	if err != nil || u.Scheme != "wss" || u.Hostname() == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return errors.New("请填写中继域名或 wss://主机:端口")
	}
	if u.Port() != "" {
		p, e := strconv.Atoi(u.Port())
		if e != nil || p < 1 || p > 65535 {
			return errors.New("中继端口无效")
		}
	}
	return nil
}
func normalizeRoute(server, pin string) Route {
	s := strings.TrimSuffix(strings.TrimSpace(server), "/")
	if s != "" && !strings.Contains(s, "://") {
		s = "wss://" + s
	}
	return Route{Relay: s, Pin: strings.ReplaceAll(strings.ToLower(strings.TrimSpace(pin)), ":", "")}
}

var errUnregistered = errors.New("主机离线或中继授权失效")
var errPin = errors.New("中继证书指纹不符或已过期，请在服务器核实")

// websocket.NetConn removes its read limit, so reinstate it after adapting.
type relaySocket struct {
	net.Conn
	socket *websocket.Conn
}

func wrapSocket(ctx context.Context, c *websocket.Conn) net.Conn {
	nc := websocket.NetConn(ctx, c, websocket.MessageBinary)
	c.SetReadLimit(maxFrame)
	return &relaySocket{nc, c}
}
func waitRetry(ctx context.Context, delay *time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(*delay):
		*delay = min(30*time.Second, *delay*2)
		return true
	}
}
func sendRegistration(ctx context.Context, c *websocket.Conn, keys []string) error {
	send, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return wsjson.Write(send, c, registration{keys})
}
