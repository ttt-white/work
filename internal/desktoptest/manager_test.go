package desktoptest

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

var sample = []Step{{"fill", "测试名称", "样例", 1}, {"down", "纵向滚动条", "", 2}, {"right", "横向滚动条", "", 3}, {"press", "提交测试", "", 4}, {"check", "操作通过", "", 5}}

type memoryWindow struct {
	controls            []ComputerControl
	truncated, switched bool
	calls               []string
	beforeRead          func(context.Context)
	beforeAct           func(context.Context) error
	reads, closed       int
}

func (w *memoryWindow) read(ctx context.Context) (ComputerView, error) {
	w.reads++
	if w.beforeRead != nil {
		w.beforeRead(ctx)
	}
	if w.switched {
		return ComputerView{}, errWindowChanged
	}
	return ComputerView{Window: "窗口标题不得落盘", Controls: slices.Clone(w.controls), Truncated: w.truncated}, ctx.Err()
}
func (w *memoryWindow) act(ctx context.Context, i int, action, value string) error {
	if i < 0 || i >= len(w.controls) || w.switched {
		return errControlChanged
	}
	w.calls = append(w.calls, action)
	if w.beforeAct != nil {
		if err := w.beforeAct(ctx); err != nil {
			return err
		}
	}
	if action == "press" && slices.Equal(w.calls, []string{"fill", "down", "right", "press"}) {
		w.controls = append(w.controls, ComputerControl{"操作通过", "文字", "text"})
	}
	return nil
}
func (w *memoryWindow) close() { w.closed++ }
func testOwner() Owner {
	return Owner{Scope: "scope", Frame: "primaryView1", Plugin: "local.test-desktop", Hash: "first", Epoch: "1", Granted: true, Valid: func() bool { return true }}
}
func setup(t *testing.T) (*Manager, Owner, *memoryWindow) {
	t.Helper()
	w := &memoryWindow{controls: []ComputerControl{{"测试名称", "输入框", "fill"}, {"纵向滚动条", "纵向滚动条", "vertical"}, {"横向滚动条", "横向滚动条", "horizontal"}, {"提交测试", "按钮", "press"}}}
	m := New(t.TempDir(), nil)
	m.granted = func() bool { return true }
	m.choices = func() ([]computerChoice, error) {
		return []computerChoice{{"示例应用", func() (computerWindow, error) { return w, nil }}}, nil
	}
	t.Cleanup(m.Close)
	return m, testOwner(), w
}
func invoke(m *Manager, o Owner, method string, args object) (any, error) {
	if args == nil {
		args = object{}
	}
	args["kind"] = "desktop"
	data, _ := json.Marshal(args)
	return m.Call(context.Background(), o, "testing."+method, data)
}
func must(t *testing.T, m *Manager, o Owner, method string, args object) any {
	t.Helper()
	v, e := invoke(m, o, method, args)
	if e != nil {
		t.Fatalf("%s: %v", method, e)
	}
	return v
}
func selectFixture(t *testing.T, m *Manager, o Owner) string {
	t.Helper()
	p := must(t, m, o, "desktop.select", nil).(object)
	selection, e := m.Resolve(o, p["ticket"].(string), p["choices"].([]object)[0]["id"].(string), true)
	if e != nil {
		t.Fatal(e)
	}
	return selection.(object)["sessionId"].(string)
}
func observe(t *testing.T, m *Manager, o Owner) string {
	t.Helper()
	id := selectFixture(t, m, o)
	must(t, m, o, "desktop.read", object{"sessionId": id})
	return id
}
func stage(t *testing.T, m *Manager, o Owner, session string, steps []Step) (string, string) {
	t.Helper()
	pv := must(t, m, o, "runs.preview", object{"sessionId": session, "steps": steps}).(object)["previewId"].(string)
	request := must(t, m, o, "runs.start", object{"previewId": pv, "requestId": "request_0001"}).(object)
	if data, _ := json.Marshal(request); strings.Contains(string(data), "样例") {
		t.Fatal("review leaked input")
	}
	return request["ticket"].(string), pv
}
func accept(t *testing.T, m *Manager, o Owner, ticket string) string {
	t.Helper()
	v, e := m.Resolve(o, ticket, "", true)
	if e != nil {
		t.Fatal(e)
	}
	return v.(object)["runId"].(string)
}
func done(t *testing.T, m *Manager, o Owner, id string) Run {
	t.Helper()
	m.wg.Wait()
	r := must(t, m, o, "runs.get", object{"runId": id}).(Run)
	if r.Unsaved {
		t.Fatal("record was not saved")
	}
	return r
}
func TestExecuteAndReplay(t *testing.T) {
	m, o, w := setup(t)
	if w.reads != 0 {
		t.Fatal("auto read")
	}
	ticket, pv := stage(t, m, o, observe(t, m, o), sample)
	id := accept(t, m, o, ticket)
	r := done(t, m, o, id)
	if r.Status != "passed" || r.Total != 5 || len(w.calls) != 5 || w.reads != 6 || w.closed != 1 {
		t.Fatalf("%+v %+v", r, w)
	}
	result := must(t, m, o, "runs.start", object{"previewId": pv, "requestId": "request_0001"}).(object)
	if result["runId"] != id || len(w.calls) != 5 {
		t.Fatal("replayed")
	}
	if _, e := m.Resolve(o, ticket, "", true); e == nil {
		t.Fatal("ticket reused")
	}
	data, e := os.ReadFile(filepath.Join(m.root, digest(o.Plugin), digest(o.Scope)+".json"))
	if e != nil {
		t.Fatal(e)
	}
	for _, text := range []string{"样例", "测试名称", "提交测试", "示例应用", "窗口标题", "操作通过", "request_0001", pv, ticket} {
		if strings.Contains(string(data), text) {
			t.Fatalf("record leaked %s", text)
		}
	}
	next := New(m.root, nil)
	defer next.Close()
	next.granted = func() bool { return false }
	next.choices = func() ([]computerChoice, error) { t.Fatal("enumerated on replay"); return nil, nil }
	restored := must(t, next, o, "runs.get", object{"requestId": "request_0001"}).(Run)
	if restored.ID != id || len(restored.Rows) != 5 {
		t.Fatal("lost history")
	}
	if must(t, next, o, "replay.list", object{"runId": id, "rowId": id}).(object)["total"] != 5 {
		t.Fatal("missing steps")
	}
	o.Scope = "other"
	if _, e := invoke(next, o, "runs.get", object{"runId": id}); e == nil {
		t.Fatal("scope leaked")
	}
}
func TestRejectInvalid(t *testing.T) {
	m, o, w := setup(t)
	session := observe(t, m, o)
	for _, bad := range [][]Step{nil, make([]Step, 41), {{"fill", "input", strings.Repeat("a", 4097), 1}}, {{"press", "关闭\n点击「提交」", "", 1}}, {{"fill", "name", "", 1}}, {{"script", "x", "", 1}}, {{"press", "x", "something", 1}}, {{"check", "", "", 1}}, {{"press", "提交测试", "", 0}}} {
		if _, e := invoke(m, o, "runs.preview", object{"sessionId": session, "steps": bad}); e == nil {
			t.Fatal("accepted invalid step")
		}
	}
	if _, e := invoke(m, o, "runs.preview", object{"sessionId": session, "steps": sample, "approved": true}); e == nil {
		t.Fatal("accepted untrusted approval")
	}
	if _, e := invoke(m, o, "desktop.read", object{"sessionId": session, "cursor": 1}); e == nil {
		t.Fatal("out of range page")
	}
	for _, op := range []string{"desktop.act", "desktop.resolve", "internal.acquire"} {
		if _, e := invoke(m, o, op, nil); e == nil {
			t.Fatal(op)
		}
	}
	if len(w.calls) != 0 {
		t.Fatal("wrote")
	}
}
func TestSelectionRequiresGrant(t *testing.T) {
	m, o, _ := setup(t)
	m.choices = func() ([]computerChoice, error) { t.Fatal("enumerated without user approval"); return nil, nil }
	o.Granted = false
	must(t, m, o, "desktop.status", nil)
	if _, e := invoke(m, o, "desktop.select", nil); !errors.Is(e, errDenied) {
		t.Fatal(e)
	}
	o.Granted = true
	m.granted = func() bool { return false }
	if _, e := invoke(m, o, "desktop.select", nil); !errors.Is(e, errDenied) {
		t.Fatal(e)
	}
}
func TestRejectAmbiguity(t *testing.T) {
	for _, name := range []string{"duplicate", "truncated", "scroll"} {
		t.Run(name, func(t *testing.T) {
			m, o, w := setup(t)
			step := sample[3]
			switch name {
			case "duplicate":
				w.controls = append(w.controls, w.controls[3])
			case "truncated":
				w.truncated = true
			case "scroll":
				step = Step{"down", "", "", 1}
				w.controls = append(w.controls, ComputerControl{"其他", "滚动条", "vertical"})
			}
			id := observe(t, m, o)
			if _, e := invoke(m, o, "runs.preview", object{"sessionId": id, "steps": []Step{step}}); e == nil {
				t.Fatal("accepted ambiguous write")
			}
			if len(w.calls) != 0 {
				t.Fatal("wrote")
			}
		})
	}
}
func TestApprovalAndExpiry(t *testing.T) {
	for _, kind := range []string{"cancel", "expired", "frame", "scope", "hash", "epoch", "hidden", "denied", "reread"} {
		t.Run(kind, func(t *testing.T) {
			m, o, w := setup(t)
			session := observe(t, m, o)
			ticket, _ := stage(t, m, o, session, sample)
			switch kind {
			case "expired":
				m.current.plan.until = time.Now().Add(-time.Minute)
			case "frame":
				o.Frame = "other"
			case "scope":
				o.Scope = "other"
			case "hash":
				o.Hash = "changed"
			case "epoch":
				o.Epoch = "3"
			case "hidden":
				m.Detach(o.Frame)
			case "denied":
				m.granted = func() bool { return false }
			case "reread":
				must(t, m, o, "desktop.read", object{"sessionId": session})
			}
			if _, e := m.Resolve(o, ticket, "", kind != "cancel"); e == nil {
				t.Fatal("accepted")
			}
			if len(w.calls) > 0 {
				t.Fatal("wrote")
			}
		})
	}
}
func TestConcurrentDecision(t *testing.T) {
	m, o, w := setup(t)
	ticket, _ := stage(t, m, o, observe(t, m, o), sample[:1])
	var accepted atomic.Int32
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if _, e := m.Resolve(o, ticket, "", true); e == nil {
				accepted.Add(1)
			}
		})
	}
	wg.Wait()
	m.wg.Wait()
	if accepted.Load() != 1 || len(w.calls) != 1 {
		t.Fatal(accepted.Load(), w.calls)
	}
}
