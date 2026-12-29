package backend

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/plugins"
)

func TestPluginModelReview(t *testing.T) {
	ctx := t.Context()
	s := pluginTestService(t)
	dir := t.TempDir()
	for file, text := range map[string]string{
		"work-plugin.json": `{"manifestVersion":2,"id":"test-model","name":"模型测试","version":"1.0.0","engines":{"work":">=1.5.0"},"execution":"trusted-worker","main":"worker.mjs","capabilities":["agent:launch"],"contributes":{"panels":[{"id":"chat","title":"模型","entry":"panel.html"}]},"leftSidebar":[{"panel":"chat","title":"模型"}]}`,
		"panel.html":       "<main>test</main>", "worker.mjs": "export function activate() {}",
	} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	ref := pluginTestRef(s, 7, m.Key)
	scope := s.scope(7)
	if slices.Contains(availableMethods("panels", s.db.Installed[m.Key]), pluginModelGenerate) {
		t.Fatal("before trust")
	}
	trust, err := s.reviewLocked(7, ref, PluginOperation{Kind: "worker"})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.startWorker(ctx, 7, ref, trust.ID, nil); err != nil {
		t.Fatal(err)
	}
	const instance = "test-plugin-model-panel"
	s.mu.Lock()
	_, err = s.methodsLocked(7, ref, "panels", "chat", instance)
	install := s.db.Installed[m.Key]
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	for _, surface := range []string{"panels", "leftSidebar", "worker", "customEditors"} {
		for _, method := range []string{pluginModelList, pluginModelGenerate} {
			if slices.Contains(availableMethods(surface, install), method) != isPanelSurface(surface) {
				t.Fatal(surface, method)
			}
		}
	}
	install.Current.Manifest.Capabilities = nil
	if slices.Contains(availableMethods("panels", install), pluginModelList) {
		t.Fatal("missing permission")
	}
	models := []Model{{Agent: "pi", Value: "mock/test", Label: "测试", Default: true}, {Agent: "other", Value: "unknown"}}
	s.app.Models.Models = models
	call := func(method, raw string) (any, error) {
		return s.host(ctx, scope, ref.Key, ref.Hash, "panels", instance, method, []byte(raw), nil)
	}
	list, err := call(pluginModelList, "{}")
	if err != nil || len(list.([]Frame)) != 1 || len(list.([]Frame)[0]) != 4 {
		t.Fatal(list, err)
	}
	const raw = `{"agent":"pi","model":"mock/test","prompt":"待处理内容","path":"ignored","permission":"ignored"}`
	for _, bad := range []string{strings.Replace(raw, "mock/test", "not/found", 1), strings.Replace(raw, "待处理内容", " ", 1), strings.Replace(raw, "待处理内容", strings.Repeat("x", 65537), 1)} {
		if _, err := call(pluginModelGenerate, bad); err == nil {
			t.Fatal("unexpected review")
		}
	}
	review := func() PluginRequest {
		t.Helper()
		r, e := call(pluginModelGenerate, raw)
		if e != nil {
			t.Fatal(e)
		}
		return r.(PluginRequest)
	}
	count := 0
	var deltas []string
	run := func(id int, r PluginRequest, gen pluginModelTurn) (string, error) {
		return s.generateModel(ctx, id, r.ID, func(text string) error { deltas = append(deltas, text); return nil }, gen)
	}
	generate := func(_ context.Context, req TurnRequest, send func(string) error) error {
		count++
		if req.Agent != "pi" || req.Model != "mock/test" || req.Prompt != "待处理内容" || req.Path != "" || req.PermissionMode != "" {
			t.Fatal("unreviewed fields")
		}
		for _, delta := range []string{ReasoningChunkPrefix + "ignored", "第一", CodexWarningPrefix + "ignored", "段"} {
			if err := send(delta); err != nil {
				return err
			}
		}
		return nil
	}
	r := review()
	preview, _ := json.Marshal(r.Operation)
	if strings.Contains(string(preview), "ignored") || r.Operation.Prompt != "待处理内容" || count != 0 {
		t.Fatal("review mismatch")
	}
	r.Operation.Model = "ignored"
	if _, err = run(8, r, generate); err == nil {
		t.Fatal("foreign window")
	}
	if text, err := run(7, r, generate); err != nil || text != "第一段" || !slices.Equal(deltas, []string{"第一", "段"}) {
		t.Fatal(text, err, deltas)
	}
	if _, err = run(7, r, generate); err == nil {
		t.Fatal("reused approval")
	}
	models[0].Efforts = []string{"high"}
	withEffort := strings.TrimSuffix(raw, "}") + `,"effort":"high"}`
	choice, err := call(pluginModelGenerate, withEffort)
	if err != nil {
		t.Fatal(err)
	}
	if choice.(PluginRequest).Operation.Effort != "high" {
		t.Fatal("effort missing from review")
	}
	_, err = s.generateModel(ctx, 7, choice.(PluginRequest).ID, func(string) error { return nil }, func(_ context.Context, req TurnRequest, send func(string) error) error {
		if req.Effort != "high" {
			t.Fatal("effort missing from execution")
		}
		return send("verified")
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := call(pluginModelGenerate, strings.Replace(withEffort, "high", "invalid", 1)); err == nil {
		t.Fatal("unsupported effort accepted")
	}
	r = review()
	s.app.Models.Models = nil
	if _, err = run(7, r, generate); err == nil || count != 1 {
		t.Fatal("used missing model")
	}
	s.app.Models.Models = models
	for _, bad := range []string{ToolChunkPrefix + "ignored", strings.Repeat("x", 48<<10+1), "\x00"} {
		_, err = run(7, review(), func(_ context.Context, _ TurnRequest, send func(string) error) error { return send(bad) })
		if err == nil || len(deltas) != 2 {
			t.Fatal("unexpected output")
		}
	}
	r = review()
	started, done := make(chan struct{}), make(chan error, 1)
	go func() {
		_, e := run(7, r, func(op context.Context, _ TurnRequest, send func(string) error) error {
			close(started)
			<-op.Done()
			if send("late") == nil {
				return errors.New("late delivery")
			}
			return op.Err()
		})
		done <- e
	}()
	select {
	case <-started:
	case err := <-done:
		t.Fatal(err)
	case <-time.After(3 * time.Second):
		t.Fatal("not started")
	}
	if _, err = call(pluginModelGenerate, raw); err == nil {
		t.Fatal("overlapping call")
	}
	s.mu.Lock()
	s.invalidateFramesLocked(func(f pluginFrame) bool { return f.key == ref.Key })
	s.mu.Unlock()
	select {
	case e := <-done:
		if !errors.Is(e, context.Canceled) || len(deltas) != 2 {
			t.Fatal(e, deltas)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("not cancelled")
	}
	if _, err = call(pluginModelList, "{}"); err == nil {
		t.Fatal("detached frame")
	}
}

func TestPluginModelLinkedAndProjectSelection(t *testing.T) {
	ctx := t.Context()
	s := pluginTestService(t)
	dir := t.TempDir()
	for file, text := range map[string]string{
		"work-plugin.json": `{"manifestVersion":2,"id":"test-linked","name":"项目测试","version":"1.0.0","engines":{"work":">=1.5.0"},"execution":"trusted-worker","main":"worker.mjs","capabilities":["workspace:read","storage:own","agent:launch"],"contributes":{"panels":[{"id":"chat","title":"模型","entry":"panel.html"}]},"leftSidebar":[{"panel":"chat","title":"模型"}]}`,
		"panel.html":       "<main>test</main>", "worker.mjs": "export function activate() {}",
	} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(text), 0600); err != nil {
			t.Fatal(err)
		}
	}
	m := pluginInstallSource(t, s, plugins.Source{Kind: "folder", Path: dir}).Manifest
	ref := pluginTestRef(s, 7, m.Key)
	scope := s.scope(7)
	if err := s.grantLocked(7, ref, "workspace:read", "", true); err != nil {
		t.Fatal(err)
	}
	if slices.Contains(availableMethods("worker", s.db.Installed[m.Key]), pluginProjectLinked) {
		t.Fatal("untrusted worker")
	}
	trust, err := s.reviewLocked(7, ref, PluginOperation{Kind: "worker"})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.startWorker(ctx, 7, ref, trust.ID, nil); err != nil {
		t.Fatal(err)
	}
	const left = "linked-panel-1"
	const right = "linked-panel-2"
	s.mu.Lock()
	methods, e1 := s.methodsLocked(7, ref, "panels", "chat", left)
	_, e2 := s.methodsLocked(7, ref, "panels", "chat", right)
	worker := s.workers[m.Key]
	s.mu.Unlock()
	if e1 != nil || e2 != nil || !slices.Contains(methods, pluginProjectSelect) || slices.Contains(methods, pluginProjectLinked) || !slices.Contains(methods, "workspace.readContext") {
		t.Fatal(methods, e1, e2)
	}
	call := func(frame, method, raw string) (any, error) {
		return s.host(ctx, scope, ref.Key, ref.Hash, "panels", frame, method, []byte(raw), nil)
	}
	projects := func() []pluginLinkedProject {
		t.Helper()
		reply, err := s.host(ctx, scope, ref.Key, ref.Hash, "worker", "", pluginProjectLinked, []byte("{}"), worker)
		if err != nil {
			t.Fatal(err)
		}
		return reply.([]pluginLinkedProject)
	}
	if _, e := call(left, pluginProjectLinked, "{}"); e == nil || len(projects()) != 0 {
		t.Fatal("project access before selection")
	}
	pick := func(before, ids []string) error {
		raw, _ := json.Marshal(Frame{"before": before, "selected": ids})
		_, e := s.projectLinks(7, ref, "panels", left, string(raw))
		return e
	}
	var choices struct{ Projects []pluginLinkedProject }
	result, err := s.projectLinks(7, ref, "panels", left, "{}")
	if err != nil || json.Unmarshal([]byte(result), &choices) != nil || len(choices.Projects) != 2 {
		t.Fatal(result, err)
	}
	if _, err = s.projectLinks(8, ref, "panels", left, "{}"); err == nil {
		t.Fatal("foreign window")
	}
	a, b := choices.Projects[0].ID, choices.Projects[1].ID
	if pick(nil, []string{a, a}) == nil || pick(nil, []string{"not-in-work"}) == nil {
		t.Fatal("bad selection")
	}
	ids := []string{a, b}
	slices.Sort(ids)
	if err = pick(nil, ids); err != nil || len(projects()) != 2 || pick(nil, []string{a}) == nil {
		t.Fatal("multiple/stale selection", err)
	}
	path := s.app.Projects.Paths[1]
	if err = os.Rename(path, path+"-prior"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(path + "-prior") })
	if err = os.Mkdir(path, 0700); err != nil {
		t.Fatal(err)
	}
	if len(projects()) != 1 || projects()[0].ID != a {
		t.Fatal("replaced directory inherited selection")
	}
	if err = pick(ids, []string{}); err != nil || len(projects()) != 0 {
		t.Fatal(err)
	}
	s.app.Models.Models = []Model{{Agent: "pi", Value: "mock/test", Default: true}, {Agent: "pi", Value: "mock/other"}}
	const begin = `{"key":"model.v1","agent":"pi","model":"mock/test"}`
	const prompt = `{"prompt":"test","agent":"pi","model":"mock/test"}`
	const saved = `{"key":"model.v1","value":{"source":"work","agent":"pi","model":"mock/test"}}`
	if _, e := call(left, pluginModelBegin, begin); e == nil {
		t.Fatal("missing saved selection")
	}
	if _, e := call(left, "storage.set", saved); e != nil {
		t.Fatal(e)
	}
	if _, e := call(left, pluginModelBegin, strings.Replace(begin, "mock/test", "mock/other", 1)); e == nil {
		t.Fatal("wrong model")
	}
	start := func(frame string) string {
		t.Helper()
		v, e := call(frame, pluginModelBegin, begin)
		if e != nil {
			t.Fatal(e)
		}
		return strings.TrimSuffix(prompt, "}") + `,"selection":"` + v.(Frame)["selection"].(string) + `"}`
	}
	first := start(left)
	if _, e := call(right, pluginModelGenerate, first); e == nil {
		t.Fatal("cross-frame selection")
	}
	if _, e := call(left, pluginModelGenerate, strings.Replace(first, "mock/test", "mock/other", 1)); e == nil {
		t.Fatal("wrong submit model")
	}
	if _, e := call(left, pluginModelGenerate, first); e == nil {
		t.Fatal("reuse after mismatch")
	}
	first = start(left)
	if _, e := call(left, "storage.delete", `{"key":"model.v1"}`); e != nil {
		t.Fatal(e)
	}
	if _, e := call(left, pluginModelGenerate, first); e == nil {
		t.Fatal("stale selection")
	}
	if _, e := call(left, "storage.set", saved); e != nil {
		t.Fatal(e)
	}
	review, e := call(left, pluginModelGenerate, prompt)
	if e != nil {
		t.Fatal(e)
	}
	token := func(frame string) string {
		t.Helper()
		r := start(frame)
		v, e := call(frame, pluginModelGenerate, r)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = call(frame, pluginModelGenerate, r); e == nil {
			t.Fatal("replayed selection")
		}
		if v.(Frame)["linked"] != true || len(v.(Frame)) != 2 {
			t.Fatal("review payload leaked")
		}
		return v.(Frame)["id"].(string)
	}
	one, two := token(left), token(right)
	s.mu.Lock()
	_, kept := s.pending[review.(PluginRequest).ID]
	_, also := s.pending[one]
	s.mu.Unlock()
	if !kept || !also {
		t.Fatal("one frame retired another's pending operation")
	}
	started, stopped := make(chan struct{}), make(chan error, 1)
	go func() {
		_, err := s.generateModel(ctx, 7, one, func(string) error { return nil }, func(op context.Context, _ TurnRequest, _ func(string) error) error {
			close(started)
			<-op.Done()
			return op.Err()
		})
		stopped <- err
	}()
	select {
	case <-started:
	case e := <-stopped:
		t.Fatal(e)
	case <-time.After(3 * time.Second):
		t.Fatal("not started")
	}
	if _, e := call(right, "storage.set", `{"key":"model.v1","value":{"source":"local"}}`); e != nil {
		t.Fatal(e)
	}
	select {
	case e := <-stopped:
		if !errors.Is(e, context.Canceled) {
			t.Fatal(e)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("not cancelled")
	}
	s.mu.Lock()
	_, pending := s.pending[two]
	s.mu.Unlock()
	if pending {
		t.Fatal("pending after local switch")
	}
	if err = pick(nil, []string{a}); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err = s.manageLocked(ref.Key, ref.Hash, "untrust"); err != nil || len(s.db.Installed[m.Key].ProjectLinks) > 0 {
		t.Fatal("project access after revocation", err)
	}
}
