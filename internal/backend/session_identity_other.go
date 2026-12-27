//go:build !windows

package backend

import "os"

func sessionFileID(_ *os.File, info os.FileInfo) string { return fileIdentity(info) }
