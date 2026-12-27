package backend

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"testing"
	"time"
)

func sessionIndexFixture(t testing.TB, count int) (*AppService, string, string) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("CODEX_HOME", "")
	dir := filepath.Join(home, ".pi", "agent", "sessions")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	s := &AppService{Projects: &ProjectStore{File: filepath.Join(home, "config", "projects.json")}}
	for i := range count {
		contents := fmt.Sprintf("{\"type\":\"session\",\"id\":\"%04d\"}\n{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"hello\"}}\n", i)
		if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%04d.jsonl", i)), []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return s, dir, s.sessionIndexPath(home)
}

func TestSessionIndexRevalidatesBeforeReuse(t *testing.T) {
	s, dir, path := sessionIndexFixture(t, 3)
	ctx := t.Context()
	scan := func(expected, parses int) {
		t.Helper()
		count := 0
		records, err := s.scanSessionHistory(ctx, 250, func(f *os.File, c SessionCandidate) (SessionRecord, bool) { count++; return ParseSessionPreview(f, c) })
		if err != nil || len(records) != expected || count != parses {
			t.Fatalf("records %d parses %d err %v", len(records), count, err)
		}
	}
	cached := func(expected int) {
		t.Helper()
		records, err := s.CachedSessionHistory(ctx, 250)
		if err != nil || len(records) != expected {
			t.Fatalf("cached %d want %d, err %v", len(records), expected, err)
		}
	}
	cached(0)
	scan(3, 3)
	scan(3, 0)
	cached(3)
	if st, err := os.Stat(path); err != nil || runtime.GOOS != "windows" && st.Mode().Perm() != 0600 {
		t.Fatal(st, err)
	}
	first := filepath.Join(dir, "0000.jsonl")
	old, err := os.Stat(first)
	if err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(first)
	if err != nil {
		t.Fatal(err)
	}
	other := first + ".tmp"
	if err = os.WriteFile(other, b, 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.Chtimes(other, old.ModTime(), old.ModTime()); err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(other, first); err != nil {
		t.Fatal(err)
	}
	cached(2)
	scan(3, 1)
	if err = os.WriteFile(first, append(b, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	cached(2)
	scan(3, 1)
	if err = os.Remove(first); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(filepath.Join(dir, "0001.jsonl"), first); err == nil {
		defer os.Remove(first)
	}
	cached(2)
	scan(2, 0)
	cached(2)
	if err := os.WriteFile(path, []byte("damaged session cache"), 0600); err != nil {
		t.Fatal(err)
	}
	cached(0)
	scan(2, 2)
	cached(2)
	scan(2, 0)
	t.Setenv("CODEX_HOME", t.TempDir())
	cached(0)
	scan(2, 2)
	canceled, stop := context.WithCancel(ctx)
	stop()
	if _, err := s.SessionHistory(canceled); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestSessionIndexDepth(t *testing.T) {
	s, _, _ := sessionIndexFixture(t, 1004)
	if rows, err := s.SessionHistoryDepth(t.Context(), 1000); err != nil || len(rows) != 1000 {
		t.Fatal(len(rows), err)
	}
	for _, depth := range []int{0, 250, 500, 750, 1000, 1001} {
		if rows, err := s.CachedSessionHistory(t.Context(), depth); err != nil || len(rows) != sessionDepth(depth) {
			t.Fatal(depth, len(rows), err)
		}
	}
}

func BenchmarkSessionHistoryCached(b *testing.B) {
	s, _, _ := sessionIndexFixture(b, 250)
	if rows, err := s.SessionHistory(b.Context()); err != nil || len(rows) != 250 {
		b.Fatal(len(rows), err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if rows, err := s.CachedSessionHistory(b.Context(), 250); err != nil || len(rows) != 250 {
			b.Fatal(len(rows), err)
		}
	}
}

func TestSessionCandidateWindowMatchesSortedPrefix(t *testing.T) {
	var retained recentCandidates
	var all []SessionCandidate
	for n := range 8 * maxSessionCandidates {
		c := SessionCandidate{Path: fmt.Sprintf("/log/%06d.jsonl", n), ModTime: int64(n * 17 % 101)}
		retained.keep(c)
		if len(retained) > maxSessionCandidates {
			t.Fatal("unbounded scan")
		}
		all = append(all, c)
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].ModTime == all[j].ModTime {
			return all[i].Path < all[j].Path
		}
		return all[i].ModTime > all[j].ModTime
	})
	sort.Slice(retained, func(i, j int) bool { return moreRecent(retained[i], retained[j]) })
	if !slices.Equal(retained, all[:maxSessionCandidates]) {
		t.Fatal("recent window differs")
	}
}
func TestCachedHistoryStableOrderAndRefill(t *testing.T) {
	s, dir, _ := sessionIndexFixture(t, 260)
	stamp := time.Unix(1700000000, 0)
	for n := range 260 {
		if err := os.Chtimes(filepath.Join(dir, fmt.Sprintf("%04d.jsonl", n)), stamp, stamp.Add(time.Duration(n)*time.Nanosecond)); err != nil {
			t.Fatal(err)
		}
	}
	live, err := s.SessionHistoryDepth(t.Context(), 500)
	if err != nil || len(live) != 260 {
		t.Fatal(len(live), err)
	}
	if err := os.Remove(live[0].FilePath); err != nil {
		t.Fatal(err)
	}
	cached, err := s.CachedSessionHistory(t.Context(), 250)
	if err != nil || len(cached) != 250 {
		t.Fatal(len(cached), err)
	}
	for i, r := range cached {
		if live[i+1].FilePath != r.FilePath {
			t.Fatalf("row %d out of order", i)
		}
	}
}
func BenchmarkSessionHistoryCachedDeep(b *testing.B) {
	s, _, _ := sessionIndexFixture(b, 1000)
	if rows, err := s.SessionHistoryDepth(b.Context(), 1000); err != nil || len(rows) != 1000 {
		b.Fatal(len(rows), err)
	}
	for b.Loop() {
		if rows, err := s.CachedSessionHistory(b.Context(), 1000); err != nil || len(rows) != 1000 {
			b.Fatal(len(rows), err)
		}
	}
}
