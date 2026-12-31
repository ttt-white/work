//go:build roadmap_native && !plugin_native

package backend

import (
	"crypto/rand"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/egoist/mygo/plugins/sqlite"
)

// Read the actual screen cells in an independent Vim process, not just its arguments.
func TestEditorNativeOpenIn(t *testing.T) {
	if !validExecutable("/usr/bin/vim") {
		t.Skip("requires the macOS Vim executable")
	}
	root, err := filepath.EvalSymlinks(nativeRoadmap.Projects.Current)
	if err != nil {
		t.Fatal(err)
	}
	dir, err := os.MkdirTemp(root, "editor-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	path := filepath.Join(dir, "文档 ; local.txt")
	relative, err := filepath.Rel(root, path)
	if err != nil {
		t.Fatal(err)
	}
	const firstLine = "Rendered by Vim"
	if err = os.WriteFile(path, []byte(firstLine+"\nsecond line\n"), 0600); err != nil {
		t.Fatal(err)
	}
	profile := t.TempDir()
	script, capture := filepath.Join(profile, "read.vim"), filepath.Join(profile, "capture")
	probe := fmt.Sprintf(`set nonumber nowrap nofoldenable
redraw!
let rendered = join(map(range(1,15), 'screenstring(1,v:val)'), '')
call writefile([fnamemodify(argv(0), ':p'), getcwd(), expand('%%:p'), getline(2), rendered], %q)
qa!
`, capture)
	if err = os.WriteFile(script, []byte(probe), 0600); err != nil {
		t.Fatal(err)
	}
	settings := nativeRoadmap.Projects.openInFile()
	if _, err := os.Lstat(settings); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("expected an empty test profile", err)
	}
	t.Cleanup(func() { os.Remove(settings) })
	command := fmt.Sprintf(`/usr/bin/vim -Nu NONE -U NONE --noplugin --not-a-term -n -i NONE -T xterm -R -S %q --`, script)
	eval := roadmapWebView(t)
	if got := eval(fmt.Sprintf(`const w=await call('AppService.Workspace','');
 const set=command=>call('AppService.SetOpenInApplications',[{id:'test-vim',label:'Vim',command}]);
 await set(%q);
 try {await call('AppService.OpenWorkspaceIn',w.path,'','test-vim');return 'missing executable accepted'}
 catch(e){if(!String(e).includes('找不到编辑器'))return String(e)}
 await set(%q);
 const [app]=await call('AppService.OpenInApplications');
 if(app.id!=='test-vim')return 'missing editor';
 await call('AppService.OpenWorkspaceIn',w.path,'',app.id);
 return true;`, filepath.Join(profile, "missing"), command)); got != true {
		t.Fatal(got)
	}
	read := func(target, cwd string) []string {
		t.Helper()
		data, err := os.ReadFile(capture)
		lines := strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
		if err != nil || len(lines) != 5 || filepath.Clean(lines[0]) != target || lines[1] != cwd || filepath.Clean(lines[2]) != target {
			t.Fatalf("Vim target or working directory mismatch: %q %v", data, err)
		}
		return lines
	}
	read(root, root)
	if err := os.Remove(capture); err != nil {
		t.Fatal(err)
	}
	if got := eval(fmt.Sprintf(`const w=await call('AppService.Workspace','');
 const openFile=relative=>call('AppService.OpenWorkspaceFileIn',w.path,relative,'test-vim');
 try {await openFile('missing.txt');return 'missing file accepted'} catch {}
 await openFile(%q);return true;`, relative)); got != true {
		t.Fatal(got)
	}
	if lines := read(path, dir); lines[3] != "second line" || lines[4] != firstLine {
		t.Fatalf("Vim did not load and render the expected document: %q", lines)
	}
}

// Explicit opt-in because this test invokes macOS Trash. Use only a random
// test-owned file; never enumerate the Trash or act on another file's name.
func TestEditorNativeSessionTrash(t *testing.T) {
	if os.Getenv("WORK_AUDIT_TRASH") != "1" {
		t.Skip("set WORK_AUDIT_TRASH=1 for a temporary session in the system Trash")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		t.Fatal(err)
	}
	name := "work-audit-" + rand.Text() + ".jsonl"
	trashed := filepath.Join(home, ".Trash", name)
	if _, err := os.Lstat(trashed); !errors.Is(err, os.ErrNotExist) {
		t.Skip("cannot safely check the exact destination for cleanup", err)
	}
	if err := sqlite.Load(); err != nil {
		t.Fatal(err)
	}
	_, logs, _ := sessionIndexFixture(t, 1)
	selected := filepath.Join(logs, name)
	const content = `{"type":"session","id":"audit-trash"}
{"type":"message","message":{"role":"user","content":"temporary session"}}
`
	if err := os.WriteFile(selected, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	original, err := os.Lstat(selected)
	if err != nil {
		t.Fatal(err)
	}
	parent, err := os.Open(logs)
	if err != nil {
		t.Fatal(err)
	}
	defer parent.Close()
	// Recover the inode to the private fixture for ordinary test cleanup even
	// if a native assertion after Trash fails. Never overwrite another file.
	defer func() {
		if _, err := os.Lstat(selected); !errors.Is(err, os.ErrNotExist) {
			return
		}
		moved, err := os.Lstat(trashed)
		if err != nil || !os.SameFile(original, moved) {
			t.Error("did not find the original temporary file in Trash", err)
			return
		}
		if err = restoreTrashedItem(trashed, parent, name); err != nil {
			t.Error("restore test session", err)
			return
		}
		if data, err := os.ReadFile(selected); err != nil || string(data) != content {
			t.Error("unexpected restored contents", err)
		}
		if _, err := os.Lstat(trashed); !errors.Is(err, os.ErrNotExist) {
			t.Error("temporary file still in Trash", err)
		}
	}()
	eval := roadmapWebView(t)
	if got := eval(fmt.Sprintf(`const list=()=>call('AppService.SessionHistory');
 const rows=await list(), target=rows.find(x=>x.filePath===%q);
 if(rows.length!==2||target?.id!=='pi:audit-trash')return 'missing session';
 const trash=stamp=>call('AppService.TrashSessionLog',target.agent,target.id,target.filePath,stamp);
 try {await trash(target.updatedAt-1);return 'stale timestamp accepted'}
 catch(e){if(!String(e).includes('日志已变更'))return String(e)}
 await trash(target.updatedAt);
 const remaining=await list();
 return remaining.length===1 && remaining[0].id==='pi:0000';`, selected)); got != true {
		t.Fatal(got)
	}
	if _, err := os.Lstat(selected); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("temporary session still on disk", err)
	}
}
