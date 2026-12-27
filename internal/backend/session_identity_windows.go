//go:build windows

package backend

import (
	"fmt"
	"golang.org/x/sys/windows"
	"os"
)

func sessionFileID(file *os.File, _ os.FileInfo) string {
	var meta windows.ByHandleFileInformation
	if windows.GetFileInformationByHandle(windows.Handle(file.Fd()), &meta) != nil {
		return ""
	}
	return fmt.Sprintf("%x.%x.%x", meta.VolumeSerialNumber, meta.FileIndexHigh, meta.FileIndexLow)
}
