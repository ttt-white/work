package plugins

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"golang.org/x/mod/semver"
)

// Declarative entries describe host-owned controls. Discard the original bytes
// after validation so the renderer receives only these known, bounded values.
type declarativeView struct {
	View        string `json:"view"`
	Title       string `json:"title"`
	Field       string `json:"field,omitempty"`
	Extends     string `json:"extends,omitempty"`
	Provider    string `json:"provider,omitempty"`
	Tools       string `json:"tools,omitempty"`
	Placeholder string `json:"placeholder,omitempty"`
	Fields      []struct {
		ID    string `json:"id"`
		Label string `json:"label"`
		Type  string `json:"type,omitempty"`
	} `json:"fields,omitempty"`
}

type viewStorage struct {
	field    string
	writable bool
	provider string
	tools    string
}

// DeclarativeStorage is derived during Parse for each verified installation.
// The client cannot choose a new key or make a dashboard writable.
func (m Manifest) DeclarativeStorage(path string) (field string, writable bool) {
	access := m.declarative[path]
	return access.field, access.writable
}

func (m Manifest) DeclarativeChat(path string) string { return m.declarative[path].provider }

func (m *Manifest) validateDeclarative(t *Tree, path string) error {
	if semver.Compare("v"+strings.TrimPrefix(m.Engine, ">="), "v1.7.0") < 0 {
		return errors.New("声明式界面需要 Work 插件接口 >=1.7.0")
	}
	if !slices.Contains(m.Capabilities, "storage:own") || slices.Contains(m.Capabilities, "worklog:manage") {
		return errors.New("声明式界面需声明 storage:own，且不能用于工作日志")
	}
	if m.declarative == nil {
		m.declarative = make(map[string]viewStorage)
	}
	if _, ok := m.declarative[path]; ok {
		return nil
	}
	view, err := t.readDeclarative(path)
	if err != nil {
		return err
	}
	if view.View == "chat" {
		if semver.Compare("v"+strings.TrimPrefix(m.Engine, ">="), "v1.10.0") < 0 || m.Execution != "trusted-worker" || m.Main == "" || !slices.Contains(m.Capabilities, "agent:launch") {
			return errors.New("声明式聊天需要插件接口 >=1.10.0、trusted-worker、main 和 agent:launch")
		}
		m.declarative[path] = viewStorage{provider: view.Provider, tools: view.Tools}
	} else {
		m.declarative[path] = viewStorage{field: view.Field, writable: view.View != "dashboard"}
	}
	return nil
}

func (t *Tree) declarativeJSON(path string) (string, error) {
	view, err := t.readDeclarative(path)
	if err != nil {
		return "", err
	}
	raw, err := json.Marshal(view)
	return string(raw), err
}

func (t *Tree) readDeclarative(path string) (*declarativeView, error) {
	if !strings.HasSuffix(path, ".json") || !safePath(path) {
		return nil, errors.New("声明式界面入口必须是包内的 JSON 文件")
	}
	data, err := t.text(path, 32<<10)
	if err != nil {
		return nil, err
	}
	var view declarativeView
	decoder := json.NewDecoder(strings.NewReader(data))
	decoder.DisallowUnknownFields()
	if !json.Valid([]byte(data)) || decoder.Decode(&view) != nil || !validTitle(view.Title) {
		return nil, errors.New("声明式界面配置无效，请检查标题、存储键和字段")
	}
	if view.View == "chat" {
		if view.Extends != "work.workspace.chat@1" || !validID(view.Provider) || view.Field != "" || view.Fields != nil || view.Placeholder != "" || view.Tools != "" && !validID(view.Tools) {
			return nil, errors.New("声明式聊天必须 extends work.workspace.chat@1 并绑定有效 provider")
		}
		return &view, nil
	}
	if !validID(view.Field) || view.Extends != "" || view.Provider != "" || view.Tools != "" {
		return nil, errors.New("声明式数据界面仅可访问声明的存储键")
	}
	switch view.View {
	case "note", "list":
		if view.Fields != nil || view.Placeholder != "" && !validTitle(view.Placeholder) {
			return nil, errors.New("笔记或清单只支持 placeholder 提示语")
		}
	case "form", "dashboard":
		if view.Placeholder != "" || len(view.Fields) == 0 || len(view.Fields) > 32 {
			return nil, errors.New("表单或仪表盘须指定 1 到 32 个字段")
		}
		seen := map[string]bool{}
		for _, field := range view.Fields {
			if !validID(field.ID) || seen[field.ID] || !validTitle(field.Label) {
				return nil, errors.New("声明式字段的标识重复、无效或缺少标签")
			}
			seen[field.ID] = true
			if view.View == "dashboard" && field.Type != "" || view.View == "form" && field.Type != "text" && field.Type != "textarea" && field.Type != "switch" {
				return nil, errors.New("声明式界面不支持此字段类型")
			}
		}
	default:
		return nil, errors.New("声明式界面仅支持 note、list、form 和 dashboard")
	}
	return &view, nil
}
