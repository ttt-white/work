package backend_test

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"ttjl/work/internal/backend"
)

func newAdmissionService(t *testing.T) (*backend.AppService, backend.ProjectLocation) {
	t.Helper()
	home, err := backend.CanonicalPath(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	s := &backend.AppService{Projects: &backend.ProjectStore{File: filepath.Join(home, "projects.json")}}
	loc, err := s.ProjectLocation(t.Context(), false)
	if err != nil || !loc.GitAvailable || loc.CreateParent != filepath.Join(home, "work", "projects") {
		t.Fatalf("%+v %v", loc, err)
	}
	return s, loc
}
func configureFixtureGit(t *testing.T) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(os.Getenv("HOME"), ".gitconfig"), []byte("[user]\nname = Fixture\nemail = fixture@example.invalid\n[commit]\ngpgsign = false\n"), 0600); err != nil {
		t.Fatal(err)
	}
}
func TestProjectAdmissionCreateAndReuse(t *testing.T) {
	s, loc := newAdmissionService(t)
	ctx := t.Context()
	configureFixtureGit(t)
	for _, name := range []string{"", ".", "..", "a/b", `a\b`, ".git", "a\x00b"} {
		if _, err := s.AdmitWorkspaceProjects(ctx, backend.ProjectAdmission{Kind: "folder", Parent: loc.CreateParent, Name: name}, nil); err == nil {
			t.Fatalf("accepted %q", name)
		}
	}
	if _, err := s.AdmitWorkspaceProjects(ctx, backend.ProjectAdmission{Kind: "git", Parent: t.TempDir(), Name: "unpicked"}, nil); err == nil {
		t.Fatal("accepted parent without picker")
	}
	req := backend.ProjectAdmission{Kind: "git", Name: "New Project", Parent: loc.CreateParent}
	result, err := s.AdmitWorkspaceProjects(ctx, req, nil)
	if err != nil || result.Workspace.Branch == "" {
		t.Fatalf("%+v %v", result, err)
	}
	path := result.Workspace.Path
	if log, e := backend.Git(ctx, path, "log", "--format=%s"); e != nil || log != "初始化项目" {
		t.Fatalf("%s %v", log, e)
	}
	if _, err = s.AdmitWorkspaceProjects(ctx, req, nil); err != nil || len(s.Projects.Paths) != 1 {
		t.Fatalf("duplicate: %v %v", s.Projects.Paths, err)
	}
	s.Projects.Picker(0).Parent = path
	result, err = s.AdmitWorkspaceProjects(ctx, backend.ProjectAdmission{Kind: "folder", Name: "nested", Parent: path}, nil)
	if err != nil || result.Workspace.Branch != "" || len(result.Workspace.Branches) != 0 {
		t.Fatalf("folder inherited enclosing repo %+v %v", result, err)
	}
	if _, err := os.Stat(filepath.Join(path, "nested", ".git")); !os.IsNotExist(err) {
		t.Fatalf("unexpected Git metadata: %v", err)
	}
}

func TestProjectAdmissionBrowseWithReview(t *testing.T) {
	s, loc := newAdmissionService(t)
	ctx := t.Context()
	parent := loc.CloneParent
	for _, dir := range []string{"a", "src/b", "src/ignored", "node_modules/some", ".git-data/c", "a/sub", "d/e/f/g", "testdata/skip", "testdata/allowed"} {
		repo := filepath.Join(parent, dir)
		if err := os.MkdirAll(repo, 0755); err != nil {
			t.Fatal(err)
		}
		if _, err := backend.Git(ctx, repo, "init", "-b", "main"); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(parent, ".gitignore"), []byte("src/ignored/\ntestdata/*\n!testdata/allowed\n.git-data/\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(parent, "a"), filepath.Join(parent, "alias")); err != nil {
		t.Log(err)
	}
	reviews, err := s.Projects.ReviewFolders(ctx, []string{parent})
	if err != nil || len(reviews) != 1 || reviews[0].Git {
		t.Fatalf("%v %v", reviews, err)
	}
	wanted := []string{filepath.Join(parent, "a"), filepath.Join(parent, "src", "b"), filepath.Join(parent, "testdata", "allowed")}
	if !slices.Equal(reviews[0].Repositories, wanted) {
		t.Fatalf("unexpected nested results %v", reviews)
	}
	skip := filepath.Join(parent, "src", "ignored")
	if _, err := s.AdmitWorkspaceProjects(ctx, backend.ProjectAdmission{Kind: "browse", Paths: []string{wanted[0], skip}}, nil); err == nil || len(s.Projects.Paths) > 0 {
		t.Fatal("unreviewed directory registered")
	}
	result, err := s.AdmitWorkspaceProjects(ctx, backend.ProjectAdmission{Kind: "browse", Paths: wanted}, nil)
	if err != nil || !slices.Equal(s.Projects.Paths, wanted) || result.Workspace.Path != wanted[0] || result.Workspace.Recent[1].Branch != "main" {
		t.Fatalf("%v %v", result, err)
	}
	if _, err := s.AdmitWorkspaceProjects(ctx, backend.ProjectAdmission{Kind: "browse", Paths: []string{parent}}, nil); err == nil {
		t.Fatal("picker was reusable")
	}
	batch, err := s.Projects.ReviewFolders(ctx, []string{parent, wanted[0]})
	if err != nil || len(batch) != 2 || len(batch[0].Repositories) != 0 {
		t.Fatalf("%+v %v", batch, err)
	}
	if _, err := s.AdmitWorkspaceProjects(ctx, backend.ProjectAdmission{Kind: "browse", Paths: []string{parent}}, nil); err == nil {
		t.Fatal("batch registered plain folder without confirmation")
	}
	plain := t.TempDir()
	review, err := s.Projects.ReviewFolders(ctx, []string{plain})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(plain, plain+"-renamed"); err != nil {
		t.Fatal(err)
	}
	defer os.Rename(plain+"-renamed", plain)
	if err = os.Mkdir(plain, 0755); err != nil {
		t.Fatal(err)
	}
	defer os.Remove(plain)
	if _, err := s.AdmitWorkspaceProjects(ctx, backend.ProjectAdmission{Kind: "browse", Paths: []string{review[0].Path}}, nil); err == nil {
		t.Fatal("replaced folder was registered")
	}
}

func TestProjectAdmissionCloneConflictAndRollback(t *testing.T) {
	s, loc := newAdmissionService(t)
	ctx := t.Context()
	configureFixtureGit(t)
	_, repo := repository(t)
	parent := loc.CloneParent
	name := filepath.Base(repo)
	dest := filepath.Join(parent, name)
	if err := os.MkdirAll(dest, 0755); err != nil {
		t.Fatal(err)
	}
	keep := filepath.Join(dest, "user.txt")
	if err := os.WriteFile(keep, []byte("mine"), 0600); err != nil {
		t.Fatal(err)
	}
	req := backend.ProjectAdmission{Kind: "clone", Parent: parent, URL: repo}
	result, err := s.AdmitWorkspaceProjects(ctx, req, nil)
	if err != nil || result.Conflict != name || result.SuggestedName == "" || result.Workspace.Path != "" || len(s.Projects.Paths) > 0 {
		t.Fatalf("conflict %+v %v", result, err)
	}
	req.Name = result.SuggestedName
	empty := filepath.Join(parent, req.Name)
	if err := os.Mkdir(empty, 0700); err != nil {
		t.Fatal(err)
	}
	before, _ := os.Stat(empty)
	result, err = s.AdmitWorkspaceProjects(ctx, req, nil)
	if err != nil || result.Workspace.Path != empty || result.Workspace.Branch != "main" {
		t.Fatalf("clone %+v %v", result, err)
	}
	after, _ := os.Stat(empty)
	if !os.SameFile(before, after) {
		t.Fatal("empty directory replaced")
	}
	if _, err = s.AdmitWorkspaceProjects(ctx, req, nil); err != nil || len(s.Projects.Paths) != 1 {
		t.Fatal("clone not reused", err)
	}
	req.URL = filepath.Join(repo, "missing")
	req.Name = "other"
	if _, err = s.AdmitWorkspaceProjects(ctx, req, nil); err == nil {
		t.Fatal("missing source cloned")
	}
	if _, err = os.Stat(filepath.Join(parent, "other")); !os.IsNotExist(err) {
		t.Fatal("left partial checkout", err)
	}
	req.Name = "interrupted"
	req.URL = repo
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err = s.AdmitWorkspaceProjects(cancelled, req, nil); err == nil {
		t.Fatal("cancelled clone published")
	}
	if data, err := os.ReadFile(keep); err != nil || string(data) != "mine" {
		t.Fatal("overwrote existing directory", err)
	}
	rows, _ := os.ReadDir(parent)
	if len(rows) != 2 {
		t.Fatalf("left temporary clone %v", rows)
	}
}

func TestProjectAdmissionMissingIdentity(t *testing.T) {
	s, loc := newAdmissionService(t)
	if err := os.WriteFile(filepath.Join(os.Getenv("HOME"), ".gitconfig"), []byte("[user]\nuseConfigOnly = true\n"), 0600); err != nil {
		t.Fatal(err)
	}
	existing := filepath.Join(loc.CreateParent, "existing")
	if err := os.MkdirAll(existing, 0755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"existing", "new"} {
		if _, err := s.AdmitWorkspaceProjects(t.Context(), backend.ProjectAdmission{Kind: "git", Parent: loc.CreateParent, Name: name}, nil); err == nil {
			t.Fatal("expected missing author error")
		}
	}
	if rows, e := os.ReadDir(existing); e != nil || len(rows) != 0 {
		t.Fatalf("empty folder modified %v %v", rows, e)
	}
	if rows, e := os.ReadDir(loc.CreateParent); e != nil || len(rows) != 1 || len(s.Projects.Paths) != 0 {
		t.Fatalf("left partial init %v %v", rows, e)
	}
}
func TestProjectCloneSource(t *testing.T) {
	for _, bad := range []string{"--local", "https://host/..", "ext::noop", "scheme://foo/repo", "https://name:secret@host/path.git", "git@example.com:foo/..", "a\nb"} {
		if _, _, _, err := backend.ProjectCloneSource(bad); err == nil {
			t.Errorf("invalid source accepted %q", bad)
		}
	}
	for _, raw := range []string{"https://github.com/you/demo/tree/dev", "git@example.com:you/demo.git", "ssh://git@example.com/you/demo.git/", "file:///you/demo.git"} {
		result, name, owner, err := backend.ProjectCloneSource(raw)
		if err != nil || name != "demo" || owner != "you" || strings.Contains(result, "/tree/") {
			t.Fatalf("%q => %q %q %q %v", raw, result, name, owner, err)
		}
	}
}
