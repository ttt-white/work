package backend

import "testing"

func TestCrossReviewPolicy(t *testing.T) {
	role := ReviewRole{"pi", "demo"}
	p := ReviewPlan{role, role, role, role, 2, 10, 100, false}
	if p.validate() == nil {
		t.Fatal("missing permission")
	}
	p.Edit = true
	if e := p.validate(); e != nil {
		t.Fatal(e)
	}
	p.Repairs = 3
	if p.validate() == nil {
		t.Fatal("repair limit")
	}
	p.Repairs = 0
	p.Reviewer.Agent = "codex"
	if p.validate() == nil {
		t.Fatal("reader has tools")
	}
	files := []AcceptanceFile{{Path: "x.go"}}
	for _, bad := range []string{"null", "{}", `[{"file":"other","line":1,"severity":"high","detail":"x"}]`, `[{"file":"x.go","line":0,"severity":"high","detail":"x"}]`} {
		if _, e := reviewFindings(bad, files); e == nil {
			t.Fatal(bad)
		}
	}
	if rows, e := reviewFindings(`[{"file":"x.go","line":1,"severity":"high","detail":"x"}]`, files); e != nil || len(rows) != 1 {
		t.Fatal(e)
	}
}
