package backend

import (
	"encoding/binary"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Exercise both native table layouts on every builder, including non-Windows
// hosts. Use an asymmetric port number to catch byte-order mistakes.
func TestWindowsListenerRows(t *testing.T) {
	for _, tc := range []struct{ addr, want string }{
		{"127.0.0.1", "127.0.0.1:4660"}, {"0.0.0.0", "0.0.0.0:4660"}, {"::1", "[::1]:4660"}, {"::", "[::]:4660"},
		{"::ffff:127.0.0.1", "127.0.0.1:4660"}, {"192.0.2.1", ""}, {"2001:db8::1", ""},
	} {
		t.Run(tc.addr, func(t *testing.T) {
			addr := netip.MustParseAddr(tc.addr)
			size, ip, port, state := 24, 4, 8, 0
			if addr.Is6() {
				size, ip, port, state = 56, 0, 20, 48
			}
			buf := make([]byte, 4+size*2)
			binary.LittleEndian.PutUint32(buf, 2)
			row := buf[4+size:]
			copy(row[ip:], addr.AsSlice())
			binary.BigEndian.PutUint16(row[port:], 4660)
			binary.LittleEndian.PutUint32(row[state:], 2)
			binary.LittleEndian.PutUint32(row[size-4:], 3256)
			copy(buf[4:], row)
			binary.LittleEndian.PutUint32(buf[4+state:], 5) // ignore established sockets
			rows, err := windowsListenerRows(buf, addr.Is6())
			if err != nil || (tc.want == "" && len(rows) != 0) || (tc.want != "" && (len(rows) != 1 || rows[0].pid != 3256 || rows[0].address != tc.want)) {
				t.Fatalf("%+v %v", rows, err)
			}
			for i := 0; i < len(buf); i++ {
				if _, err = windowsListenerRows(buf[:i], addr.Is6()); err == nil {
					t.Fatalf("accepted %d-byte table", i)
				}
			}
		})
	}
	if !protectedPortProcess("Work.EXE") || !protectedPortProcess("ssh.exe") || protectedPortProcess("node.exe") {
		t.Fatal("incorrect process protection")
	}
}

func TestWindowsDirectoryReport(t *testing.T) {
	path := `D:\中文 目录\a'b`
	for _, end := range []string{"\a", "\x1b\\"} {
		report := "a\x1b[0m\x1b]9;9;\"" + path + "\"" + end + "$ "
		for i := 0; i < len(report); i++ {
			var parser directoryReport
			before := parser.read([]byte(report[:i]))
			after := parser.read([]byte(report[i:]))
			if before+after != path {
				t.Fatalf("split at %d, got %q and %q", i, before, after)
			}
		}
	}
	var r directoryReport
	if p := r.read([]byte("\x1b]9;9;bad\npath\a")); p != "" {
		t.Fatal(p)
	}
	r.read([]byte("\x1b]9;9;" + strings.Repeat("x", 150000)))
	if len(r.pending) > 0 {
		t.Fatal("unbounded directory hints")
	}
	dir := t.TempDir()
	if got := verifiedTerminalDirectory(dir, t.TempDir()); got != dir {
		t.Fatal("inherited foreign directory", got)
	}
}

func TestWorkspaceStableID(t *testing.T) {
	dir := t.TempDir()
	name := "文 件.md"
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte("old"), 0600); err != nil {
		t.Fatal(err)
	}
	original, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	id := pathFileID(original, dir, name)
	if id == "" {
		t.Fatal("no file identity")
	}
	previous := filepath.Join(dir, "previous.md")
	if err = os.Rename(path, previous); err != nil {
		t.Fatal(err)
	}
	moved, err := os.Stat(previous)
	if err != nil || pathFileID(moved, previous, "") != id {
		t.Fatal("rename lost identity", err)
	}
	if err = os.WriteFile(path, []byte("new"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.Chtimes(path, original.ModTime(), original.ModTime()); err != nil {
		t.Fatal(err)
	}
	replacement, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if next := pathFileID(replacement, dir, name); next == "" || next == id {
		t.Fatal("same-size replacement retained original identity")
	}
	if !sameRepositoryRoot(dir, filepath.ToSlash(dir)) || sameRepositoryRoot(dir, filepath.Dir(dir)) {
		t.Fatal("invalid repository path match")
	}
}

func TestWorktreeIdentityCapturedBeforeReplacement(t *testing.T) {
	root := t.TempDir()
	admin := t.TempDir()
	marker := filepath.Join(root, ".git")
	head := filepath.Join(admin, "HEAD")
	for _, path := range []string{marker, head} {
		if err := os.WriteFile(path, []byte("same"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	store := &ProjectStore{}
	tree := GitWorktree{ID: "worktree", Path: root, Branch: "main"}
	key := store.removalKey(tree, admin)
	if key == "" {
		t.Fatal("expected an initial removal key")
	}
	for _, path := range []string{marker, head} {
		old, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.Rename(path, path+".previous"); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(path, []byte("same"), 0600); err != nil {
			t.Fatal(err)
		}
		if err = os.Chtimes(path, old.ModTime(), old.ModTime()); err != nil {
			t.Fatal(err)
		}
		if next := store.removalKey(tree, admin); next == "" || next == key || next != store.removalKey(tree, admin) {
			t.Fatalf("worktree confirmation survived a replacement of %s", path)
		} else {
			key = next
		}
	}
}
