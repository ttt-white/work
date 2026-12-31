package backend

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"
)

// Keep a panel call pending until the registry has changed. Driving the
// transport directly lets us deliver a reply before the next project sweep.
func TestPluginConnectionLifetime(t *testing.T) {
	for _, test := range []struct{ worker, change string }{
		{"application", "project switched"},
		{"application", "selection renewed"},
		{"application", "trust revoked"},
		{"window", "trust revoked"},
		{"application", "frame replaced"},
		{"window", "frame replaced"},
	} {
		t.Run(test.worker+"/"+test.change, func(t *testing.T) {
			s := pluginTestService(t)
			m := pluginInstallSource(t, s, reactSource(t, true)).Manifest
			ref := pluginTestRef(s, 7, m.Key)
			scope := s.scope(7)
			const instance = "connection-test-page"
			register := func() error {
				_, err := s.registerFrameLocked(7, ref, "leftSidebar", "build", instance, true)
				return err
			}
			if err := register(); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			w := &pluginWorker{application: test.worker == "application", owner: s, manifest: m, scope: scope, ctx: ctx, cancel: cancel,
				outgoing: make(chan any, 8), waiting: map[int]chan workerPacket{}}
			s.workers[m.Key] = w
			done := make(chan workerResult, 1)
			go func() {
				value, err := s.host(ctx, scope, m.Key, m.Hash, "leftSidebar", instance, "plugin.request", json.RawMessage(`{"name":"wait"}`), nil)
				done <- workerResult{value, err}
			}()
			var packet map[string]any
			select {
			case got := <-w.outgoing:
				packet = got.(map[string]any)
			case result := <-done:
				t.Fatal("request was never dispatched", result.err)
			case <-time.After(2 * time.Second):
				t.Fatal("no panel request")
			}
			token, _ := packet["params"].(map[string]any)["connection"].(string)
			if token == "" {
				t.Fatal("missing panel connection")
			}
			read := workerPacket{ID: 1, Method: "storage.get", Params: json.RawMessage(`{"key":"note"}`), Connection: token}
			if _, err := w.hostCall(read); err != nil {
				t.Fatal("live panel lost access", err)
			}
			var err error
			s.mu.Lock()
			switch test.change {
			case "project switched", "selection renewed":
				p := s.app.Projects
				p.Mu.Lock()
				if test.change == "project switched" {
					p.Current = p.Paths[1]
				}
				p.bumpSelection(7)
				p.Mu.Unlock()
			case "trust revoked":
				err = s.manageLocked(m.Key, m.Hash, "untrust-react")
			case "frame replaced":
				s.invalidateFramesLocked(func(f pluginFrame) bool { return f.key == m.Key })
				err = register()
			}
			s.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			write := workerPacket{ID: 2, Method: "storage.set", Params: json.RawMessage(`{"key":"note","value":"stale"}`), Connection: token}
			if _, err := w.hostCall(write); !errors.Is(err, errPluginChanged) || s.db.Private[m.Key]["note"] != "" {
				t.Fatal("stale panel retained write access", err)
			}
			if test.change == "project switched" || test.change == "selection renewed" {
				w.mu.Lock()
				ch := w.waiting[packet["id"].(int)]
				w.mu.Unlock()
				if ch == nil {
					t.Fatal("request ended before late reply")
				}
				ch <- workerPacket{Value: json.RawMessage(`{"output":"private"}`)}
			}
			select {
			case result := <-done:
				raw, _ := result.value.(json.RawMessage)
				if !errors.Is(result.err, errPluginChanged) || len(raw) != 0 {
					t.Fatal("late reply escaped to a stale panel", result)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("request was not cancelled")
			}
			if _, err := w.hostCall(read); !errors.Is(err, errPluginChanged) {
				t.Fatal("connection survived its request", err)
			}
			read.Connection = ""
			if _, err := w.hostCall(read); err != nil {
				t.Fatal("cancelling the panel affected independent Worker calls", err)
			}
		})
	}
}
