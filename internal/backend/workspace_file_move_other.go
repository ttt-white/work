//go:build !darwin && !linux && !windows

package backend

import "os"

func moveExclusive(from *os.File, source string, to *os.File, name string) error {
	return os.ErrInvalid
}
