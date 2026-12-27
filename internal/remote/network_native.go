//go:build !js

package remote

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"net/http"
	"time"

	"github.com/coder/websocket"
)

func (r Route) socket(ctx context.Context, role, id, token, ticket string) (*websocket.Conn, error) {
	if r.Relay == "" || r.validate() != nil {
		return nil, errLink
	}
	cfg := &tls.Config{MinVersion: tls.VersionTLS12}
	if r.Pin != "" {
		cfg.InsecureSkipVerify = true // Exact leaf certificate pin replaces CA validation.
		cfg.VerifyConnection = func(s tls.ConnectionState) error {
			if len(s.PeerCertificates) == 0 {
				return errPin
			}
			cert := s.PeerCertificates[0]
			hash := sha256.Sum256(cert.Raw)
			if hex.EncodeToString(hash[:]) != r.Pin || time.Now().Before(cert.NotBefore) || time.Now().After(cert.NotAfter) {
				return errPin
			}
			return nil
		}
	}
	transport := &http.Transport{TLSClientConfig: cfg, Proxy: http.ProxyFromEnvironment, TLSHandshakeTimeout: 8 * time.Second}
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	headers := http.Header{"Chat-Role": {role}, "Chat-Host": {id}, "Authorization": {"Bearer " + token}, "Chat-Ticket": {ticket}}
	attempt, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	c, resp, err := websocket.Dial(attempt, r.Relay+RelayPath, &websocket.DialOptions{HTTPClient: client, HTTPHeader: headers})
	if err != nil {
		if errors.Is(err, errPin) {
			return nil, errPin
		}
		if resp != nil && resp.StatusCode == http.StatusForbidden {
			if role == "register" {
				return nil, errors.New("中继密钥不正确")
			}
			return nil, errUnregistered
		}
		return nil, errors.New("中继连接失败，请检查网络、地址和 HTTPS 证书")
	}
	c.SetReadLimit(maxFrame)
	return c, nil
}

func (c *relaySocket) Close() error { return c.socket.CloseNow() }
