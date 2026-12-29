package desktoptest

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func waitSignal(t *testing.T, ch <-chan struct{}) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(4 * time.Second):
		t.Fatal("timed out waiting for native test driver")
	}
}

// Cancellation before dispatch, while waiting for an observation, or while
// a write is already in progress must have distinct, visible outcomes.
func TestDesktopCancellation(t *testing.T) {
	for _, kind := range []string{"queued", "stop", "hidden", "lostGrant", "lostProject", "lostLease", "slowReceipt", "lostReceipt", "switchWindow"} {
		t.Run(kind, func(t *testing.T) {
			m, o, w := setup(t)
			var grant, project atomic.Bool
			grant.Store(true)
			project.Store(true)
			o.Valid = project.Load
			m.granted = grant.Load
			id := observe(t, m, o)
			entered, proceed := make(chan struct{}), make(chan struct{})
			var released atomic.Int32
			var cancelLease context.CancelFunc
			m.acquire = func(ctx context.Context, owner Owner, run string) (context.Context, func(), error) {
				if !owner.same(o) || run == "" {
					t.Error("missing lease owner")
				}
				if kind == "queued" {
					close(entered)
					<-ctx.Done()
					return nil, nil, ctx.Err()
				}
				var lease context.Context
				lease, cancelLease = context.WithCancel(ctx)
				return lease, func() { cancelLease(); released.Add(1) }, nil
			}
			if kind == "slowReceipt" || kind == "lostReceipt" {
				w.beforeAct = func(ctx context.Context) error {
					close(entered)
					select {
					case <-proceed:
					case <-ctx.Done():
					}
					if kind == "lostReceipt" {
						return context.DeadlineExceeded
					}
					return nil
				}
			} else {
				w.beforeRead = func(ctx context.Context) {
					close(entered)
					select {
					case <-proceed:
					case <-ctx.Done():
					}
				}
			}
			ticket, _ := stage(t, m, o, id, sample)
			run := accept(t, m, o, ticket)
			waitSignal(t, entered)
			panel := o
			panel.Frame = "anotherPanel"
			panel.Valid = func() bool { return true }
			var calls, releases int
			releases = 1
			status, category := "stopped", "stopped"
			switch kind {
			case "queued":
				releases = 0
				must(t, m, panel, "runs.stop", object{"runId": run})
			case "stop":
				must(t, m, panel, "runs.stop", object{"runId": run})
			case "hidden":
				m.Detach(o.Frame)
				category = "hidden"
			case "lostGrant":
				grant.Store(false)
				category = "denied"
			case "lostProject":
				project.Store(false)
				category = "hidden"
			case "lostLease":
				cancelLease()
				category = "offline"
			case "slowReceipt":
				calls = 1
				must(t, m, panel, "runs.stop", object{"runId": run})
			case "lostReceipt":
				calls = 1
				status, category = "unknown", "unconfirmed"
			case "switchWindow":
				w.switched = true
				status, category = "failed", "changed"
			}
			close(proceed)
			r := done(t, m, panel, run)
			if r.Status != status || len(w.calls) != calls || w.closed != 1 || int(released.Load()) != releases || m.current != nil {
				t.Fatalf("%+v calls=%v closes=%d releases=%d", r, w.calls, w.closed, released.Load())
			}
			index := 0
			if kind == "slowReceipt" {
				index = 1
				if r.Rows[0].Status != "passed" {
					t.Fatal("lost known receipt")
				}
			}
			if r.Rows[index].Category != category {
				t.Fatalf("expected %s: %+v", category, r)
			}
			for _, row := range r.Rows[1:] {
				if row.Status != "skipped" {
					t.Fatal(row)
				}
			}
			if retry := must(t, m, panel, "runs.get", object{"requestId": "request_0001"}).(Run); retry.ID != run || len(w.calls) != calls {
				t.Fatal("replayed a write")
			}
		})
	}
}

func TestDesktopSchemesAndRevision(t *testing.T) {
	m, o, w := setup(t)
	template := []Template{{"fill", "测试名称"}}
	name := "检查输入"
	p := must(t, m, o, "assets.save", object{"name": name, "steps": template}).(Scheme)
	if p.Revision != 1 || p.ID == "" {
		t.Fatal(p)
	}
	if _, err := invoke(m, o, "assets.save", object{"name": name, "steps": template}); err == nil {
		t.Fatal("duplicate name allowed")
	}
	if _, err := invoke(m, o, "assets.save", object{"name": "新方案", "steps": sample}); err == nil {
		t.Fatal("save accepted transient inputs")
	}
	other := o
	other.Scope = "unrelated"
	if len(must(t, m, other, "assets.list", nil).(object)["items"].([]Scheme)) != 0 {
		t.Fatal("project leaked")
	}
	sid := observe(t, m, o)
	args := object{"sessionId": sid, "steps": sample[:1], "planId": p.ID, "version": 1}
	preview := must(t, m, o, "runs.preview", args).(object)
	incoming := must(t, m, o, "runs.start", object{"requestId": "request_0001", "previewId": preview["previewId"]}).(object)
	update := object{"id": p.ID, "revision": 1, "name": name, "steps": template}
	q := must(t, m, o, "assets.save", update).(Scheme)
	if q.Revision != 2 {
		t.Fatal(q)
	}
	if _, err := m.Resolve(o, incoming["ticket"].(string), "", true); err == nil {
		t.Fatal("stale review accepted")
	}
	for _, method := range []string{"assets.save", "assets.delete"} {
		if _, err := invoke(m, o, method, update); !errors.Is(err, errConflict) {
			t.Fatal(method, err)
		}
	}
	if len(w.calls) != 0 {
		t.Fatal("stale review wrote")
	}
	sid2 := observe(t, m, o)
	must(t, m, o, "desktop.close", object{"sessionId": sid})
	must(t, m, o, "desktop.read", object{"sessionId": sid2})
	args["sessionId"] = sid2
	if _, err := invoke(m, o, "runs.preview", args); !errors.Is(err, errConflict) {
		t.Fatal(err)
	}
	must(t, m, o, "assets.delete", object{"id": p.ID, "revision": 2})
	if len(must(t, m, o, "assets.list", nil).(object)["items"].([]Scheme)) != 0 {
		t.Fatal("not removed")
	}
}

func TestDesktopRecoverRecord(t *testing.T) {
	m, o, w := setup(t)
	ticket, _ := stage(t, m, o, observe(t, m, o), sample[:1])
	dir := m.root
	// Fail only the final write by moving the temporary test directory. A
	// restarted reader has the durable pre-dispatch event, never a retry job.
	w.beforeAct = func(ctx context.Context) error {
		if err := os.Rename(dir, dir+"-saved"); err != nil {
			t.Error(err)
		}
		if err := os.WriteFile(dir, nil, 0600); err != nil {
			t.Error(err)
		}
		return nil
	}
	run := accept(t, m, o, ticket)
	m.wg.Wait()
	r := must(t, m, o, "runs.get", object{"runId": run}).(Run)
	if !r.Unsaved || r.Status != "passed" {
		t.Fatal(r)
	}
	if err := os.Remove(dir); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(dir+"-saved", dir); err != nil {
		t.Fatal(err)
	}
	restarted := New(dir, nil)
	defer restarted.Close()
	old := must(t, restarted, o, "runs.get", object{"runId": run}).(Run)
	if old.Status != "unknown" || old.Rows[0].Category != "unconfirmed" {
		t.Fatal(old)
	}
	must(t, m, o, "desktop.retryRecord", object{"runId": run})
	if v := done(t, m, o, run); v.Status != "passed" || len(w.calls) != 1 {
		t.Fatal(v, w.calls)
	}
	data, e := os.ReadFile(filepath.Join(dir, digest(o.Plugin), digest(o.Scope)+".json"))
	if e != nil || strings.Contains(string(data), "样例") {
		t.Fatal(e)
	}
}

func TestDesktopPagedRead(t *testing.T) {
	m, o, w := setup(t)
	for len(w.controls) < 98 {
		w.controls = append(w.controls, ComputerControl{"提示", "文字", "text"})
	}
	id := selectFixture(t, m, o)
	page := func(cursor int) ComputerView {
		return must(t, m, o, "desktop.read", object{"sessionId": id, "cursor": cursor}).(ComputerView)
	}
	first := page(0)
	if first.Next != 48 || len(first.Controls) != 48 {
		t.Fatal(first)
	}
	if _, e := invoke(m, o, "runs.preview", object{"sessionId": id, "steps": sample}); e == nil {
		t.Fatal("preview before last page")
	}
	if _, e := invoke(m, o, "desktop.read", object{"sessionId": id, "cursor": 96}); e == nil {
		t.Fatal("skipped a page")
	}
	if second := page(first.Next); second.Next != 96 || len(second.Controls) != 48 {
		t.Fatal(second)
	}
	if last := page(96); last.Next != 0 || len(last.Controls) != 2 || w.reads != 1 {
		t.Fatal(last, w.reads)
	}
	if _, e := invoke(m, o, "desktop.read", object{"sessionId": id, "cursor": 96}); e == nil {
		t.Fatal("reused cursor")
	}
	must(t, m, o, "runs.preview", object{"sessionId": id, "steps": sample})
}

func TestDesktopActualReviewAndReplay(t *testing.T) {
	m, o, _ := setup(t)
	scheme := must(t, m, o, "assets.save", object{"name": "保存的方案", "steps": []Template{{Action: "fill", Name: "测试名称"}}}).(Scheme)
	session := observe(t, m, o)
	stagePlan := func(steps []Step) object {
		pv := must(t, m, o, "runs.preview", object{"sessionId": session, "planId": scheme.ID, "version": scheme.Revision, "steps": steps}).(object)
		return must(t, m, o, "runs.start", object{"previewId": pv["previewId"], "requestId": "first_req_1234"}).(object)
	}
	unchanged := stagePlan(sample[:1])
	if unchanged["modified"] != false {
		t.Fatal("input incorrectly marked as plan change")
	}
	changed := stagePlan(sample[:2])
	if changed["modified"] != true {
		t.Fatal("edit not shown in approval")
	}
	if _, err := m.Resolve(o, unchanged["ticket"].(string), "", true); err == nil {
		t.Fatal("old preview stayed valid")
	}
	stale := o
	stale.Generation++
	if _, err := m.Resolve(stale, changed["ticket"].(string), "", true); err == nil {
		t.Fatal("stale frame context accepted")
	}
	id := accept(t, m, o, changed["ticket"].(string))
	r := done(t, m, o, id)
	if r.Revision != 1 || !r.Modified || r.Status != "passed" {
		t.Fatal(r)
	}
	first := must(t, m, o, "replay.list", object{"runId": id, "rowId": id, "size": 1}).(object)
	if first["nextCursor"] != 1 || first["total"] != 2 || first["items"].([]object)[0]["seq"] != 1 {
		t.Fatal(first)
	}
	last := must(t, m, o, "replay.list", object{"runId": id, "rowId": id, "size": 1, "cursor": 1}).(object)
	if last["nextCursor"] != nil || last["items"].([]object)[0]["seq"] != 2 {
		t.Fatal(last)
	}
	if _, e := invoke(m, o, "replay.list", object{"runId": id, "rowId": id, "cursor": 3}); e == nil {
		t.Fatal("invalid cursor accepted")
	}
}

func TestDesktopUninstallIsolation(t *testing.T) {
	m, o, w := setup(t)
	second := o
	second.Scope, second.Plugin = "other-scope", "local.other-plugin"
	save := func(owner Owner) {
		must(t, m, owner, "assets.save", object{"name": "本机方案", "steps": []Template{{"press", "提交测试"}}})
	}
	save(o)
	save(second)
	entered, finish := make(chan struct{}), make(chan struct{})
	w.beforeAct = func(context.Context) error { close(entered); <-finish; return nil }
	ticket, _ := stage(t, m, o, observe(t, m, o), sample)
	accept(t, m, o, ticket)
	waitSignal(t, entered)
	err := m.Forget(o.Plugin)
	// The fresh installation can already read its own empty library, while
	// completion of the old action is blocked in the disposable window.
	_, loadErr := invoke(m, o, "assets.list", nil)
	close(finish)
	m.wg.Wait()
	if err != nil || loadErr != nil {
		t.Fatal(err, loadErr)
	}
	if _, e := os.Stat(filepath.Join(m.root, digest(o.Plugin))); !os.IsNotExist(e) {
		t.Fatal("late receipt restored an uninstalled plugin")
	}
	restart := New(m.root, nil)
	defer restart.Close()
	for _, owner := range []Owner{o, second} {
		n := must(t, restart, owner, "assets.list", nil).(object)["total"].(int)
		if (owner.Plugin == o.Plugin && n != 0) || (owner.Plugin == second.Plugin && n != 1) {
			t.Fatalf("wrong plan count: %s %d", owner.Plugin, n)
		}
	}
	if len(w.calls) != 1 || m.current != nil {
		t.Fatal("continued after uninstall")
	}
}
func TestDesktopGrantChangeDuringRequest(t *testing.T) {
	m, o, _ := setup(t)
	var revoked atomic.Bool
	o.Revoked = revoked.Load
	o.Valid = func() bool { revoked.Store(true); return true }
	if _, e := invoke(m, o, "assets.save", object{"name": "过期方案", "steps": []Template{{"press", "提交测试"}}}); !errors.Is(e, errExpired) {
		t.Fatal(e)
	}
	if len(m.projects) != 0 {
		t.Fatal("revoked request opened storage")
	}
}
