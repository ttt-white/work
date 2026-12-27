package frontend

import (
	"archive/zip"
	"compress/flate"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
)

// NSIS compresses the entire distribution with one dictionary. Feeding it
// separately deflated files defeats most of that compression. Ship a stored
// ZIP in the installer, then reproduce the normal ZIP during installation.
// Both digests are compiled into the application, and both formats work even
// if the install directory is read-only or installation was interrupted.
func NewWriter(dst io.Writer) *zip.Writer {
	z := zip.NewWriter(dst)
	z.RegisterCompressor(zip.Deflate, func(w io.Writer) (io.WriteCloser, error) { return flate.NewWriter(w, flate.BestCompression) })
	return z
}

func transfer(out io.Writer, src *zip.Reader, store bool) error {
	dst := NewWriter(out)
	for _, file := range src.File {
		header := &zip.FileHeader{Name: file.Name, Method: zip.Store}
		if store && file.Method == zip.Deflate {
			header.Comment = "D"
		}
		if !store && file.Comment == "D" {
			header.Method = zip.Deflate
		}
		body, err := dst.CreateHeader(header)
		if err != nil {
			return err
		}
		r, err := file.Open()
		if err != nil {
			return err
		}
		_, err = io.Copy(body, r)
		r.Close()
		if err != nil {
			return err
		}
	}
	return dst.Close()
}

func WriteTransport(out io.Writer, src *zip.Reader) error { return transfer(out, src, true) }

// Prepare never takes a destination from a command-line argument. The fixed
// sibling file is replaced only when both the input AND output match this build.
func Prepare(dir, transportDigest, packedDigest string) error {
	path := filepath.Join(dir, "frontend.zip")
	if transportDigest == "" || packedDigest == "" {
		return errors.New("missing resource digests")
	}
	src, err := Open(path, transportDigest, packedDigest)
	if err != nil {
		return err
	}
	if src.digest == packedDigest {
		return src.Close()
	}
	out, err := os.CreateTemp(dir, ".frontend-*")
	if err != nil {
		src.Close()
		return err
	}
	defer os.Remove(out.Name())
	hash := sha256.New()
	err = transfer(io.MultiWriter(out, hash), src.reader, false)
	original, statErr := src.file.Stat()
	src.Close()
	closeErr := out.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if statErr != nil {
		return statErr
	}
	if hex.EncodeToString(hash.Sum(nil)) != packedDigest {
		return errors.New("resource reconstruction failed")
	}
	current, err := os.Lstat(path)
	if err != nil || !current.Mode().IsRegular() || !os.SameFile(original, current) {
		return errors.New("resource archive changed during installation")
	}
	return os.Rename(out.Name(), path)
}
