package backend

import (
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

func windowsFileName(path string) (*uint16, error) {
	// Use extended-length names also for shares. The caller has already
	// validated the relative components against the workspace root.
	path = filepath.Clean(path)
	if filepath.IsAbs(path) && !strings.HasPrefix(path, `\\?\`) && !strings.HasPrefix(path, `\\.\`) {
		if strings.HasPrefix(path, `\\`) {
			path = `\\?\UNC\` + path[2:]
		} else {
			path = `\\?\` + path
		}
	}
	return windows.UTF16PtrFromString(path)
}

// FileInfo.Sys on Windows omits the volume and file index. Obtain them
// from a metadata-only handle to the entry itself, never a symlink target.
func pathFileID(info os.FileInfo, dir, name string) string {
	full := filepath.Join(dir, name)
	path, err := windowsFileName(full)
	if err != nil {
		return ""
	}
	h, err := windows.CreateFile(path, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil,
		windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return ""
	}
	f := os.NewFile(uintptr(h), full)
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(info, actual) {
		return ""
	}
	return sessionFileID(f, actual)
}
