package backend_test

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"

	"ttjl/work/internal/backend"
)

func TestSidebarOpenInApplications(t *testing.T) {
	s, repo := repository(t)
	s.Projects.File = filepath.Join(t.TempDir(), "projects.json")
	apps, err := s.OpenInApplications()
	if err != nil || len(apps) != 1 || apps[0].Command != "code" {
		t.Fatalf("%v %v", apps, err)
	}
	app := backend.OpenInApplication{ID: "fixture", Label: "  Editor ", Command: "test-editor --reuse-window"}
	for _, rows := range [][]backend.OpenInApplication{{app, app}, {{ID: "file-manager", Label: "bad", Command: "bad"}}, {{ID: "a", Label: "bad", Command: "\x00"}}, make([]backend.OpenInApplication, 9)} {
		if _, err := s.SetOpenInApplications(rows); err == nil {
			t.Fatal("invalid app list saved")
		}
	}
	apps, err = s.SetOpenInApplications([]backend.OpenInApplication{app})
	if err != nil || apps[0].Label != "Editor" {
		t.Fatal(apps, err)
	}
	next, err := s.OpenInApplications()
	if err != nil || !slices.Equal(apps, next) {
		t.Fatal(next, err)
	}
	if s.OpenWorkspaceIn(t.Context(), repo, "", "vscode") == nil || s.OpenWorkspaceIn(t.Context(), t.TempDir(), "", "fixture") == nil {
		t.Fatal("unknown editor or folder accepted")
	}
	if _, err = s.SetOpenInApplications(nil); err != nil {
		t.Fatal(err)
	}
	if apps, err = s.OpenInApplications(); err != nil || apps == nil || len(apps) != 0 {
		t.Fatal("deleted preset returned", apps, err)
	}
	binary, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	app.Command = "\"" + binary + "\" -x 'fixed value'"
	path := filepath.Join(repo, "directory with spaces ; example")
	cmd, err := backend.OpenInCommand(app, path)
	if err != nil || !slices.Equal(cmd.Args, []string{binary, "-x", "fixed value", path}) || cmd.Dir != path {
		t.Fatal(cmd, err)
	}
	for _, command := range []string{"./editor", "../editor", "\"bad"} {
		if _, err := backend.EditorArgs(command); err == nil {
			t.Fatal("invalid editor", command)
		}
	}
}

func TestOpenInApplicationIcons(t *testing.T) {
	s, _ := repository(t)
	dir := t.TempDir()
	s.Projects.File = filepath.Join(dir, "projects.json")
	app := backend.OpenInApplication{ID: "custom", Label: "RS Code", Command: "rscode"}
	const prefix = "data:image/png;base64,"
	png := prefix + base64.StdEncoding.EncodeToString(makeTestPNG(t, 64, 64))
	for _, icon := range []string{"rscode", "terminal", png, ""} {
		app.Icon = icon
		if _, err := s.SetOpenInApplications([]backend.OpenInApplication{app}); err != nil {
			t.Fatal(err)
		}
		rows, err := s.OpenInApplications()
		if err != nil || len(rows) != 1 || rows[0] != app {
			t.Fatal("icon did not round-trip", err)
		}
	}
	for _, icon := range []string{"https://example.invalid/icon.png", "data:image/svg+xml,<svg/>", prefix + "invalid", png[:len(png)-12], prefix + base64.StdEncoding.EncodeToString(makeTestPNG(t, 65, 1)), prefix + strings.Repeat("a", 45000)} {
		app.Icon = icon
		if _, err := s.SetOpenInApplications([]backend.OpenInApplication{app}); err == nil {
			t.Fatal("accepted invalid icon")
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "open-in.json"), []byte(`[{"id":"custom","label":"RS Code","command":"rscode","icon":"broken"}]`), 0600); err != nil {
		t.Fatal(err)
	}
	app.Icon = ""
	if rows, err := s.OpenInApplications(); err != nil || len(rows) != 1 || rows[0] != app {
		t.Fatal("damaged icon disabled the application", err)
	}
}

func TestOpenWorkspaceFileInCustomEditor(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("uses a POSIX editor script")
	}
	s, repo := repository(t)
	bin := t.TempDir()
	s.Projects.File = filepath.Join(bin, "projects.json")
	t.Setenv("PATH", bin)
	app := backend.OpenInApplication{ID: "custom", Label: "RS Code", Command: "rscode"}
	if _, err := s.SetOpenInApplications([]backend.OpenInApplication{app}); err != nil {
		t.Fatal(err)
	}
	const relative = "目录/hello ; world.txt"
	target := filepath.Join(repo, relative)
	if err := os.Mkdir(filepath.Dir(target), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, nil, 0600); err != nil {
		t.Fatal(err)
	}
	target, err := filepath.EvalSymlinks(target)
	if err != nil {
		t.Fatal(err)
	}
	cli := filepath.Join(bin, "rscode")
	if err := os.WriteFile(cli, []byte("#!/bin/sh\nprintf '%s\\n' \"$PWD\" \"$@\" > received\n"), 0700); err != nil {
		t.Fatal(err)
	}
	cmd, err := backend.OpenInCommand(app, target)
	if err != nil || cmd.Dir != filepath.Dir(target) || !slices.Contains(cmd.Env, "PWD="+cmd.Dir) {
		t.Fatal("incorrect editor working directory", cmd, err)
	}
	if err := s.OpenWorkspaceFileIn(t.Context(), repo, relative, app.ID); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(filepath.Join(cmd.Dir, "received")); err != nil || string(got) != cmd.Dir+"\n"+target+"\n" {
		t.Fatalf("editor received %q, %v", got, err)
	}
	if err := os.WriteFile(cli, []byte("#!/bin/sh\nexit 23\n"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := s.OpenWorkspaceFileIn(t.Context(), repo, relative, app.ID); err == nil || !strings.Contains(err.Error(), "23") {
		t.Fatal("early editor failure was not reported", err)
	}
}

func TestOpenInRSCodeBundle(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("macOS Launch Services")
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	bundle := filepath.Join(root, "RSCode.app")
	cli := filepath.Join(bundle, "Contents/Resources/app/bin/code")
	if err := os.MkdirAll(filepath.Dir(cli), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cli, nil, 0700); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(root, "rscode")
	if err := os.Symlink(cli, link); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", root)
	app := backend.OpenInApplication{Command: "rscode"}
	target := filepath.Join(root, "目录 name.txt")
	if err := os.WriteFile(target, nil, 0600); err != nil {
		t.Fatal(err)
	}
	for _, item := range []string{root, target} {
		cmd, err := backend.OpenInCommand(app, item)
		if err != nil || cmd.Dir != root || !slices.Equal(cmd.Args, []string{"/usr/bin/open", "-a", bundle, item}) {
			t.Fatal(cmd, err)
		}
	}
	app.Command = "rscode --reuse-window"
	cmd, err := backend.OpenInCommand(app, target)
	if err != nil || !slices.Equal(cmd.Args, []string{link, "--reuse-window", target}) {
		t.Fatal("custom arguments were lost", cmd, err)
	}
}

func TestSidebarProjectRemovalAndOpenInLinkedWorktree(t *testing.T) {
	s, root := repository(t)
	_, other := repository(t)
	ctx := t.Context()
	linked := filepath.Join(t.TempDir(), "topic")
	if _, err := backend.Git(ctx, root, "worktree", "add", linked, "dev"); err != nil {
		t.Fatal(err)
	}
	board, err := s.ListWorktrees(ctx, root)
	if err != nil {
		t.Fatal(err)
	}
	var id string
	for _, w := range board.Worktrees {
		if !w.Primary {
			id = w.ID
		}
	}
	if id == "" {
		t.Fatal("no linked worktree")
	}
	real, _ := backend.CanonicalPath(linked)
	if got, err := backend.SidebarDirectory(s, ctx, root, id); err != nil || got != real || s.Projects.Current != root || len(s.Projects.Paths) != 1 {
		t.Fatal(got, err)
	}
	if _, err := backend.SidebarDirectory(s, ctx, root, strings.Repeat("a", 64)); err == nil {
		t.Fatal("unknown checkout")
	}
	p := s.Projects
	p.File = filepath.Join(t.TempDir(), "projects.json")
	p.Paths = []string{root, linked, other}
	for _, paths := range [][]string{{root}, {root, linked, other}, {root, other}} {
		if _, err := s.RemoveWorkspaceProject(ctx, root, paths); err == nil || len(p.Paths) != 3 {
			t.Fatal("stale/unrelated selection", paths)
		}
	}
	p.WindowPaths = map[int]string{42: linked}
	if _, err = s.RemoveWorkspaceProject(ctx, root, []string{root, linked}); err == nil {
		t.Fatal("removed another window's project")
	}
	delete(p.WindowPaths, 42)
	w, err := s.RemoveWorkspaceProject(ctx, root, []string{root, linked})
	if err != nil || w.Path != other || len(w.Recent) != 1 || !backend.ValidDirectory(root) || !backend.ValidDirectory(linked) {
		t.Fatal(w, err)
	}
	w, err = s.RemoveWorkspaceProject(ctx, other, []string{other})
	if err != nil || w.Path != "" || len(w.Recent) > 0 || !backend.ValidDirectory(other) {
		t.Fatal(w, err)
	}
}

func TestSidebarExplicitRemovalIsRespectedOnRelaunch(t *testing.T) {
	service, a := repository(t)
	_, b := repository(t)
	_, c := repository(t)
	home := t.TempDir()
	for _, key := range []string{"HOME", "XDG_CONFIG_HOME", "AppData"} {
		t.Setenv(key, home)
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	service.Projects.File = filepath.Join(dir, "com.ttjl.work", "projects.json")
	service.Projects.Paths = []string{a, b}
	t.Chdir(a)
	if _, err := service.RemoveWorkspaceProject(t.Context(), a, []string{a}); err != nil {
		t.Fatal(err)
	}
	if got := backend.NewProjectStore().Paths; !slices.Equal(got, []string{b}) {
		t.Fatalf("removed repo returned: %v", got)
	}
	t.Chdir(c)
	reloaded := backend.NewProjectStore()
	if !slices.Contains(reloaded.Paths, c) {
		t.Errorf("unrelated launch repo was dropped: %v", reloaded.Paths)
	}
	if err := reloaded.SelectPath(0, a); err != nil {
		t.Fatal(err)
	}
	if slices.Contains(backend.NewProjectStore().Dismissed, backend.ProjectFingerprint(a)) {
		t.Error("reopened repo is still excluded")
	}
	if err := service.NotifyWorkspaceTurn(t.Context(), b, "tab-test", false); err != nil {
		t.Fatal(err)
	}
}
