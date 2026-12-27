//go:build !darwin && !linux

package backend

import "os"

func workspaceEntryBytes(info os.FileInfo) int64 { return info.Size() }
