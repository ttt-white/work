package backend

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func writeCommandFixture(t *testing.T, path, body string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0700); err != nil {
		t.Fatal(err)
	}
}

func TestWindowsNodeCommandSearchPaths(t *testing.T) {
	root := t.TempDir()
	t.Setenv("PATH", root)
	shim := filepath.Join(root, "npm", "claude.cmd")
	script := filepath.Join(filepath.Dir(shim), "node_modules", "@anthropic-ai", "claude-code", "cli.js")
	writeCommandFixture(t, shim, `@"%dp0%/node_modules/@anthropic-ai/claude-code/cli.js" %*`)
	writeCommandFixture(t, script, "// fixture")
	args := []string{"--version", `space & "quotes" %PATH%`}
	if node, _ := windowsNodeCommand(shim, args, nil); node != "" {
		t.Fatalf("found missing Node: %q", node)
	}

	standardNode := filepath.Join(root, "Program Files", "nodejs", "node.exe")
	writeCommandFixture(t, standardNode, "fixture")
	bins := []string{filepath.Dir(standardNode)}
	check := func(want string) {
		t.Helper()
		node, got := windowsNodeCommand(shim, args, bins)
		if node != want || !slices.Equal(got, append([]string{script}, args...)) {
			t.Fatalf("resolved %q %q, want %q with separate arguments", node, got, want)
		}
	}
	check(standardNode)
	pathNode := filepath.Join(root, "node.exe")
	writeCommandFixture(t, pathNode, "fixture")
	check(pathNode)
	siblingNode := filepath.Join(filepath.Dir(shim), "node.exe")
	writeCommandFixture(t, siblingNode, "fixture")
	check(siblingNode)
	if err := os.Remove(script); err != nil {
		t.Fatal(err)
	}
	if node, _ := windowsNodeCommand(shim, args, bins); node != "" {
		t.Fatalf("accepted missing npm entry: %q", node)
	}
}
