// Command pack-sdk-archive generates the production SDK from its source allowlist.
// Run with -tags=work_sdk_source, even when the calling build enables the archive.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"

	pluginsdk "ttjl/work/packages/plugin-sdk"
)

func write(path string, data []byte, check bool) error {
	previous, err := os.ReadFile(path)
	if err == nil && bytes.Equal(previous, data) {
		return nil
	}
	if check {
		return fmt.Errorf("stale SDK archive: regenerate %s", path)
	}
	out, err := os.CreateTemp(filepath.Dir(path), ".sdk-*")
	if err != nil {
		return err
	}
	defer os.Remove(out.Name())
	_, err = out.Write(data)
	closeErr := out.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if err := os.Chmod(out.Name(), 0644); err != nil {
		return err
	}
	return os.Rename(out.Name(), path)
}

func build(check bool) error {
	inputs := sha256.New()
	files := pluginsdk.Development()
	err := fs.WalkDir(files, ".", func(name string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		data, err := fs.ReadFile(files, name)
		if err != nil {
			return err
		}
		fmt.Fprintf(inputs, "%s %x\n", name, sha256.Sum256(data))
		return nil
	})
	if err != nil {
		return err
	}
	name, data, err := pluginsdk.Archive()
	if err != nil {
		return err
	}
	receipt, err := json.MarshalIndent(struct {
		Name, Input, Archive string
	}{name, fmt.Sprintf("%x", inputs.Sum(nil)), fmt.Sprintf("%x", sha256.Sum256(data))}, "", "  ")
	if err != nil {
		return err
	}
	const dir = "packages/plugin-sdk"
	if err := write(filepath.Join(dir, "sdk_gen.zip"), data, check); err != nil {
		return err
	}
	return write(filepath.Join(dir, "sdk_gen.json"), append(receipt, '\n'), check)
}

func main() {
	check := flag.Bool("check", false, "verify the archive and its source receipt without writing")
	flag.Parse()
	if err := build(*check); err != nil {
		log.Fatal(err)
	}
}
