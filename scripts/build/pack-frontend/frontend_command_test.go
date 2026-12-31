package main

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Opt in with two test builds of the Windows entry point: one with the
// WORK_WINDOWS_STORED=1 generated digests, the other without the generated file.
// Always run private copies. A non-Windows build must explicitly enable the
// Windows argument branch via a test-only go build -overlay.
func TestProductionPrepareFrontendCommand(t *testing.T) {
	packaged, empty := os.Getenv("WORK_TEST_PREPARE_EXE"), os.Getenv("WORK_TEST_SKIP_PREPARE_EXE")
	if packaged == "" && empty == "" {
		t.Skip("requires both test builds of --prepare-frontend")
	}
	if packaged == "" || empty == "" {
		t.Fatal("set WORK_TEST_PREPARE_EXE and WORK_TEST_SKIP_PREPARE_EXE")
	}
	read := func(path string) []byte {
		t.Helper()
		data, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	dir, cwd := filepath.Join(t.TempDir(), "Work 安装目录"), t.TempDir()
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	write := func(path string, data []byte) {
		t.Helper()
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	install := func(src, name string) string {
		t.Helper()
		dst := filepath.Join(dir, name+".exe")
		if err := os.WriteFile(dst, read(src), 0700); err != nil {
			t.Fatal(err)
		}
		return dst
	}
	path, unrelated := filepath.Join(dir, "frontend.zip"), filepath.Join(cwd, "frontend.zip")
	write(unrelated, []byte("unrelated"))
	run := func(phase, exe string, want int) {
		t.Helper()
		ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, exe, "--prepare-frontend")
		cmd.Dir = cwd
		out, err := cmd.CombinedOutput()
		if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != want {
			t.Fatalf("%s: expected exit %d; got %v: %s", phase, want, err, out)
		}
		if string(read(unrelated)) != "unrelated" {
			t.Fatalf("%s: modified the working directory archive", phase)
		}
		files, err := os.ReadDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		for _, file := range files {
			if filepath.Ext(file.Name()) != ".exe" && file.Name() != "frontend.zip" {
				t.Fatalf("%s: leftover file %s", phase, file.Name())
			}
		}
		t.Logf("%s: exit %d", phase, want)
	}
	run("no digests", install(empty, "Empty"), 0)
	exe := install(packaged, "Work")
	run("missing archive", exe, 1)
	write(path, []byte("damaged"))
	run("damaged archive", exe, 1)
	if string(read(path)) != "damaged" {
		t.Fatal("failure changed the original archive")
	}
	raw, packed := read("../../../resources/windows/frontend.zip"), read("../../../build/frontend.zip")
	if bytes.Equal(raw, packed) {
		t.Fatal("repack with WORK_WINDOWS_STORED=1")
	}
	write(path, raw)
	run("prepare", exe, 0)
	if !bytes.Equal(read(path), packed) {
		t.Fatal("different bytes from production package")
	}
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	run("already prepared", exe, 0)
	after, err := os.Stat(path)
	if err != nil || !os.SameFile(before, after) || !bytes.Equal(read(path), packed) {
		t.Fatal("repeat replaced or modified the archive", err)
	}
}
