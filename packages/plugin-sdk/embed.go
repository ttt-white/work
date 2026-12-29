// Package pluginsdk contains the public, offline Work plugin development kit.
package pluginsdk

import (
	"encoding/json"
	"errors"
	"io/fs"
	"sync"
)

func Development() fs.FS { return development() }

func Source() (fs.FS, error) {
	return fs.Sub(Development(), "src")
}

var metadata = sync.OnceValue(func() (pkg struct{ Name, Version string }) {
	data, _ := fs.ReadFile(Development(), "package.json")
	if json.Unmarshal(data, &pkg) != nil {
		return struct{ Name, Version string }{}
	}
	return pkg
})

func Filename() string {
	pkg := metadata()
	if pkg.Name == "" || pkg.Version == "" {
		return ""
	}
	return pkg.Name + "-" + pkg.Version + ".zip"
}

// Archive is shared by the native save dialog and the release command.
func Archive() (string, []byte, error) {
	name := Filename()
	if name == "" {
		return "", nil, errors.New("插件公共包版本信息无效")
	}
	data, err := archive()
	return name, data, err
}
