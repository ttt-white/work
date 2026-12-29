//go:build work_sdk_archive && !work_sdk_source

package pluginsdk_test

import (
	"bytes"
	"io/fs"
	"os"
	"testing"

	pluginsdk "ttjl/work/packages/plugin-sdk"
)

func TestArchivedSDKMatchesEditableSources(t *testing.T) {
	files := pluginsdk.Development()
	err := fs.WalkDir(files, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		got, err := fs.ReadFile(files, name)
		if err != nil {
			return err
		}
		want, err := os.ReadFile(name)
		if err != nil {
			return err
		}
		if !bytes.Equal(got, want) {
			t.Errorf("stale SDK source %s", name)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	_, data, err := pluginsdk.Archive()
	if err != nil {
		t.Fatal(err)
	}
	data[0] ^= 0xff
	_, again, err := pluginsdk.Archive()
	if err != nil || bytes.Equal(data, again) {
		t.Fatal("caller modified embedded archive", err)
	}
}
