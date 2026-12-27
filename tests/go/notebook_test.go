package backend_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"ttjl/work/internal/backend"
)

func TestNotebookDiscoveryAndTrust(t *testing.T) {
	s, root := repository(t)
	ctx := t.Context()
	name := "示例.ipynb"
	if err := os.WriteFile(filepath.Join(root, name), []byte(`{"nbformat":4,"cells":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	interpreter := filepath.Join(root, ".venv", "bin", "python")
	if runtime.GOOS == "windows" {
		interpreter = filepath.Join(root, ".venv", "Scripts", "python.exe")
	}
	if err := os.MkdirAll(filepath.Dir(interpreter), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(interpreter, []byte("#!/bin/sh\necho ran > unexpected\n"), 0700); err != nil {
		t.Fatal(err)
	}
	envs, err := s.NotebookEnvironments(ctx, root, name)
	if err != nil || len(envs) == 0 || envs[0] != interpreter {
		t.Fatal(envs, err)
	}
	if _, err := s.StartNotebookKernel(ctx, root, name, interpreter, false); err == nil {
		t.Fatal("started before trust")
	}
	if _, err := s.StartNotebookKernel(ctx, root, name, filepath.Join(root, "unlisted"), true); err == nil {
		t.Fatal("accepted unlisted runtime")
	}
	if _, err := os.Stat(filepath.Join(root, "unexpected")); !os.IsNotExist(err) {
		t.Fatal("discovery ran an interpreter")
	}
	for _, path := range []string{".git/foreign.ipynb", "../sibling.ipynb", "x.txt", "missing.ipynb"} {
		if _, err := s.NotebookEnvironments(ctx, root, path); err == nil {
			t.Errorf("accepted %s", path)
		}
	}
	if _, err := s.NotebookEnvironments(ctx, t.TempDir(), name); err == nil {
		t.Error("unregistered workspace")
	}
	if _, err := s.RunNotebookCell(ctx, "invalid", "1"); err == nil {
		t.Error("unknown session")
	}
	if runtime.GOOS != "windows" {
		if err := os.WriteFile(interpreter, []byte("#!/bin/sh\necho '{\"status\":\"missing\"}'\n"), 0700); err != nil {
			t.Fatal(err)
		}
		if _, err := s.StartNotebookKernel(ctx, root, name, interpreter, true); err == nil || !strings.Contains(err.Error(), "ipykernel") {
			t.Errorf("missing setup error: %v", err)
		}
	}
}

// Set WORK_TEST_NOTEBOOK_PYTHON to the absolute path of a Python environment
// with ipykernel installed. Do not run a user's ambient Python during CI.
func TestNotebookLocalKernel(t *testing.T) {
	python := os.Getenv("WORK_TEST_NOTEBOOK_PYTHON")
	if python == "" {
		t.Skip("set WORK_TEST_NOTEBOOK_PYTHON to an isolated interpreter with ipykernel")
	}
	s, root := repository(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("PATH", filepath.Dir(python)+string(os.PathListSeparator)+os.Getenv("PATH"))
	ctx, cancel := context.WithTimeout(t.Context(), 40*time.Second)
	defer cancel()
	name := "演示.ipynb"
	if err := os.WriteFile(filepath.Join(root, name), []byte(`{"nbformat":4,"cells":[]}`), 0600); err != nil {
		t.Fatal(err)
	}
	envs, err := s.NotebookEnvironments(ctx, root, name)
	if err != nil || !slices.Contains(envs, python) {
		t.Fatal(envs, err)
	}
	id, err := s.StartNotebookKernel(ctx, root, name, python, true)
	if err != nil {
		t.Fatal(err)
	}
	defer s.StopNotebookKernel(ctx, id)
	run := func(code, want string) {
		t.Helper()
		out, err := s.RunNotebookCell(ctx, id, code)
		if err != nil || !json.Valid([]byte(out)) || !strings.Contains(out, want) {
			t.Fatal(out, err)
		}
	}
	run("value=42\nprint('中文')", "中文")
	run("value+1", `"text/plain": "43"`)
	run("from IPython.display import display,clear_output\nprint('old')\nclear_output(wait=True)\ndisplay('new')", "new")
	run("print('X'*600000)", "已截断")
	run("raise ValueError('bad')", "ValueError")
	done := make(chan string, 1)
	go func() {
		out, _ := s.RunNotebookCell(ctx, id, "from pathlib import Path\nPath('started').touch()\nimport time\ntime.sleep(30)")
		done <- out
	}()
	for {
		if _, err := os.Stat(filepath.Join(root, "started")); err == nil {
			break
		}
		select {
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		case <-time.After(30 * time.Millisecond):
		}
	}
	if _, err = s.RunNotebookCell(ctx, id, "1"); err == nil {
		t.Fatal("accepted overlapping cells")
	}
	if err = s.InterruptNotebookCell(ctx, id); err != nil {
		t.Fatal(err)
	}
	select {
	case msg := <-done:
		if !strings.Contains(msg, "KeyboardInterrupt") {
			t.Fatal(msg)
		}
	case <-time.After(8 * time.Second):
		t.Fatal("could not interrupt kernel")
	}
	backend.ShutdownWindowSessions(s, 91)
	run("value", `"text/plain": "42"`)
	backend.ShutdownWindowSessions(s, 0)
	if _, err = s.RunNotebookCell(ctx, id, "1"); err == nil {
		t.Error("kernel survived window shutdown")
	}
}
