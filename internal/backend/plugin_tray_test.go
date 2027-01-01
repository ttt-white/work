package backend

import (
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"
	"ttjl/work/internal/plugins"
)

func trayFixture(t *testing.T) (*PluginService, *pluginWorker) {
	s := pluginTestService(t)
	m := plugins.Manifest{Key: "local.tray", Hash: "v1", Name: "监听插件", Execution: "trusted-worker", Service: &plugins.PluginServiceSpec{Scope: "application"}, Items: []plugins.Contribution{
		{Kind: "commands", ID: "listen.start", Title: "启动"}, {Kind: "trayItems", ID: "start", Title: "启动监听", Command: "listen.start"},
	}}
	ctx, cancel := context.WithCancel(s.ctx)
	t.Cleanup(cancel)
	w := &pluginWorker{owner: s, manifest: m, application: true, ctx: ctx, cancel: cancel, commands: map[string]bool{"listen.start": true}}
	s.workers[m.Key] = w
	s.db.Installed[m.Key] = PluginInstall{Current: plugins.Release{Manifest: m}, Enabled: true, Trusted: true}
	return s, w
}

func trayRequest(t *testing.T, w *pluginWorker) map[string]any {
	t.Helper()
	select {
	case raw := <-w.outgoing:
		return raw.(map[string]any)
	case <-time.After(2 * time.Second):
		t.Fatal("Worker request did not arrive")
		return nil
	}
}

func trayReply(w *pluginWorker, request map[string]any, reply workerPacket) {
	w.mu.Lock()
	ch := w.waiting[request["id"].(int)]
	w.mu.Unlock()
	ch <- reply
}

func TestTrayCommandExecutionAndErrorFeedback(t *testing.T) {
	s, w := trayFixture(t)
	w.outgoing = make(chan any, 4)
	w.waiting = map[int]chan workerPacket{}
	group := s.buildTrayLocked().groups[0]
	entry := group.items[0]
	done := make(chan struct{})
	go func() { s.invokeTray(group, entry); close(done) }()
	request := trayRequest(t, w)
	if request["method"] != "command.invoke" || request["params"].(map[string]string)["commandId"] != "listen.start" {
		t.Fatal(request)
	}
	s.invokeTray(group, entry)
	if len(w.outgoing) != 0 {
		t.Fatal("duplicate command was sent")
	}
	trayReply(w, request, workerPacket{Error: "fixture command failure"})
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("menu command did not finish")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	current := s.traySnapshot.Load().groups[0]
	if w.trayBusy || current.problem != "fixture command failure" || !current.items[0].enabled {
		t.Fatal("failed command did not restore the menu", current)
	}
	s.stopLocked(group.key)
	current = s.traySnapshot.Load().groups[0]
	if current.problem != "" || current.items[0].enabled {
		t.Fatal("stopped Worker retained menu state", current)
	}
}

func TestTrayServiceDrainsOnHostShutdown(t *testing.T) {
	s, w := trayFixture(t)
	w.outgoing = make(chan any, 4)
	w.waiting = map[int]chan workerPacket{}
	done := make(chan struct{})
	go func() { s.shutdown(); close(done) }()
	request := trayRequest(t, w)
	if request["method"] != "service.drain" || request["params"].(map[string]string)["reason"] != "quit" {
		t.Fatal(request)
	}
	select {
	case <-done:
		t.Fatal("host stopped before the service drained")
	default:
	}
	trayReply(w, request, workerPacket{Value: json.RawMessage(`{"draining":true}`)})
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("host shutdown did not finish")
	}
	if w.ctx.Err() == nil || len(s.traySnapshot.Load().groups) != 0 {
		t.Fatal("shutdown retained a live service or menu")
	}
}
func TestTrayPatchAndWorkerReset(t *testing.T) {
	s, w := trayFixture(t)
	for _, raw := range []string{`{"id":"missing","title":"x"}`, `{"id":"start","title":"bad\nline"}`, `{"id":"start","enabled":"yes"}`} {
		if _, e := w.updateTrayLocked(json.RawMessage(raw)); e == nil {
			t.Fatal("invalid patch", raw)
		}
	}
	for _, raw := range []string{`{"id":"start","title":"监听中","checked":true}`, `{"id":"start","enabled":false}`} {
		if _, e := w.updateTrayLocked(json.RawMessage(raw)); e != nil {
			t.Fatal(e)
		}
	}
	entry := s.buildTrayLocked().groups[0].items[0]
	if entry.enabled || entry.title != "监听中" || !entry.checked {
		t.Fatal(entry)
	}
	w.cancel()
	entry = s.buildTrayLocked().groups[0].items[0]
	if entry.enabled || entry.title != "启动监听" || entry.checked {
		t.Fatal("stale state after stop", entry)
	}
}
func TestTrayRevalidatesOldMenusAndSerializesClicks(t *testing.T) {
	for _, change := range []string{"duplicate", "hidden", "item-off", "command-off", "disabled", "untrusted", "transition", "draining", "version", "restart", "unregistered", "uninstalled"} {
		t.Run(change, func(t *testing.T) {
			s, w := trayFixture(t)
			before := s.buildTrayLocked().groups[0]
			entry := before.items[0]
			i := s.db.Installed[before.key]
			switch change {
			case "duplicate":
				if _, e := s.reserveTrayLocked(before, entry); e != nil {
					t.Fatal(e)
				}
			case "hidden":
				w.tray = map[string]PluginTrayUpdate{"start": {Visible: new(false)}}
			case "item-off":
				i.DisabledFeatures = map[string]bool{"trayItems/start": true}
			case "command-off":
				i.DisabledFeatures = map[string]bool{"commands/listen.start": true}
			case "disabled":
				i.Enabled = false
			case "untrusted":
				i.Trusted = false
			case "transition":
				i.Transition = &PluginTransition{Action: "disable"}
			case "draining":
				w.draining = true
			case "version":
				i.Current.Manifest.Hash = "v2"
			case "restart":
				s.workers[before.key] = &pluginWorker{owner: s, manifest: w.manifest, application: true, ctx: w.ctx, cancel: w.cancel, commands: w.commands}
			case "unregistered":
				delete(w.commands, "listen.start")
			}
			s.db.Installed[before.key] = i
			if change == "uninstalled" {
				delete(s.db.Installed, before.key)
			}
			if _, e := s.reserveTrayLocked(before, entry); e == nil {
				t.Fatal("old menu was authorized")
			}
		})
	}
}
func TestTrayCapabilityIsApplicationWorkerOnly(t *testing.T) {
	s, w := trayFixture(t)
	i := s.db.Installed[w.manifest.Key]
	if !slices.Contains(availableMethods("worker", i), "tray.update") {
		t.Fatal("missing capability")
	}
	for _, surface := range []string{"panels", "leftSidebar", "customEditors"} {
		if slices.Contains(availableMethods(surface, i), "tray.update") {
			t.Fatal(surface)
		}
	}
	i.Current.Manifest.Service = nil
	if slices.Contains(availableMethods("worker", i), "tray.update") {
		t.Fatal("ordinary worker")
	}
}
