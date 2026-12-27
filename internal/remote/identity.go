package remote

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/big"
	"strings"
	"time"
)

const (
	inviteTTL  = 10 * time.Minute
	requestTTL = 24 * time.Hour
	linkPrefix = "work://pair/v1#"
)

var (
	errExpired = errors.New("配对已过期，请重新生成")
	errLink    = errors.New("无效的 Work 配对链接或设备签名")
	errDenied  = errors.New("设备未授权、授权已撤销或配对已失效")
	ErrOffline = errors.New("远程主机离线，操作未发送")
	ErrUnknown = errors.New("连接中断，操作结果未确认。请检查远程状态，避免重复操作")
)

type identity struct {
	id   string
	key  ed25519.PrivateKey
	cert tls.Certificate
}

func newIdentity(seed []byte) (identity, error) {
	if len(seed) != ed25519.SeedSize {
		return identity{}, errors.New("设备密钥不可用")
	}
	key := ed25519.NewKeyFromSeed(seed)
	pub := key.Public().(ed25519.PublicKey)
	now := time.Now()
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return identity{}, err
	}
	t := &x509.Certificate{SerialNumber: serial, NotBefore: now.Add(-5 * time.Minute), NotAfter: now.AddDate(2, 0, 0), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth}}
	der, err := x509.CreateCertificate(rand.Reader, t, t, pub, key)
	if err != nil {
		return identity{}, err
	}
	return identity{hex.EncodeToString(pub), key, tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}}, nil
}

// TLS proves possession of the device key. Trust is established by the
// out-of-band public key pin, independent of names and public certificate CAs.
func (d identity) tlsConfig(server bool, accept func(string) bool) *tls.Config {
	cfg := &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{d.cert}, SessionTicketsDisabled: true, NextProtos: []string{"chat-v1"}}
	if server {
		cfg.ClientAuth = tls.RequireAnyClientCert
	} else {
		cfg.InsecureSkipVerify = true
	} // Exact device pin verified below.
	cfg.VerifyConnection = func(s tls.ConnectionState) error {
		if s.NegotiatedProtocol != "chat-v1" || len(s.PeerCertificates) != 1 {
			return errDenied
		}
		leaf := s.PeerCertificates[0]
		pub, ok := leaf.PublicKey.(ed25519.PublicKey)
		now := time.Now()
		if !ok || now.Before(leaf.NotBefore) || now.After(leaf.NotAfter) || !accept(hex.EncodeToString(pub)) {
			return errDenied
		}
		return nil
	}
	return cfg
}

type pairing struct {
	Kind    string
	Device  Device
	Expires int64
	Nonce   string
	For     string
	Route   Route
	Proof   string
}

func (d identity) sign(p pairing) string {
	b, _ := json.Marshal(p)
	sig := ed25519.Sign(d.key, b)
	return linkPrefix + base64.RawURLEncoding.EncodeToString(append(sig, b...))
}
func parseLink(link string, now time.Time) (pairing, error) {
	var p pairing
	link = strings.TrimSpace(link)
	encoded, ok := strings.CutPrefix(link, linkPrefix)
	if !ok {
		encoded, ok = strings.CutPrefix(link, "chat://pair/v1#")
	}
	if !ok || len(encoded) > 16384 {
		return p, errLink
	}
	data, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil || len(data) <= ed25519.SignatureSize {
		return p, errLink
	}
	msg := data[ed25519.SignatureSize:]
	if json.Unmarshal(msg, &p) != nil || !validID(p.Device.ID) || !validID(p.Nonce) || !validName(p.Device.Name) {
		return p, errLink
	}
	pub, _ := hex.DecodeString(p.Device.ID)
	if !ed25519.Verify(pub, msg, data[:ed25519.SignatureSize]) {
		return p, errLink
	}
	ttl := requestTTL
	switch p.Kind {
	case "invite":
		ttl = inviteTTL
	case "grant":
		if !validID(p.For) {
			return p, errLink
		}
	case "request":
	default:
		return p, errLink
	}
	if p.Kind != "request" && (!validID(p.Proof) || p.Route.validate() != nil) {
		return p, errLink
	}
	if p.Expires <= now.Unix() || p.Expires > now.Add(ttl+time.Minute).Unix() {
		return p, errExpired
	}
	return p, nil
}
func validName(s string) bool {
	return strings.TrimSpace(s) != "" && len(s) <= 128 && !strings.ContainsAny(s, "\x00\n\r\t")
}
func relayKey(proof string) string { return digest("Chat Relay v1:" + proof) }
