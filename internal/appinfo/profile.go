// Package appinfo keeps desktop and command-line clients on the same profile.
package appinfo

import (
	"errors"
	"os"
	"path/filepath"
)

const (
	Name             = "Work"
	Slug             = "work"
	Identifier       = "com.ttjl.work"
	LegacyIdentifier = "com.ttjl.chat"
)

// BuildVersion is set by the standalone host build; desktop metadata is owned by MyGo.
var BuildVersion string

// ConfigDir keeps existing profiles in place. Moving or merging them could
// break absolute paths and split ownership of running jobs between versions.
func ConfigDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	current := filepath.Join(base, Identifier)
	if _, err := os.Lstat(current); errors.Is(err, os.ErrNotExist) {
		legacy := filepath.Join(base, LegacyIdentifier)
		if info, err := os.Lstat(legacy); err == nil && info.IsDir() {
			return legacy, nil
		}
	}
	return current, nil
}
