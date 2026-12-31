package backend

import "testing"

func TestCrossReviewNewLineNumbers(t *testing.T) {
	const patch = "@@ -1,3 +1,2 @@\n a\n-b\n-c\n+d\n\\ No newline at end of file\n@@ -20 +19 @@ f\n-old\n+new\ndiff --git a/y b/y\n+++ b/y\n@@ -0,0 +1 @@\n+first\n"
	const want = "@@ -1,3 +1,2 @@\nL1  a\n-b\n-c\nL2 +d\n\\ No newline at end of file\n@@ -20 +19 @@ f\n-old\nL19 +new\ndiff --git a/y b/y\n+++ b/y\n@@ -0,0 +1 @@\nL1 +first\n"
	if got := numberedReviewPatch(patch); got != want {
		t.Fatalf("incorrect review coordinates:\n%s", got)
	}
}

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
	const fenced = "```json\n[{\"file\":\"x.go\",\"line\":2,\"severity\":\"medium\",\"detail\":\"check\"}]\n```"
	if rows, err := reviewFindings(fenced, files); err != nil || len(rows) != 1 || rows[0].Line != 2 {
		t.Fatal(rows, err)
	}
	for _, bad := range []string{fenced + " more", "```json\nnull\n```", "```json\n[{\"file\":\"other.go\",\"line\":2,\"severity\":\"high\",\"detail\":\"check\"}]\n```"} {
		if _, err := reviewFindings(bad, files); err == nil {
			t.Fatal("accepted invalid fenced result")
		}
	}
}
