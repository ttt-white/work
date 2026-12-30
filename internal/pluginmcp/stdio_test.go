package pluginmcp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestStdioForwardsRPCWithPrivateCredentialAndSkipsNotifications(t *testing.T) {
	count := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count++
		if r.URL.Path != "/mcp" || r.Header.Get("Authorization") != "Bearer private" {
			t.Error("wrong connection")
		}
		var in map[string]any
		_ = json.NewDecoder(r.Body).Decode(&in)
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": in["id"], "result": map[string]any{"tools": []any{}}})
	}))
	defer server.Close()
	t.Setenv("WORK_PLUGIN_MCP_ENDPOINT", server.URL+"/mcp")
	t.Setenv("WORK_PLUGIN_MCP_TOKEN", "private")
	var out, failed bytes.Buffer
	code := CLI(context.Background(), []string{"--stdio"}, strings.NewReader("{\"method\":\"notifications/initialized\"}\n{\"id\":1,\"method\":\"tools/list\"}\n"), &out, &failed)
	if code != 0 || count != 1 || !json.Valid(bytes.TrimSpace(out.Bytes())) || failed.Len() != 0 {
		t.Fatal(code, count, out.String(), failed.String())
	}
	for _, endpoint := range []string{"https://127.0.0.1:1/mcp", "http://example.com/mcp", server.URL + "/other"} {
		if _, err := Forward(context.Background(), endpoint, "private", []byte("{}")); err == nil {
			t.Fatal(endpoint)
		}
	}
}
