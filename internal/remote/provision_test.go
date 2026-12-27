package remote

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProvisionRelay(t *testing.T) {
	secret := randomID()
	relay, err := NewRelay(secret, 12, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewTLSServer(relay)
	defer server.Close()
	defer relay.Close()
	address := strings.TrimPrefix(server.URL, "https://")
	hash := sha256.Sum256(server.Certificate().Raw)
	pin := hex.EncodeToString(hash[:])
	store := &memoryStore{}
	for _, tc := range []struct{ address, pin, token string }{
		{address, "", secret}, {address, randomID(), secret},
		{address, pin, randomID()}, {address, pin, "too short"},
		{"ws://" + address, pin, secret}, {address, pin, secret + "\nextra"},
	} {
		err := ProvisionRelay(t.Context(), store, tc.address, tc.pin, tc.token)
		if err == nil || strings.Contains(err.Error(), secret) || store.raw != nil {
			t.Fatal("invalid settings leaked data or initialized a host")
		}
	}
	if err = ProvisionRelay(t.Context(), store, address, strings.ToUpper(pin), secret+"\r\n"); err != nil {
		t.Fatal(err)
	}
	first := bytes.Clone(store.raw)
	if err = ProvisionRelay(t.Context(), store, address, pin, secret); err == nil || !bytes.Equal(first, store.raw) {
		t.Fatal("existing identity changed")
	}
	host := testNode(t, store)
	eventually(t, func() bool { return host.Status().RelayOnline })
	s := host.Status()
	public, _ := json.Marshal(s)
	if !s.Settings.Enabled || s.Settings.Mode != "relay" || s.Settings.Relay != "wss://"+address || s.Settings.Pin != pin ||
		!s.HasToken || bytes.Contains(public, []byte(secret)) || len(s.Addresses) != 0 || len(s.Authorized) != 0 || s.InviteExpires != 0 {
		t.Fatal("provisioned node should be relay-only, without grants or a pending invite")
	}
	client := testNode(t, &memoryStore{})
	_, grant := testGrant(t, host, client)
	id := testPair(t, client, grant)
	testEcho(t, client, id, false)
}
