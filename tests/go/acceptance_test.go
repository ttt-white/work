package backend_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/backend"
)

func TestAcceptanceLifecycle(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "编辑表单")
	ctx := t.Context()
	dir := c.ProjectPath
	write := func(path, body string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, path), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	git := func(args ...string) string {
		t.Helper()
		v, e := backend.Git(ctx, dir, args...)
		if e != nil {
			t.Fatal(args, e)
		}
		return v
	}
	write("existing.txt", "staged\n")
	git("add", "existing.txt")
	write("existing.txt", "before\n")
	write("untouched", "mine")
	idx := git("ls-files", "--stage")
	head := git("rev-parse", "HEAD")
	modifyWorkerFixture(t, bin, "report() {", "printf 'after\\n' > existing.txt\nprintf 'new\\n' > '新增 文件'\nreport() {")
	r := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	w := r.Workers[0]
	api := backend.NewAcceptanceService(s)
	var target backend.AcceptanceTarget
	read := func(status string) backend.AcceptanceRecord {
		t.Helper()
		for end := time.Now().Add(8 * time.Second); ; {
			rec, err := api.Read(ctx, r.ID, w.DispatchID)
			if err != nil {
				t.Fatal(err)
			}
			if rec.Status == status {
				target = backend.AcceptanceTarget{RunID: r.ID, DispatchID: w.DispatchID, Version: rec.Version, Revision: rec.Revision}
				return rec
			}
			if rec.Status != "running" || time.Now().After(end) {
				t.Fatalf("want %s, got %+v", status, rec)
			}
			time.Sleep(20 * time.Millisecond)
		}
	}
	rec := read("pending")
	if items, err := api.Inbox(ctx); err != nil || len(items) != 1 || items[0].ID != w.DispatchID || items[0].Kind != "acceptance" {
		t.Fatal(items, err)
	}
	if rec.Head != head || len(rec.Files) != 2 || len(rec.Existing) != 2 || !rec.Files[0].Existing || !strings.Contains(rec.Patch, "-before") || strings.Contains(rec.Patch, "untouched") {
		t.Fatal(rec)
	}
	if err := api.Start(ctx, target, []string{"printf test; exit 5"}); err != nil {
		t.Fatal(err)
	}
	old := target
	rec = read("failed")
	if check := rec.Attempts[0].Checks[0]; check.ExitCode != 5 || check.Stdout != "test" || check.Error == "" {
		t.Fatal(check)
	}
	if api.Decide(ctx, target, "accepted", "") == nil || api.Start(ctx, old, []string{"true"}) == nil {
		t.Fatal("accepted failure or stale revision")
	}
	if err := api.Start(ctx, target, []string{"sleep 25"}); err != nil {
		t.Fatal(err)
	}
	read("running")
	if err := api.Stop(ctx, r.ID, w.DispatchID, target.Revision); err != nil {
		t.Fatal(err)
	}
	read("stopped")
	if err := api.Start(ctx, target, []string{"true", "printf ok"}); err != nil {
		t.Fatal(err)
	}
	rec = read("passed")
	if len(rec.Attempts) != 3 || len(rec.Attempts[2].Checks) != 2 {
		t.Fatal(rec)
	}
	if err := api.Decide(ctx, target, "accepted", "核对完成"); err != nil {
		t.Fatal(err)
	}
	read("accepted")
	if items, err := api.Inbox(ctx); err != nil || len(items) != 0 {
		t.Fatal(items, err)
	}
	if err := api.Decide(ctx, target, "rejected", "重复"); err == nil {
		t.Fatal("accepted a second decision")
	}
	backend.StopOrchestrations(s)
	s2 := &backend.AppService{Projects: s.Projects, Models: s.Models}
	defer backend.StopOrchestrations(s2)
	api = backend.NewAcceptanceService(s2)
	rec = read("accepted")
	if len(rec.Commands) != 2 {
		t.Fatal(rec)
	}
	write("untouched", "changed")
	if api.Start(ctx, target, []string{"true"}) == nil {
		t.Fatal("accepted stale tree")
	}
	read("stale")
	original, e := api.Delivery(ctx, r.ID, w.DispatchID)
	if e != nil || len(original.Files) != 2 || strings.Contains(original.Patch, "untouched") {
		t.Fatal(original, e)
	}
	if git("ls-files", "--stage") != idx || git("rev-parse", "HEAD") != head {
		t.Fatal("modified real index or HEAD")
	}
	git("checkout", "-b", "new-target")
	if api.Start(ctx, target, []string{"true"}) == nil {
		t.Fatal("wrong branch")
	}
	if err := s2.DeleteOrchestration(r.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := api.Read(ctx, r.ID, w.DispatchID); err == nil {
		t.Fatal("deleted record")
	}
}
