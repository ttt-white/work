package backend_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"ttjl/work/internal/backend"
)

func TestCrossReviewIsolated(t *testing.T) {
	s, c, bin := orchestrationFixture(t, "handoff", "实现")
	modifyWorkerFixture(t, bin, "report() {", "printf 'new' > feature.txt\nreport() {")
	run := finishedWorkers(t, s, startWorkers(t, s, c).ID)
	id := run.Workers[0].DispatchID
	ctx := t.Context()
	api := backend.NewAcceptanceService(s)
	r, e := api.Read(ctx, run.ID, id)
	if e != nil {
		t.Fatal(e)
	}
	modifyWorkerFixture(t, bin, "printf 'new' > feature.txt", `case "$*" in *--no-tools*) ;; *) exit 1;; esac
test ! -e feature.txt || exit 1
echo '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"[]"}}'
echo '{"type":"message_end","message":{"role":"assistant","stopReason":"stop","usage":{"totalTokens":42}}}'
echo '{"type":"agent_end"}'
exit 0`)
	role := backend.ReviewRole{Agent: "pi", Model: "demo/model"}
	plan := backend.ReviewPlan{Reviewer: role, Tester: role, Coordinator: role, Minutes: 1, Tokens: 200}
	for _, expected := range []string{"passed", "failed"} {
		target := backend.AcceptanceTarget{RunID: run.ID, DispatchID: id, Revision: r.Revision, Version: r.Version}
		if e = api.CrossReview(ctx, target, []string{"printf ok"}, plan); e != nil {
			t.Fatal(e)
		}
		for until := time.Now().Add(12 * time.Second); ; {
			r, e = api.Read(ctx, run.ID, id)
			if e != nil {
				t.Fatal(e)
			}
			if r.Status != "running" || time.Now().After(until) {
				break
			}
			time.Sleep(80 * time.Millisecond)
		}
		a := r.Attempts[len(r.Attempts)-1]
		if r.Status != expected || a.Review == nil || len(a.Review.Rounds) != 1 {
			t.Fatalf("%+v %+v", a, a.Review)
		}
		if expected == "passed" && (a.Review.Used != 126 || len(a.Checks) != 1) {
			t.Fatal(a)
		}
		if expected == "failed" && (!strings.Contains(a.Review.Problem, "预算") || len(a.Checks) != 0) {
			t.Fatal(a.Review)
		}
		plan.Tokens = 1
	}
	args, _ := os.ReadFile(filepath.Join(bin, "args"))
	if strings.Count(string(args), "--no-tools") < 4 {
		t.Fatal(string(args))
	}
}
