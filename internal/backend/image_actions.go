package backend

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"image"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/egoist/mygo"
)

func ImageActionBytes(dataURL string) ([]byte, string, error) {
	bad := errors.New("图片格式不受支持或文件过大")
	const limit = 16 << 20
	if len(dataURL) > base64.StdEncoding.EncodedLen(limit)+48 {
		return nil, "", bad
	}
	header, text, ok := strings.Cut(dataURL, ",")
	mime, okMime := strings.CutPrefix(header, "data:")
	mime, isBase64 := strings.CutSuffix(mime, ";base64")
	if !ok || !okMime || !isBase64 || !isTranscriptRasterMIME(mime) {
		return nil, "", bad
	}
	data, err := base64.StdEncoding.DecodeString(text)
	if err != nil || len(data) > limit || !validTranscriptImage(data, mime) {
		return nil, "", bad
	}
	// Decode once after bounding dimensions so a truncated header cannot be copied or saved.
	if _, _, err := image.Decode(bytes.NewReader(data)); err != nil {
		return nil, "", bad
	}
	return data, mime, nil
}

func (s *AppService) CopyPreviewImage(dataURL string) error {
	data, mime, err := ImageActionBytes(dataURL)
	if err != nil {
		return err
	}
	if mime != "image/png" {
		return errors.New("剪贴板需要 PNG 格式")
	}
	return mygo.Clipboard.WriteImage(data)
}

// SavePreviewImage writes the rendered bytes only to a path chosen in the native dialog.
func (s *AppService) SavePreviewImage(ctx context.Context, dataURL, displayName string) (bool, error) {
	data, mime, err := ImageActionBytes(dataURL)
	if err != nil {
		return false, err
	}
	ext := map[string]string{"image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/gif": ".gif"}[mime]
	name := filepath.Base(strings.ReplaceAll(displayName, "\\", "/"))
	name = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '-'
		}
		return r
	}, name)
	switch current := filepath.Ext(name); strings.ToLower(current) {
	case ".png", ".jpg", ".jpeg", ".gif", ".webp":
		name = strings.TrimSuffix(name, current)
	}
	name = strings.Trim(name, ". ")
	if name == "" {
		name = "图片"
	}
	if runes := []rune(name); len(runes) > 96 {
		name = string(runes[:96])
	}
	path, err := mygo.Dialog.Save(mygo.SaveDialogOptions{
		Parent: mygo.CallerWindow(ctx), Title: "保存图片", DefaultPath: name + ext, CreateDirectories: true,
		Filters: []mygo.FileFilter{{Name: "图片", Extensions: []string{ext[1:]}}},
	})
	if err != nil || path == "" {
		return false, err
	}
	if err := ctx.Err(); err != nil {
		return false, err
	}
	if err := WritePreviewImage(path, data); err != nil {
		return false, err
	}
	return true, nil
}

func WritePreviewImage(path string, data []byte) error {
	// Write atomically beside the chosen destination; never follow a final symlink.
	temp, err := os.CreateTemp(filepath.Dir(path), ".work-image-*")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	_, writeErr := temp.Write(data)
	closeErr := temp.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(temp.Name(), path)
}
