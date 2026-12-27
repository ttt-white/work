package plugins

import (
	"encoding/json"
	"errors"
	"strings"

	"ttjl/work/packages/plugin-sdk"
)

// StarterFiles returns editable sources, never an installed or trusted plugin.
func StarterFiles(id, name string) (map[string][]byte, error) {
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
	replace := strings.NewReplacer(`"quick-note"`, `"`+id+`"`, `"随手记"`, string(encoded))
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
	if m.Key != "local."+id || m.Name != name || len(m.Problems) != 0 {
		return nil, errors.New("插件公共包清单与模板不符")
	}
	return kit.Files, nil
}
