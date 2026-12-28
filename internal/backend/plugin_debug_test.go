package backend

import "testing"

func TestPluginDiagnostics(t *testing.T) {
	s := pluginTestService(t)
	ref := installTaskFixture(t, s, 1)
	s.db.Private[ref.Key] = map[string]string{"a": "内容"}
	d, e := s.diagnostics(t.Context(), 1, ref, false)
	if e != nil || d.Bytes != 7 || d.Keys != 1 {
		t.Fatal(e, d)
	}
	if _, e = s.diagnostics(t.Context(), 1, ref, true); e == nil {
		t.Fatal("reloaded installed package")
	}
	ref.Hash = "changed"
	if _, e = s.diagnostics(t.Context(), 1, ref, false); e == nil {
		t.Fatal("stale reference")
	}
}
