package remote

import (
	"bytes"
	"encoding/base64"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestPairLinkDiagnostics(t *testing.T) {
	host := testNode(t, &memoryStore{})
	now := time.Now()
	invite := pairing{
		Kind: "invite", Device: host.Status().Self, Nonce: randomID(),
		Expires: now.Add(inviteTTL).Unix(), Proof: randomID(),
		Route: Route{LAN: []string{"127.0.0.1:48438"}},
	}
	link := host.identity.sign(invite)
	altered, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(link, linkPrefix))
	if err != nil {
		t.Fatal(err)
	}
	altered[0] ^= 1
	sign := func(change func(*pairing)) string {
		p := invite
		change(&p)
		return host.identity.sign(p)
	}
	for _, tc := range []struct {
		name, link, detail string
	}{
		{"missing prefix", strings.TrimPrefix(link, linkPrefix), "缺少完整的 work://pair/v1#"},
		{"extra characters", link + "。", "内容不完整或包含多余字符"},
		{"invalid device", sign(func(p *pairing) { p.Device.Name = "" }), "设备信息不完整"},
		{"changed signature", linkPrefix + base64.RawURLEncoding.EncodeToString(altered), "内容校验失败"},
		{"unsupported kind", sign(func(p *pairing) { p.Kind = "other" }), "类型不受支持"},
		{"missing proof", sign(func(p *pairing) { p.Proof = "" }), "缺少主机连接凭据"},
		{"missing route", sign(func(p *pairing) { p.Route = Route{} }), "主机连接信息不可用"},
		{"missing recipient", sign(func(p *pairing) { p.Kind = "grant" }), "缺少申请设备信息"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := parseLink(tc.link, now)
			if !errors.Is(err, errLink) || !strings.Contains(err.Error(), tc.detail) {
				t.Fatalf("expected actionable error %q, got %v", tc.detail, err)
			}
			if strings.Contains(err.Error(), invite.Proof) || strings.Contains(err.Error(), tc.link) {
				t.Fatal("diagnostic exposed pairing credentials")
			}
		})
	}
	encoded := strings.TrimPrefix(link, linkPrefix)
	wrapped := "\r\n" + linkPrefix + encoded[:80] + "\r\n" + encoded[80:] + "\r\n"
	if p, err := parseLink(wrapped, now); err != nil || p.Device.ID != invite.Device.ID {
		t.Fatalf("intact link with Windows line endings rejected: %v", err)
	}
}

func TestPairInputDiagnosticsPreserveState(t *testing.T) {
	store := &memoryStore{}
	client := testNode(t, store)
	host := testNode(t, &memoryStore{})
	request, err := client.Request()
	if err != nil {
		t.Fatal(err)
	}
	invite := pairing{
		Kind: "invite", Device: host.Status().Self, Nonce: randomID(),
		Expires: time.Now().Add(inviteTTL).Unix(), Proof: randomID(),
		Route: Route{LAN: []string{"127.0.0.1:48438"}},
	}
	self := invite
	self.Device = client.Status().Self
	before := bytes.Clone(store.raw)
	for _, tc := range []struct {
		name, label, link, detail string
	}{
		{"request", "", request, "这是异地申请"},
		{"self", "", client.identity.sign(self), "这是本机生成的链接"},
		{"name", "bad\nname", host.identity.sign(invite), "服务器名称"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := client.Pair(t.Context(), tc.label, tc.link)
			if err == nil || !strings.Contains(err.Error(), tc.detail) {
				t.Fatalf("expected actionable error %q, got %v", tc.detail, err)
			}
			if !bytes.Equal(before, store.raw) || len(client.Status().Hosts) != 0 {
				t.Fatal("rejected input changed the saved pairing state")
			}
		})
	}
}
