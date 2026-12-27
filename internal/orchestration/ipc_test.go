package orchestration

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestIPCRequestAtDecoderBoundary(t *testing.T) {
	root := t.TempDir()
	stop, err := Serve(t.Context(), root, func(ctx context.Context, _ Command) (json.RawMessage, error) {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-time.After(20 * time.Millisecond):
			return json.RawMessage("true"), nil
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	data, err := os.ReadFile(filepath.Join(root, "endpoint.json"))
	if err != nil {
		t.Fatal(err)
	}
	var ep endpoint
	if err := json.Unmarshal(data, &ep); err != nil {
		t.Fatal(err)
	}
	req := Command{Name: "check", ID: "frame"}
	body, err := json.Marshal(envelope{ep.Token, req})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	for _, size := range []int{255, 256, 257, 512, 1024} {
		req.Cwd = strings.Repeat("a", size-len(body))
		reply, err := Call(ctx, root, req)
		if err != nil || !reply.OK || reply.RequestID != req.ID || string(reply.Result) != "true" {
			t.Errorf("%d-byte request: %+v, %v", size, reply, err)
		}
	}
}

func TestIPCDisconnectCancelsHandler(t *testing.T) {
	root := t.TempDir()
	started, finished := make(chan struct{}), make(chan struct{})
	stop, err := Serve(t.Context(), root, func(ctx context.Context, _ Command) (json.RawMessage, error) {
		close(started)
		<-ctx.Done()
		close(finished)
		return nil, ctx.Err()
	})
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	returned := make(chan error, 1)
	go func() {
		_, err := Call(ctx, root, Command{Name: "wait"})
		returned <- err
	}()
	select {
	case <-started:
		cancel()
	case <-time.After(3 * time.Second):
		t.Fatal("handler did not start")
	}
	select {
	case <-finished:
	case <-time.After(3 * time.Second):
		t.Fatal("handler did not notice the disconnect")
	}
	if err := <-returned; err == nil {
		t.Fatal("disconnected client received a reply")
	}
}
