package backend

import "golang.org/x/sys/windows"

func remoteVolumeRoots() []string {
	drives, err := windows.GetLogicalDrives()
	if err != nil {
		return []string{}
	}
	roots := []string{}
	for i := uint32(0); i < 26; i++ {
		if drives&(1<<i) != 0 {
			roots = append(roots, string(rune('A'+i))+`:\`)
		}
	}
	return roots
}
