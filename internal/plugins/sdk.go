package plugins

import (
	"encoding/json"
	"errors"
	"strings"

	"ttjl/work/packages/plugin-sdk"
)

// StarterFiles returns editable sources, never an installed or trusted plugin.
func StarterFiles(id, name, menuFrame string) (map[string][]byte, error) {
	if !validID(id) || !safePath(id) {
		return nil, errors.New("插件 ID 无效，请使用 1 至 64 个小写字母、数字或单连字符，并避开系统保留名")
	}
	if !validTitle(name) {
		return nil, errors.New("请输入有效的插件名称")
	}
	kit, err := readTree(pluginsdk.Development(), false)
	if err != nil {
		return nil, err
	}
	// Substitute complete JSON string values in the embedded manifest in
	// one pass. Never interpolate user input into HTML or TypeScript.
	encoded, _ := json.Marshal(name)
	fields := []string{`"quick-note"`, `"` + id + `"`, `"随手记"`, string(encoded)}
	switch menuFrame {
	case "", "iframe":
	case "declarative":
		fields = append(fields, `">=1.5.0"`, `">=1.7.0"`, `"page.html"`, `"note.json", "frame": "declarative"`)
	case "react":
		fields = append(fields, `"sandboxed-ui"`, `"trusted-ui"`, `">=1.5.0"`, `">=1.6.0"`, `"page.html"`, `"notebook.react.mjs", "frame": "react"`)
	default:
		return nil, errors.New("菜单仅支持 declarative、iframe 或 react")
	}
	replace := strings.NewReplacer(fields...)
	const path = "src/work-plugin.json"
	kit.Files[path] = []byte(replace.Replace(string(kit.Files[path])))
	runtime := &Tree{Files: make(map[string][]byte)}
	for path, data := range kit.Files {
		if name, ok := strings.CutPrefix(path, "src/"); ok {
			runtime.Files[name] = data
		}
	}
	m, err := Parse(runtime, "local")
	if err != nil {
		return nil, err
	}
	page, err := m.FindAsset("leftSidebar", "notes")
	if menuFrame == "" {
		menuFrame = "iframe"
	}
	if err != nil || page.Frame != menuFrame || m.Key != "local."+id || m.Name != name || len(m.Problems) != 0 {
		return nil, errors.New("插件公共包清单与模板不符")
	}
	return kit.Files, nil
}
