//go:build !windows

package backend

import "os"

func pathFileID(info os.FileInfo, _, _ string) string { return fileIdentity(info) }
