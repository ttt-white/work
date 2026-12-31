//go:build !darwin

package backend

import (
	"os"
	"path/filepath"
)

func restoreTrashedItem(source string, to *os.File, name string) error {
	from, err := os.Open(filepath.Dir(source))
	if err != nil {
		return err
	}
	defer from.Close()
	return moveExclusive(from, filepath.Base(source), to, name)
}
