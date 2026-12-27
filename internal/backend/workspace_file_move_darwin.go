package backend

import (
	"golang.org/x/sys/unix"
	"os"
)

func moveExclusive(from *os.File, source string, to *os.File, name string) error {
	return unix.RenameatxNp(int(from.Fd()), source, int(to.Fd()), name, unix.RENAME_EXCL)
}

// macOS grants access to the exact URL returned by NSFileManager without
// granting permission to enumerate the user's entire Trash directory.
func restoreTrashedItem(source string, to *os.File, name string) error {
	return unix.RenameatxNp(unix.AT_FDCWD, source, int(to.Fd()), name, unix.RENAME_EXCL)
}
