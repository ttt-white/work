package backend

import (
	"golang.org/x/sys/unix"
	"os"
)

func moveExclusive(from *os.File, source string, to *os.File, name string) error {
	return unix.Renameat2(int(from.Fd()), source, int(to.Fd()), name, unix.RENAME_NOREPLACE)
}
