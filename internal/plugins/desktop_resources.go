package plugins

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/language"
)

// Only passive navigation labels may be translated. Security prompts and
// commands always retain the host's own wording.
type languagePack struct {
	SchemaVersion int               `json:"schemaVersion"`
	Locale        string            `json:"locale"`
	Messages      map[string]string `json:"messages"`
}

// VMRecipe never accepts a command, arbitrary image URL, host path or mount.
type VMRecipe struct {
	SchemaVersion int    `json:"schemaVersion"`
	Provider      string `json:"provider"`
	Image         string `json:"image"`
	CPUs          int    `json:"cpus"`
	MemoryGiB     int    `json:"memoryGiB"`
	DiskGiB       int    `json:"diskGiB"`
}

func (t *Tree) desktopResource(c Contribution) (string, error) {
	raw, err := t.text(c.Path, 16<<10)
	if err != nil {
		return "", err
	}
	decode := func(v any) bool {
		d := json.NewDecoder(strings.NewReader(raw))
		d.DisallowUnknownFields()
		return json.Valid([]byte(raw)) && d.Decode(v) == nil
	}
	// Return canonical JSON, not the source bytes: the host and renderer must
	// see the same keys, capitalization and values.
	var out any
	switch c.Kind {
	case "languagePacks":
		var pack languagePack
		if !decode(&pack) || pack.SchemaVersion != 1 || len(pack.Messages) == 0 || len(pack.Locale) > 35 {
			return "", errors.New("语言包需要版本 1、语言标识和界面词条")
		}
		tag, err := language.Parse(pack.Locale)
		if err != nil || tag == language.Und {
			return "", errors.New("语言包的语言标识无效")
		}
		pack.Locale = tag.String()
		for id, message := range pack.Messages {
			switch id {
			case "workspaces", "activity", "files", "recent", "workspaceSearch", "history", "changes", "search", "pluginFeatures":
			default:
				return "", errors.New("语言包包含不支持的界面词条")
			}
			if !validTitle(message) || utf8.RuneCountInString(message) > 64 {
				return "", errors.New("界面词条必须为不超过 64 个字符的可见文字")
			}
		}
		out = pack
	case "vmRecipes":
		var spec VMRecipe
		if !decode(&spec) || spec.SchemaVersion != 1 || spec.Provider != "multipass" || !slices.Contains([]string{"22.04", "24.04"}, spec.Image) {
			return "", errors.New("虚拟机配方仅支持版本 1 的 Multipass 和 Ubuntu 22.04、24.04 镜像")
		}
		if spec.CPUs < 1 || spec.CPUs > 8 || spec.MemoryGiB < 1 || spec.MemoryGiB > 16 || spec.DiskGiB < 5 || spec.DiskGiB > 64 {
			return "", errors.New("虚拟机配方需要 1–8 核、1–16 GiB 内存和 5–64 GiB 磁盘")
		}
		out = spec
	default:
		return "", errors.New("不支持的桌面资源")
	}
	data, err := json.Marshal(out)
	return string(data), err
}
