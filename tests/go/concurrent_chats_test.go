package backend_test

import (
	"context"
	"maps"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

// Run the actual turn and provider pipeline, holding each stream at its first
// output. The fixture reads its marker from the process working directory.
func TestConcurrentChatsKeepTheirOriginalWorkspace(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("POSIX CLI fixture")
	}
	s, alpha := repository(t)
	_, beta := repository(t)
	s.Projects.Paths = []string{alpha, beta}
	s.Projects.File = filepath.Join(t.TempDir(), "projects.json")
	s.Models.Models = []backend.Model{{Agent: "pi", Value: "test/model"}}
	for dir, marker := range map[string]string{alpha: "alpha", beta: "beta"} {
		if err := os.WriteFile(filepath.Join(dir, ".git", "turn-marker"), []byte(marker+"\n"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	bin := t.TempDir()
	t.Setenv("HOME", t.TempDir())
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	writePickerFixture(t, filepath.Join(bin, "pi"), `#!/bin/sh
set -eu
IFS= read -r command
echo '{"type":"response","command":"set_model","success":true}'
IFS= read -r prompt
IFS= read -r workspace < .git/turn-marker
printf '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","delta":"%s"}}\n' "$workspace"
echo '{"type":"agent_end"}'
`)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	request := func(dir, tab string) backend.TurnRequest {
		return backend.TurnRequest{Path: dir, Branch: "main", TabID: tab, Prompt: tab, Agent: "pi", Model: "test/model"}
	}
	start := func(dir, tab, want string) func(bool) {
		t.Helper()
		turn, stop := context.WithCancel(ctx)
		output, release, done := make(chan string, 1), make(chan struct{}), make(chan error, 1)
		go func() {
			_, err := backend.StreamTurn(s, turn, request(dir, tab), func(update backend.TurnUpdate) error {
				output <- update.Delta
				select {
				case <-turn.Done():
					return turn.Err()
				case <-release:
					return nil
				}
			})
			done <- err
		}()
		select {
		case got := <-output:
			if got != want {
				t.Fatalf("tab %s started in %q, want %q", tab, got, want)
			}
		case err := <-done:
			t.Fatalf("tab %s ended before streaming: %v", tab, err)
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
		return func(interrupt bool) {
			t.Helper()
			if interrupt {
				stop()
			} else {
				close(release)
			}
			defer stop()
			select {
			case err := <-done:
				if (err != nil) != interrupt {
					t.Fatalf("tab %s interrupted=%v, got %v", tab, interrupt, err)
				}
			case <-ctx.Done():
				t.Fatal(ctx.Err())
			}
		}
	}
	check := func(want map[string]int) {
		t.Helper()
		s.Projects.Mu.Lock()
		defer s.Projects.Mu.Unlock()
		if !maps.Equal(s.Projects.Turns, want) || s.Projects.Current != beta {
			t.Fatalf("active turns %v, selection %s, want %v in beta", s.Projects.Turns, s.Projects.Current, want)
		}
	}
	first := start(alpha, "one", "alpha")
	second := start(alpha, "two", "alpha")
	if _, err := s.SelectWorkspace(ctx, beta); err != nil {
		t.Fatal(err)
	}
	third := start(beta, "three", "beta")
	check(map[string]int{alpha: 2, beta: 1})
	second(true)
	check(map[string]int{alpha: 1, beta: 1})
	if _, err := s.RemoveWorkspaceProject(ctx, alpha, []string{alpha}); err == nil {
		t.Fatal("removed a project still used by the other tab")
	}
	first(false)
	check(map[string]int{beta: 1})
	for _, tab := range []string{"two", "three", "new"} {
		if _, err := backend.StreamTurn(s, ctx, request(alpha, tab), func(backend.TurnUpdate) error { return nil }); err == nil {
			t.Fatalf("an interrupted, unrelated or new tab %s launched in an inactive workspace", tab)
		}
	}
	queued := start(alpha, "one", "alpha")
	check(map[string]int{alpha: 1, beta: 1})
	third(false)
	check(map[string]int{alpha: 1})
	if _, err := s.SwitchBranch(ctx, beta, "main", "dev", "local"); err != nil {
		t.Fatalf("chat in alpha locked beta: %v", err)
	}
	queued(false)
	check(nil)
	// A branch change outside the application must invalidate even a recent
	// successful queue handoff. The active selection must stay on beta.
	if _, err := backend.Git(ctx, alpha, "switch", "dev"); err != nil {
		t.Fatal(err)
	}
	if _, err := backend.StreamTurn(s, ctx, request(alpha, "one"), func(backend.TurnUpdate) error { return nil }); err == nil || !strings.Contains(err.Error(), "分支") {
		t.Fatalf("queued chat failed to detect externally changed branch: %v", err)
	}
	check(nil)
}
