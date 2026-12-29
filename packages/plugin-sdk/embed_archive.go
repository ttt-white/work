//go:build work_sdk_archive && !work_sdk_source

package pluginsdk

import (
	"archive/zip"
	"bytes"
	_ "embed"
	"io/fs"
	"strings"
	"sync"
)

// Generated before desktop builds; source builds never require this file.
//
//go:embed sdk_gen.zip
var packed []byte

var openArchive = sync.OnceValues(func() (fs.FS, error) {
	z, err := zip.NewReader(bytes.NewReader(packed), int64(len(packed)))
	if err != nil {
		return nil, err
	}
	if len(z.File) == 0 {
		return nil, zip.ErrFormat
	}
	prefix, _, ok := strings.Cut(z.File[0].Name, "/")
	if !ok || !fs.ValidPath(prefix) {
		return nil, zip.ErrFormat
	}
	return fs.Sub(z, prefix)
})

type archiveFS struct{}

func (archiveFS) Open(name string) (fs.File, error) {
	files, err := openArchive()
	if err != nil {
		return nil, err
	}
	return files.Open(name)
}

func development() fs.FS       { return archiveFS{} }
func archive() ([]byte, error) { return bytes.Clone(packed), nil }
