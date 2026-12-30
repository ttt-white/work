//go:build !windows

package backend

func remoteVolumeRoots() []string { return []string{"/"} }
