//go:build unix

package backend

import (
	"fmt"
	"os"
	"syscall"
)

func fileIdentity(info os.FileInfo) string {
	if stat, ok := info.Sys().(*syscall.Stat_t); ok {
		return fmt.Sprintf("%x.%x", stat.Dev, stat.Ino)
	}
	return ""
}
