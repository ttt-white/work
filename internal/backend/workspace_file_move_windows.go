package backend

import (
	"os"
	"path/filepath"

	"golang.org/x/sys/windows"
)

func moveExclusive(from *os.File, source string, to *os.File, name string) error {
	src, err := windowsFileName(filepath.Join(from.Name(), source))
	if err != nil {
		return err
	}
	dst, err := windowsFileName(filepath.Join(to.Name(), name))
	if err != nil {
		return err
	}
	return windows.MoveFile(src, dst)
}
