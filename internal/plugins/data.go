package plugins

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"math"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

var color = regexp.MustCompile(`^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$`)
var token = regexp.MustCompile(`^--((worktree-)?sidebar(-((primary|accent)(-foreground)?|foreground|border|ring))?|(card|popover|primary|secondary|muted|accent|destructive)(-foreground)?|background|foreground|editor-surface|border|input|ring|chart-[1-5])$`)
var terminalToken = regexp.MustCompile(`^(background|foreground|cursor|cursorAccent|selectionBackground|selectionForeground|selectionInactiveBackground|black|red|green|yellow|blue|magenta|cyan|white|bright(Black|Red|Green|Yellow|Blue|Magenta|Cyan|White))$`)
var settingKey = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_.-]{0,63}$`)
var fontName = regexp.MustCompile(`^[a-zA-Z0-9]([a-zA-Z0-9 _.-]{0,46}[a-zA-Z0-9])?$`)
var weight = regexp.MustCompile(`^([1-9]\d{0,2}|1000)( ([1-9]\d{0,2}|1000))?$`)

type setting struct {
	Key, Title, Type string
	Default          any
	Enum             []any
	Minimum, Maximum *float64
	MaxLength        int
}

func validateSetting(raw []byte) error {
	var s setting
	if json.Unmarshal(raw, &s) != nil || !settingKey.MatchString(s.Key) || !validTitle(s.Title) || !slices.Contains([]string{"string", "boolean", "integer", "number"}, s.Type) || s.MaxLength < 0 || s.MaxLength > 10000 || len(s.Enum) > 64 {
		return errors.New("设置项格式无效")
	}
	if s.Default != nil && !s.accepts(s.Default) {
		return errors.New("设置项默认值无效")
	}
	for _, value := range s.Enum {
		if !s.accepts(value) {
			return errors.New("设置项选项无效")
		}
	}
	return nil
}
func (s setting) accepts(value any) bool {
	valid := false
	switch x := value.(type) {
	case float64:
		valid = (s.Type == "number" || s.Type == "integer" && x == math.Trunc(x)) && (s.Minimum == nil || x >= *s.Minimum) && (s.Maximum == nil || x <= *s.Maximum)
	case string:
		valid = s.Type == "string" && len(x) <= 40000 && (s.MaxLength == 0 || utf8.RuneCountInString(x) <= s.MaxLength)
	case bool:
		valid = s.Type == "boolean"
	}
	if !valid {
		return false
	}
	if len(s.Enum) == 0 {
		return true
	}
	for _, v := range s.Enum {
		if v == value {
			return true
		}
	}
	return false
}
func (m Manifest) Setting(key, raw string) (string, error) {
	for _, c := range m.Items {
		if c.Kind == "settings" && c.Key == key {
			var s setting
			_ = json.Unmarshal([]byte(c.Setting), &s)
			var v any
			if raw == "" {
				b, _ := json.Marshal(s.Default)
				return string(b), nil
			}
			if json.Unmarshal([]byte(raw), &v) != nil || !s.accepts(v) {
				return "", errors.New("设置值不符合声明")
			}
			return raw, nil
		}
	}
	return "", errors.New("设置不存在")
}
func validateFont(t *Tree, c Contribution) error {
	if !fontName.MatchString(c.Family) || len(c.Faces) == 0 || len(c.Faces) > 8 {
		return errors.New("字体声明无效")
	}
	for _, f := range c.Faces {
		b := t.Files[f.Path]
		ext := strings.ToLower(path.Ext(f.Path))
		if len(b) < 8 || len(b) > 2<<20 || !(ext == ".woff" && string(b[:4]) == "wOFF" || ext == ".woff2" && string(b[:4]) == "wOF2") || !slices.Contains([]string{"\x00\x01\x00\x00", "OTTO", "true"}, string(b[4:8])) || f.Style != "" && f.Style != "normal" && f.Style != "italic" || f.Weight != "" && !weight.MatchString(f.Weight) {
			return errors.New("仅支持经过校验、不超过 2 MiB 的 WOFF 或 WOFF2 字体")
		}
	}
	return nil
}

type iconData struct {
	SchemaVersion       int               `json:"schemaVersion"`
	Icons               map[string]string `json:"icons"`
	FileNames           map[string]string `json:"fileNames"`
	FileExtensions      map[string]string `json:"fileExtensions"`
	FolderNames         map[string]string `json:"folderNames"`
	FolderNamesExpanded map[string]string `json:"folderNamesExpanded"`
	Files               map[string]string `json:"files"`
}

func iconTheme(t *Tree, c Contribution) (iconData, error) {
	var d iconData
	if json.Unmarshal(t.Files[c.Path], &d) != nil || d.SchemaVersion != 1 || d.Icons == nil {
		return d, errors.New("图标主题无效")
	}
	d.Files = map[string]string{}
	total := 0
	for _, entries := range []map[string]string{d.Icons, d.FileNames, d.FileExtensions, d.FolderNames, d.FolderNamesExpanded} {
		for _, p := range entries {
			if _, ok := d.Files[p]; ok {
				continue
			}
			b := t.Files[p]
			total += len(b)
			if !safePath(p) || len(b) == 0 || len(b) > 256<<10 || total > 8<<20 {
				return d, fmt.Errorf("图标丢失或超出大小限制 %s", p)
			}
			// SVGs are only used as images or masks, never inserted into the DOM.
			url, err := imageURL(p, b, true)
			if err != nil {
				return d, err
			}
			d.Files[p] = url
		}
	}
	return d, nil
}

// A panel can opt into one package-local PNG. Never interpret an arbitrary
// icon name as a path or a URL, including in the trusted workbench.
const panelIconFile = "icon.png"

func (t *Tree) validatePanelIcon() error {
	b := t.Files[panelIconFile]
	if len(b) > 128<<10 {
		return errors.New("插件图标 icon.png 超过 128 KiB")
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(b))
	if err != nil || cfg.Width != cfg.Height || cfg.Width > 512 || cfg.Width < 16 {
		return errors.New("插件图标 icon.png 须为 16 至 512 像素的正方形 PNG")
	}
	return nil
}

func (t *Tree) PanelIcon(m Manifest, id string) (string, error) {
	c, err := m.Find("panels", id)
	if err != nil || c.Icon != panelIconFile {
		return "", errors.New("未声明插件图标")
	}
	if err := t.validatePanelIcon(); err != nil {
		return "", err
	}
	b := t.Files[panelIconFile]
	if _, err := png.Decode(bytes.NewReader(b)); err != nil {
		return "", errors.New("插件图标已损坏")
	}
	return imageURL(panelIconFile, b, false)
}

func imageURL(name string, b []byte, svg bool) (string, error) {
	mime := ""
	switch {
	case bytes.HasPrefix(b, []byte("\x89PNG\r\n\x1a\n")):
		mime = "png"
	case bytes.HasPrefix(b, []byte("\xff\xd8\xff")):
		mime = "jpeg"
	case len(b) > 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP":
		mime = "webp"
	case svg && strings.HasSuffix(strings.ToLower(name), ".svg") && utf8.Valid(b) && bytes.Contains(b, []byte("<svg")):
		mime = "svg+xml"
	default:
		return "", fmt.Errorf("不支持的图片 %s", name)
	}
	return "data:image/" + mime + ";base64," + base64.StdEncoding.EncodeToString(b), nil
}
func validateData(t *Tree, c *Contribution) error {
	if c.Kind == "languagePacks" || c.Kind == "vmRecipes" {
		_, err := t.desktopResource(*c)
		return err
	}
	s, err := t.text(c.Path, 4<<20)
	if err != nil {
		return err
	}
	switch c.Kind {
	case "syntaxes":
		var d struct {
			ScopeName string
			Patterns  []json.RawMessage
		}
		if json.Unmarshal([]byte(s), &d) != nil || c.ScopeName == "" || d.ScopeName != c.ScopeName {
			return errors.New("TextMate 语法无效")
		}
	case "iconThemes":
		_, err = iconTheme(t, *c)
		return err
	case "themes", "terminalThemes":
		var d struct {
			SchemaVersion    *int
			Base, Mode       string
			Tokens, Terminal map[string]string
			TokenColors      []struct {
				Scope    any
				Settings map[string]string
			}
		}
		if json.Unmarshal([]byte(s), &d) != nil || d.SchemaVersion != nil && *d.SchemaVersion != 1 {
			return errors.New("主题数据无效")
		}
		mode, tokens, valid := d.Base, d.Tokens, token
		if c.Kind == "terminalThemes" {
			mode, tokens, valid = d.Mode, d.Terminal, terminalToken
		}
		if mode != "dark" && mode != "light" || len(tokens) == 0 {
			return errors.New("主题缺少明暗模式或配色")
		}
		c.ThemeMode = mode
		for k, v := range tokens {
			if !valid.MatchString(k) || !color.MatchString(v) {
				return fmt.Errorf("无效的颜色 %s %s", k, v)
			}
		}
	default:
		return errors.New("未知数据类型")
	}
	return nil
}
func (m Manifest) Find(kind, id string) (Contribution, error) {
	for _, c := range m.Items {
		if c.Kind == kind && c.ID == id {
			return c, nil
		}
	}
	return Contribution{}, errors.New("插件扩展不存在")
}

// FindAsset takes a surface and a contribution ID, never a path from the
// renderer. Resolve both page and panel in the same verified manifest.
func (m Manifest) FindAsset(kind, id string) (Contribution, error) {
	if kind != "leftSidebar" {
		return m.Find(kind, id)
	}
	panel, err := m.Find("panels", id)
	if err != nil || panel.LeftSidebarTitle == "" {
		return Contribution{}, errors.New("此面板未声明左侧菜单")
	}
	if panel.LeftSidebarEntry != "" {
		panel.Entry = panel.LeftSidebarEntry
	}
	if panel.LeftSidebarFrame != "" {
		panel.Frame = panel.LeftSidebarFrame
	}
	return panel, nil
}

func (t *Tree) Asset(c Contribution) (string, error) {
	switch c.Kind {
	case "languagePacks", "vmRecipes":
		return t.desktopResource(c)
	case "themes", "terminalThemes":
		return t.text(c.Path, 4<<20)
	case "syntaxes":
		// One bounded payload supplies the grammar and optional data-only
		// configuration. The renderer never evaluates plugin regexps itself.
		config := json.RawMessage("{}")
		if c.Configuration != "" {
			raw, err := t.text(c.Configuration, 256<<10)
			if err != nil || !json.Valid([]byte(raw)) {
				return "", errors.New("语法配置无效")
			}
			config = json.RawMessage(raw)
		}
		b, err := json.Marshal(map[string]json.RawMessage{"grammar": t.Files[c.Path], "configuration": config})
		return string(b), err
	case "iconThemes":
		d, err := iconTheme(t, c)
		if err != nil {
			return "", err
		}
		b, err := json.Marshal(d)
		return string(b), err
	case "previewProviders":
		if c.Frame == "iframe" {
			return t.panelHTML(c.Entry)
		}
	case "panels":
		if c.Frame == "declarative" {
			return t.declarativeJSON(c.Entry)
		}
		// Host React code has a separate, explicitly trusted loading path.
		if c.Frame == "" || c.Frame == "iframe" {
			return t.panelHTML(c.Entry)
		}
	case "customEditors":
		if c.Frame != "isolated" {
			return t.text(c.Entry, 16<<20)
		}
	case "fonts":
		encoded := []string{}
		for _, f := range c.Faces {
			encoded = append(encoded, base64.StdEncoding.EncodeToString(t.Files[f.Path]))
		}
		b, err := json.Marshal(encoded)
		return string(b), err
	}
	return "", errors.New("该资源不允许在工作台加载")
}
func (t *Tree) Image(i Image) (string, error) {
	b := t.Files[i.Path]
	if len(b) > 5<<20 {
		return "", errors.New("截图超过 5 MiB")
	}
	return imageURL(i.Path, b, false)
}

var variables = regexp.MustCompile(`\{\{(input|workspace|branch|setting\.[A-Za-z0-9_.-]+)\}\}`)

// Substitutions are single pass. Neither user text nor a setting becomes a template.
func (m Manifest) Draft(command, input, workspace, branch string, settings map[string]string) (string, error) {
	if len(input) > 256<<10 {
		return "", errors.New("所选文字过长")
	}
	for _, task := range m.Tasks {
		if task.ID == command {
			var out strings.Builder
			start := 0
			for _, r := range variables.FindAllStringSubmatchIndex(task.Template, -1) {
				key := task.Template[r[2]:r[3]]
				v := ""
				switch key {
				case "input":
					v = input
				case "workspace":
					v = workspace
				case "branch":
					v = branch
				default:
					name := strings.TrimPrefix(key, "setting.")
					raw, err := m.Setting(name, settings[name])
					if err != nil {
						return "", err
					}
					if raw != "null" && json.Unmarshal([]byte(raw), &v) != nil {
						v = raw
					}
				}
				if out.Len()+len(v)+r[0]-start > 256<<10 {
					return "", errors.New("任务草稿超过 256 KiB")
				}
				out.WriteString(task.Template[start:r[0]])
				out.WriteString(v)
				start = r[1]
			}
			out.WriteString(task.Template[start:])
			if out.Len() > 256<<10 {
				return "", errors.New("任务草稿超过 256 KiB")
			}
			return strings.TrimSpace(out.String()), nil
		}
	}
	return "", errors.New("插件任务命令不存在")
}
