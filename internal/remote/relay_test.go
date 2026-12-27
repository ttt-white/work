package remote

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRejectedUpgradeReleasesTCPConnection(t *testing.T) {
	relay, err := NewRelay(randomID(), 3, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	defer relay.Close()
	s := httptest.NewTLSServer(relay)
	defer s.Close()
	for _, code := range []int{http.StatusUnauthorized, http.StatusForbidden} {
		req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, s.URL+RelayPath, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Connection", "Upgrade")
		req.Header.Set("Upgrade", "websocket")
		if code == http.StatusForbidden {
			req.Header.Set("Chat-Host", randomID())
			req.Header.Set("Chat-Role", "join")
			req.Header.Set("Authorization", "Bearer "+randomID())
		}
		resp, err := s.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != code || !resp.Close {
			t.Fatalf("expected %d and connection close, got %d close=%v", code, resp.StatusCode, resp.Close)
		}
	}
}
