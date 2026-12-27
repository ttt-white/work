package remote

import (
	"errors"
	"net/netip"
	"net/url"
	"strings"
	"time"
)

const MobilePath = "/mobile/v1/join"

// Only a per-device join capability crosses the same-origin gateway. Never
// send a deployment secret, pairing link or the inner TLS proof here.
type mobileJoin struct {
	ID    string
	Token string
	Pin   string
}

type mobileReply struct{ Status string }

type MobilePreview struct {
	Device  Device `json:"device"`
	Relay   string `json:"relay"`
	Kind    string `json:"kind"`
	Expires int64  `json:"expires"`
}

// The browser endpoint is fixed by its HTTPS origin. An invitation cannot
// redirect it, including to a private LAN address or a different relay port.
func (r Route) mobileRoute(origin string) error {
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || origin != "https://"+u.Host {
		return errors.New("请使用受信任的 HTTPS 手机入口")
	}
	if r.Relay == "" {
		return errors.New("手机需要公网加密中继，请在主机开启中继后重新生成链接")
	}
	if err := r.validate(); err != nil {
		return err
	}
	relay, err := url.Parse(r.Relay)
	ip, _ := netip.ParseAddr(u.Hostname())
	if err != nil || !strings.EqualFold(relay.Hostname(), u.Hostname()) || (!ip.IsLoopback() && relay.Port() != "" && relay.Port() != "443") {
		return errors.New("此配对链接属于其他中继，请核对手机入口和主机的中继地址")
	}
	return nil
}

// InspectMobile verifies the signature and expiry without initiating a join.
func InspectMobile(link, origin string) (MobilePreview, error) {
	p, err := parseLink(link, time.Now())
	if err != nil {
		return MobilePreview{}, err
	}
	if p.Kind == "request" {
		return MobilePreview{}, errors.New("请粘贴主机生成的配对链接或异地授权")
	}
	if err = p.Route.mobileRoute(origin); err != nil {
		return MobilePreview{}, err
	}
	return MobilePreview{Device: p.Device, Relay: p.Route.Relay, Kind: p.Kind, Expires: p.Expires}, nil
}
