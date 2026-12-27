package store

import (
	"encoding/json"
	"testing"
	"ttjl/work/internal/orchestration"
)

func TestAtomicReceiptsAndEvents(t *testing.T) {
	root := t.TempDir()
	s, err := Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	one := orchestration.Record{ID: "a", Request: "r", Kind: "created", Snapshot: []byte(`{"id":"a"}`), Imported: true}
	receipt := &orchestration.Receipt{ID: "req", Owner: "desktop", Fingerprint: "sig", RunID: "a", Result: json.RawMessage(`{"ok":true}`)}
	if err := s.Commit(orchestration.Change{Records: []orchestration.Record{one}, Receipt: receipt, Bind: "local", Current: "a"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Commit(orchestration.Change{Records: []orchestration.Record{{ID: "b", Request: "new", Snapshot: []byte("{}")}}, Receipt: receipt}); err == nil {
		t.Fatal("should roll back everything on duplicate receipt")
	}
	rows, _, _ := s.Load()
	ev, _ := s.Events(0)
	if len(rows) != 1 || len(ev) != 1 {
		t.Fatal(rows, ev)
	}
	if err := s.Commit(orchestration.Change{Delete: []string{"a"}}); err != nil {
		t.Fatal(err)
	}
	rows, imported, _ := s.Load()
	if len(rows) != 0 || !imported["a"] {
		t.Fatal("resurrected import")
	}
	next, _ := s.Events(ev[0].Sequence)
	if len(next) != 1 || next[0].Kind != "deleted" {
		t.Fatal(next)
	}
	if current, _ := s.Current("local"); current != "" {
		t.Fatal(current)
	}
	if receipt, _ := s.Lookup("desktop", "req"); receipt != nil {
		t.Fatal(receipt)
	}
}

func TestBoundRunsPersistAndTransfer(t *testing.T) {
	root := t.TempDir()
	s, err := Open(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"a", "b", "c"} {
		if err := s.Commit(orchestration.Change{Records: []orchestration.Record{{ID: id, Request: id, Snapshot: []byte("{}")}}, Bind: "one", Current: id, KeepBindings: true}); err != nil {
			t.Fatal(err)
		}
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if ids, err := s.BoundRuns("one"); err != nil || len(ids) != 3 || ids[0] != "c" || ids[1] != "b" || ids[2] != "a" {
		t.Fatal(ids, err)
	}
	if err = s.Commit(orchestration.Change{Bind: "two", Current: "c"}); err != nil {
		t.Fatal(err)
	}
	if id, err := s.Current("one"); err != nil || id != "b" {
		t.Fatal(id, err)
	}
	if err = s.Commit(orchestration.Change{Delete: []string{"b"}}); err != nil {
		t.Fatal(err)
	}
	if ids, err := s.BoundRuns("one"); err != nil || len(ids) != 1 || ids[0] != "a" {
		t.Fatal(ids, err)
	}
	if err = s.Commit(orchestration.Change{Bind: "one", Current: "c"}); err != nil {
		t.Fatal(err)
	}
	if owner, err := s.Coordinator("a"); err != nil || owner != "" {
		t.Fatal(owner, err)
	}
	if id, err := s.Current("two"); err != nil || id != "" {
		t.Fatal(id, err)
	}
}
