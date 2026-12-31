package plugins

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

const previewSandboxRequired = "文件预览仅支持 sandboxed-ui 的 iframe 入口"

// Preview frames get a dedicated, read-only channel. Do not accept editor,
// command or Worker fields that imply additional host access.
func (m *Manifest) previewProvider(t *Tree, raw json.RawMessage) (Contribution, error) {
	var d struct {
		ID, Title, Entry, Frame string
		Extensions              []string
		DefaultEnabled          featureDefault
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&d); err != nil {
		return Contribution{}, err
	}
	if m.Execution != "sandboxed-ui" || d.Frame != "" && d.Frame != "iframe" {
		return Contribution{}, errors.New(previewSandboxRequired)
	}
	if d.Title == "" {
		d.Title = d.ID
	}
	if !validID(d.ID) || !validTitle(d.Title) || len(d.Extensions) == 0 || len(d.Extensions) > 256 {
		return Contribution{}, errors.New("文件预览标识、名称或扩展名列表无效")
	}
	seen := make(map[string]bool, len(d.Extensions))
	for i, ext := range d.Extensions {
		ext = strings.ToLower(ext)
		if len(ext) > 64 || !extensionPattern.MatchString(ext) || strings.HasSuffix(ext, ".") || strings.Contains(ext, "..") || seen[ext] {
			return Contribution{}, fmt.Errorf("文件预览扩展名无效或重复 %q", ext)
		}
		seen[ext] = true
		d.Extensions[i] = ext
	}
	entry := normalize(d.Entry)
	if err := m.validatePanelEntry(t, entry, "iframe"); err != nil {
		return Contribution{}, err
	}
	return Contribution{
		Kind: "previewProviders", ID: d.ID, Title: d.Title, Frame: "iframe", Entry: entry,
		Extensions: d.Extensions, DefaultEnabled: d.DefaultEnabled.value, Filenames: []string{}, Faces: []FontFace{},
	}, nil
}
