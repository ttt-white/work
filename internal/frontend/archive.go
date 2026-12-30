// Package frontend exposes the single packaged UI as a seekable read-only FS.
package frontend

import (
	"archive/zip"
	"bytes"
	"container/list"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"slices"
	"sync"
)

const cacheBudget = 8 << 20
const maxAsset = 64 << 20

type Archive struct {
	digest  string
	file    *os.File
	reader  *zip.Reader
	entries map[string]*zip.File
	mu      sync.Mutex
	lru     list.List
	cached  map[string]*list.Element
	used    int
}

type item struct {
	name string
	data []byte
}

func Open(path, digest string, alternatives ...string) (*Archive, error) {
	f, err := openArchive(path)
	if err != nil {
		return nil, err
	}
	a, err := openFile(f, digest, alternatives...)
	if err != nil {
		f.Close()
	}
	return a, err
}
func openFile(f *os.File, digest string, alternatives ...string) (*Archive, error) {
	hash := sha256.New()
	size, err := io.Copy(hash, f)
	if err != nil {
		return nil, err
	}
	actual := hex.EncodeToString(hash.Sum(nil))
	if actual != digest && !slices.Contains(alternatives, actual) {
		return nil, errors.New("frontend.zip does not match the application build")
	}
	z, err := zip.NewReader(f, size)
	if err != nil {
		return nil, err
	}
	a := &Archive{digest: actual, file: f, reader: z, entries: make(map[string]*zip.File, len(z.File)), cached: map[string]*list.Element{}}
	for _, e := range z.File {
		if !fs.ValidPath(e.Name) || !e.Mode().IsRegular() || e.UncompressedSize64 > maxAsset || a.entries[e.Name] != nil {
			return nil, zip.ErrFormat
		}
		a.entries[e.Name] = e
	}
	if a.entries["index.html"] == nil {
		return nil, zip.ErrFormat
	}
	return a, nil
}
func (a *Archive) Close() error { return a.file.Close() }
func (a *Archive) Stat(name string) (fs.FileInfo, error) {
	if e := a.entries[name]; e != nil {
		return e.FileInfo(), nil
	}
	return fs.Stat(a.reader, name)
}

type asset struct {
	io.ReadSeeker
	info fs.FileInfo
}

func (f *asset) Close() error               { return nil }
func (f *asset) Stat() (fs.FileInfo, error) { return f.info, nil }
func (a *Archive) Open(name string) (fs.File, error) {
	e := a.entries[name]
	if e == nil {
		return a.reader.Open(name)
	} // directories and PathError
	if e.Method == zip.Store {
		off, err := e.DataOffset()
		if err != nil {
			return nil, err
		}
		return &asset{io.NewSectionReader(a.file, off, int64(e.UncompressedSize64)), e.FileInfo()}, nil
	}
	data, err := a.inflate(e)
	if err != nil {
		return nil, err
	}
	return &asset{bytes.NewReader(data), e.FileInfo()}, nil
}

// Readers hold immutable slices independently of eviction. Serialize cache misses
// to bound simultaneous decompression and avoid duplicate worker allocations.
func (a *Archive) inflate(e *zip.File) ([]byte, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if v := a.cached[e.Name]; v != nil {
		a.lru.MoveToFront(v)
		return v.Value.(item).data, nil
	}
	r, err := e.Open()
	if err != nil {
		return nil, err
	}
	defer r.Close()
	data := make([]byte, int(e.UncompressedSize64))
	if _, err = io.ReadFull(r, data); err != nil {
		return nil, err
	}
	// ZIP checksum validation happens when the reader reaches EOF.
	var tail [1]byte
	if n, err := r.Read(tail[:]); n != 0 || err != io.EOF {
		return nil, zip.ErrChecksum
	}
	if len(data) <= cacheBudget {
		for a.used+len(data) > cacheBudget {
			oldest := a.lru.Remove(a.lru.Back()).(item)
			delete(a.cached, oldest.name)
			a.used -= len(oldest.data)
		}
		a.used += len(data)
		a.cached[e.Name] = a.lru.PushFront(item{e.Name, data})
	}
	return data, nil
}
