//go:build !windows

package frontend

import "os"

func openArchive(path string) (*os.File, error) { return os.Open(path) }
