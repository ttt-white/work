package backend_test

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"ttjl/work/internal/backend"
)

func TestExplorerConversationFolder(t *testing.T) {
	s, c, bin := automationFixture(t)
	ctx := t.Context()
	scope := fileScope(c.ProjectPath)
	folder := backend.ConversationFolder{Workspace: &scope, ChatID: "chat-1"}
	t.Setenv("ORCA_CHAT_SCRATCH_DIR", "stale")
	t.Setenv("ORCA_CHAT_VISUALS_DIR", "legacy")
	cli := filepath.Join(bin, "pi")
	script, err := os.ReadFile(cli)
	if err != nil {
		t.Fatal(err)
	}
	writePickerFixture(t, cli, strings.Replace(string(script), "set -eu", `set -eu
[ -z "${ORCA_CHAT_VISUALS_DIR:-}" ] || exit 1
printf '%s\n' "${ORCA_CHAT_SCRATCH_DIR:-}" >> "$TEST_AUTOMATION/scratch"`, 1))
	run := func(id string) {
		t.Helper()
		_, err := backend.RunTurn(s, ctx, backend.TurnRequest{Agent: c.Agent, Model: c.Model, Path: c.ProjectPath, Branch: scope.Branch, TabID: id, Prompt: "你好"}, func(string) error { return nil }, nil)
		if err != nil {
			t.Fatal(err)
		}
	}
	run("chat-1")
	run("chat-1")
	run("chat-2")
	run("")
	log, err := os.ReadFile(filepath.Join(bin, "scratch"))
	if err != nil {
		t.Fatal(err)
	}
	dirs := strings.Split(string(log), "\n")
	if len(dirs) != 5 || dirs[0] == "" || dirs[0] != dirs[1] || dirs[1] == dirs[2] || dirs[3] != "" || len(filepath.Base(dirs[0])) != 32 || filepath.Base(filepath.Dir(dirs[0])) != "chat-scratch" {
		t.Fatal(dirs)
	}
	file := explorerFixture(t, dirs[0], "结果/中文 文件.txt", "对话产物")
	target, err := s.ResolveConversationItem(ctx, folder, filepath.Dir(file))
	if err != nil || !target.Directory || target.Path != "结果" || target.Root != dirs[0] {
		t.Fatal(target, err)
	}
	listing, err := s.ListConversationDirectory(ctx, folder, "结果")
	if err != nil || len(listing) != 1 || !listing[0].Linked || listing[0].Path != "结果/中文 文件.txt" {
		t.Fatal(listing, err)
	}
	doc, err := s.ReadConversationFile(ctx, folder, listing[0].Path)
	if err != nil || doc.Content != "对话产物" || !doc.Linked {
		t.Fatal(doc, err)
	}
	if _, err = s.ResolveWorkspaceLink(ctx, scope, file, ""); err == nil {
		t.Fatal("chat file granted project access")
	}
	other := folder
	other.ChatID = "chat-2"
	if _, err = s.ResolveConversationItem(ctx, other, file); err == nil {
		t.Fatal("cross-chat access")
	}
	if err = os.Symlink(filepath.Dir(file), filepath.Join(dirs[2], "alias")); err != nil {
		t.Fatal(err)
	}
	if _, err = s.ListConversationDirectory(ctx, other, "alias"); err == nil {
		t.Fatal("followed symlink")
	}
	for _, path := range []string{"../outside", ".git/HEAD", "alias/中文 文件.txt", file} {
		if _, err = s.ReadConversationFile(ctx, other, path); err == nil {
			t.Fatalf("accepted %q", path)
		}
	}
	if _, err = backend.Git(ctx, scope.Path, "checkout", "dev"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.ListConversationDirectory(ctx, folder, ""); err == nil {
		t.Fatal("stale branch")
	}
	scope.Branch = "dev"
	s.Projects.Current = t.TempDir()
	if _, err = s.ListConversationDirectory(ctx, folder, ""); err == nil {
		t.Fatal("stale project")
	}
	s.Projects.Current = scope.Path
	if err = os.Rename(dirs[0], dirs[0]+"-before"); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(dirs[2], dirs[0]); err != nil {
		t.Fatal(err)
	}
	if _, err = s.ListConversationDirectory(ctx, folder, ""); err == nil {
		t.Fatal("accepted replaced root")
	}
	run("chat-1")
	log, err = os.ReadFile(filepath.Join(bin, "scratch"))
	if err != nil || !strings.HasSuffix(string(log), "\n\n\n") {
		t.Fatal(string(log), err)
	}
}

func TestExplorerLinkDestination(t *testing.T) {
	s, dir := repository(t)
	ctx := t.Context()
	scope := fileScope(dir)
	file := explorerFixture(t, dir, "src/项目/hello.ts", "text")
	root, err := backend.CanonicalPath(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{".", "src/项目/", filepath.Join(root, "src"), "src/项目/hello.ts", "src/../src/项目/hello.ts"} {
		target, err := s.ResolveWorkspaceLink(ctx, scope, source, "")
		if err != nil || target.Directory == strings.HasSuffix(source, "hello.ts") || target.Root != root {
			t.Fatal(target, err)
		}
	}
	if err = os.Symlink(file, filepath.Join(dir, "alias")); err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{"", "../", ".git/HEAD", "alias", "other.go", t.TempDir()} {
		if _, err = s.ResolveWorkspaceLink(ctx, scope, source, ""); err == nil {
			t.Fatal("invalid destination", source)
		}
	}
}

func TestExplorerTerminalFileReadings(t *testing.T) {
	s, dir := repository(t)
	scope := fileScope(dir)
	ctx := t.Context()
	file := explorerFixture(t, dir, "src/示例 demo.ts", "ok")
	target := explorerFixture(t, t.TempDir(), "other.ts", "other")
	if err := os.Symlink(file, filepath.Join(dir, "alias")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Dir(target), filepath.Join(dir, "other")); err != nil {
		t.Fatal(err)
	}
	alias := file
	if runtime.GOOS == "darwin" {
		alias = strings.TrimPrefix(file, "/private")
	}
	t.Setenv("HOME", dir)
	probes := []backend.TerminalFileCandidate{
		{Path: "src/示例 demo.ts"}, {Path: "../outside"}, {Path: "src/", RepoRoot: true}, {Path: alias},
		{Path: ".git/HEAD"}, {Path: "alias"}, {Path: "other/other.ts"}, {Path: target}, {Path: "//server/file.md"},
		{Path: "./"}, {Path: ""}, {Path: "~/src/示例 demo.ts"}, {Path: "missing.ts"}, {Path: "src/示例 demo.ts\x00x"},
	}
	found, err := s.ResolveTerminalFiles(ctx, scope, "", probes)
	if err != nil {
		t.Fatal(err)
	}
	indexes := []int{0, 2, 3, 9, 11}
	if len(found) != len(indexes) {
		t.Fatal(found)
	}
	for i, index := range indexes {
		match := found[i]
		if match.Index != index || match.Target.Directory != (index == 2 || index == 9) || (!match.Target.Directory && match.Target.Path != "src/示例 demo.ts") {
			t.Fatal(match)
		}
	}
	if _, err := s.ResolveTerminalFiles(ctx, scope, "", make([]backend.TerminalFileCandidate, 129)); err == nil {
		t.Fatal("oversized batch")
	}
	stale := scope
	stale.Branch += "-stale"
	if _, err := s.ResolveTerminalFiles(ctx, stale, "", probes); err == nil {
		t.Fatal("stale branch")
	}
	s.Projects.Current = filepath.Dir(target)
	if _, err := s.ResolveTerminalFiles(ctx, scope, "", probes); err == nil {
		t.Fatal("stale project")
	}
}
