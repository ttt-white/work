package backend

import (
	"context"
	"sync"
	"time"
)

// A caller can leave a shared read independently. The final cancellation
// removes the flight immediately so that a refresh never joins a dying scan.
type sharedReads[K comparable, V any] struct {
	mu      sync.Mutex
	pending map[K]*sharedRead[V]
}
type sharedRead[V any] struct {
	ready   chan struct{}
	cancel  context.CancelFunc
	clients int
	value   V
	err     error
}

func (r *sharedReads[K, V]) do(ctx context.Context, key K, read func(context.Context) (V, error)) (V, error) {
	var zero V
	if err := ctx.Err(); err != nil {
		return zero, err
	}
	r.mu.Lock()
	if r.pending == nil {
		r.pending = make(map[K]*sharedRead[V])
	}
	entry := r.pending[key]
	if entry == nil {
		task, cancel := context.WithCancel(context.WithoutCancel(ctx))
		entry = &sharedRead[V]{ready: make(chan struct{}), cancel: cancel}
		r.pending[key] = entry
		go func() {
			defer cancel()
			entry.value, entry.err = read(task)
			r.mu.Lock()
			if r.pending[key] == entry {
				delete(r.pending, key)
			}
			close(entry.ready)
			r.mu.Unlock()
		}()
	}
	entry.clients++
	r.mu.Unlock()
	select {
	case <-entry.ready:
		return entry.value, entry.err
	case <-ctx.Done():
		r.mu.Lock()
		entry.clients--
		if entry.clients == 0 && r.pending[key] == entry {
			delete(r.pending, key)
			entry.cancel()
		}
		r.mu.Unlock()
		return zero, ctx.Err()
	}
}

type portSampler struct {
	scans sharedReads[bool, []localListener]
	mu    sync.Mutex
	at    time.Time
	rows  []localListener
}

func (s *portSampler) read(ctx context.Context) ([]localListener, error) {
	return s.scans.do(ctx, true, func(task context.Context) ([]localListener, error) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if time.Since(s.at) < 2*time.Second {
			return s.rows, nil
		}
		task, cancel := context.WithTimeout(task, 4*time.Second)
		defer cancel()
		rows, err := localListeners(task)
		if err == nil {
			s.rows = rows
			s.at = time.Now()
		}
		return rows, err
	})
}
