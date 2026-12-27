package backend

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

func TestSharedReadsCancelIndependently(t *testing.T) {
	var r sharedReads[string, int]
	var calls atomic.Int32
	started := make(chan struct{})
	release := make(chan struct{})
	read := func(ctx context.Context) (int, error) {
		if calls.Add(1) == 1 {
			close(started)
		}
		select {
		case <-ctx.Done():
			return 0, ctx.Err()
		case <-release:
			return 42, nil
		}
	}
	first, cancel := context.WithCancel(t.Context())
	defer cancel()
	errc := make(chan error, 1)
	go func() { _, err := r.do(first, "p", read); errc <- err }()
	<-started
	result := make(chan int, 1)
	go func() { n, _ := r.do(t.Context(), "p", read); result <- n }()
	deadline := time.Now().Add(time.Second)
	for {
		r.mu.Lock()
		n := r.pending["p"].clients
		r.mu.Unlock()
		if n == 2 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("second caller missing")
		}
		time.Sleep(time.Millisecond)
	}
	cancel()
	if <-errc != context.Canceled {
		t.Fatal("first read still blocked")
	}
	close(release)
	if <-result != 42 || calls.Load() != 1 {
		t.Fatal("shared read cancelled")
	}
	if n, _ := r.do(t.Context(), "p", read); n != 42 || calls.Load() != 2 {
		t.Fatal("stale result reused")
	}
}
