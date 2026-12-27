//go:build !unix && !windows

package backend

import "os"

func fileIdentity(info os.FileInfo) string { return "" }
