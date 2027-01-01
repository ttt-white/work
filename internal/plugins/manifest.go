package plugins

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode"

	"golang.org/x/mod/semver"
	"ttjl/work/internal/plugins/protocol"
)

var ErrUnsupportedManifest = fmt.Errorf("插件协议不匹配：需要 manifestVersion 和 pluginApi 为 %d，engines.work 为 >=%s", protocol.Number(), protocol.Engine())

func (m Manifest) CheckRuntime() error {
	if m.PluginAPI != protocol.Number() || m.Engine != ">="+protocol.Engine() {
		return ErrUnsupportedManifest
	}
	return nil
}

// Only normalized, inert contribution descriptors reach the trusted renderer.
// Assets (including HTML) are read separately, only for the active digest.
type PluginServiceSpec struct {
	Scope    string `json:"scope"`
	Protocol int    `json:"protocol"`
}

type Manifest struct {
	PluginAPI         int                `json:"pluginApi"`
	Service           *PluginServiceSpec `json:"service,omitempty"`
	Listing           *CatalogListing    `json:"listing,omitempty"`
	HasCover          bool               `json:"hasCover"`
	RequiresIsolation bool               `json:"requiresIsolation"`
	Key               string             `json:"key"`
	Name              string             `json:"name"`
	Version           string             `json:"version"`
	Description       string             `json:"description"`
	Execution         string             `json:"execution"`
	License           string             `json:"license"`
	Engine            string             `json:"engine"`
	Main              string             `json:"main"`
	Hash              string             `json:"hash"`
	Problems          []string           `json:"problems"`
	Kinds             []string           `json:"kinds"`
	Capabilities      []string           `json:"capabilities"`
	Items             []Contribution     `json:"items"`
	Tasks             []TaskCommand      `json:"tasks"`
	Images            []Image            `json:"images"`

	declarative map[string]viewStorage // Derived only from validated files, never registry JSON.
}
type Image struct {
	Caption string `json:"caption,omitempty"`
	Path    string `json:"path"`
	Alt     string `json:"alt"`
	SHA256  string `json:"sha256"`
}
type MCPTool struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	InputSchema string `json:"inputSchema"`
}
type mcpDescriptor struct {
	ID, Title, Panel string
	DefaultEnabled   featureDefault
	Tools            []struct {
		Name, Description string
		InputSchema       json.RawMessage
	}
}
type Contribution struct {
	MCPTools []MCPTool `json:"mcpTools,omitempty"`

	QueryMethods   []string   `json:"queryMethods,omitempty"`
	DefaultEnabled *bool      `json:"defaultEnabled,omitempty"`
	Kind           string     `json:"kind"`
	ID             string     `json:"id"`
	Title          string     `json:"title"`
	Path           string     `json:"path"`
	ThemeMode      string     `json:"themeMode,omitempty"`
	Extensions     []string   `json:"extensions"`
	Filenames      []string   `json:"filenames"`
	ScopeName      string     `json:"scopeName"`
	Configuration  string     `json:"configuration"`
	Entry          string     `json:"entry"`
	Priority       string     `json:"priority"`
	ContentKind    string     `json:"contentKind"`
	Frame          string     `json:"frame"`
	UI             string     `json:"ui"`
	Template       string     `json:"template"`
	Extension      string     `json:"extension"`
	Action         string     `json:"action"`
	Replaces       string     `json:"replaces"`
	When           string     `json:"when"`
	Command        string     `json:"command"`
	Key            string     `json:"key"`
	Text           string     `json:"text"`
	Tooltip        string     `json:"tooltip"`
	Alignment      string     `json:"alignment"`
	Tone           string     `json:"tone"`
	Icon           string     `json:"icon"`
	On             string     `json:"on"`
	Event          string     `json:"event"`
	OnError        string     `json:"onError"`
	Family         string     `json:"family"`
	Faces          []FontFace `json:"faces"`
	// Setting is a JSON schema fragment. Store scalar values as JSON, preserving types.
	Setting string `json:"setting"`
	// A second, opt-in entry for a panel, supplied only by work-plugin.json.
	LeftSidebarTitle          string `json:"leftSidebarTitle,omitempty"`
	LeftSidebarEntry          string `json:"leftSidebarEntry,omitempty"`
	LeftSidebarFrame          string `json:"leftSidebarFrame,omitempty"`
	LeftSidebarDefaultEnabled *bool  `json:"leftSidebarDefaultEnabled,omitempty"`
}
type FontFace struct {
	Path   string `json:"path"`
	Weight string `json:"weight"`
	Style  string `json:"style"`
}
type TaskCommand struct {
	DefaultEnabled *bool  `json:"defaultEnabled,omitempty"`
	ID             string `json:"id"`
	Title          string `json:"title"`
	Slash          string `json:"slash"`
	MessageAction  bool   `json:"messageAction"`
	Template       string `json:"template"`
}

// The manifest distinguishes an omitted preference from an explicit false.
// A plain *bool would also silently accept JSON null.
type featureDefault struct{ value *bool }

func (d *featureDefault) UnmarshalJSON(data []byte) error {
	if string(data) != "true" && string(data) != "false" {
		return errors.New("defaultEnabled 必须为 true 或 false")
	}
	d.value = new(string(data) == "true")
	return nil
}

type queryDescriptor struct {
	ID, Title, Panel string
	Methods          []string
	DefaultEnabled   featureDefault
}

type workManifest struct {
	Service *struct {
		Scope    string
		Protocol *int
	}
	ManifestVersion                                                     *int
	ID, Publisher, Name, Version, Description, Execution, License, Main string
	PluginAPI                                                           *int `json:"pluginApi"`
	Contributes                                                         map[string][]json.RawMessage
	Cover                                                               *Image
	Screenshots                                                         []Image
	Engines                                                             struct{ Work string }
	Commands                                                            []struct {
		TaskCommand
		DefaultEnabled featureDefault `json:"defaultEnabled"`
	}
	Capabilities []string
	Settings     []json.RawMessage
	LeftSidebar  []struct {
		Panel, Title, Frame string
		Entry               json.RawMessage
		DefaultEnabled      featureDefault
	}
	MCPServers        []mcpDescriptor
	BotQueries        []queryDescriptor
	Queries           []queryDescriptor
	AutomationActions []struct {
		ID, Title, Handler string
		DefaultEnabled     featureDefault
	}
}

var (
	idPattern        = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)
	commandPattern   = regexp.MustCompile(`^[A-Za-z0-9]+([._-][A-Za-z0-9]+)*$`)
	extensionPattern = regexp.MustCompile(`^\.[A-Za-z0-9+_-][A-Za-z0-9+_.-]*$`)
	profiles         = map[string]int{"data": 0, "declarative": 1, "sandboxed-ui": 2, "trusted-ui": 2, "trusted-worker": 3, ExecutionTrustedNative: 2}
	levels           = map[string]int{"themes": 0, "terminalThemes": 0, "iconThemes": 0, "fonts": 0, "syntaxes": 0, "newFiles": 0, "languagePacks": 0, "commands": 1, "keybindings": 1, "statusBarItems": 1, "vmRecipes": 1, "panels": 2, "customEditors": 2, "previewProviders": 2, "settings": 2, "events": 3, "hooks": 3, "trayItems": 3}
	SupportedActions = []string{"worktree.history.back", "worktree.history.forward", "sidebar.left.toggle", "workspace.openBoard", "view.tasks", "sidebar.right.toggle", "sidebar.explorer.toggle", "sidebar.search.toggle", "sidebar.sourceControl.toggle"}
)

func validID(id string) bool {
	return len(id) <= 64 && idPattern.MatchString(id) && id != "constructor" && id != "prototype"
}
func validKey(key string) bool {
	a, b, ok := strings.Cut(key, ".")
	return ok && validID(a) && validID(b)
}
func validVersion(v string) bool {
	return semver.IsValid("v"+v) && strings.Count(strings.FieldsFunc(v, func(c rune) bool { return c == '-' || c == '+' })[0], ".") == 2
}
func validTitle(s string) bool {
	return len(s) <= 1024 && strings.TrimSpace(s) != "" && !strings.ContainsFunc(s, func(c rune) bool { return unicode.IsControl(c) || unicode.Is(unicode.Cf, c) })
}
func add(list *[]string, s string) {
	if !slices.Contains(*list, s) {
		*list = append(*list, s)
	}
}
func kindProblem(kind string) string {
	switch kind {
	case "mcpServers":
		return "请通过技能与 MCP 管理服务器"
	case "chat", "worker":
		return ""
	}
	if _, ok := levels[kind]; !ok {
		return "未支持的扩展点 " + kind
	}
	return ""
}
func (m *Manifest) addKind(k string) {
	add(&m.Kinds, k)
	if problem := kindProblem(k); problem != "" {
		add(&m.Problems, problem)
	}
}

func Parse(t *Tree, owner string) (Manifest, error) {
	m := Manifest{Hash: t.Hash, Kinds: []string{}, Items: []Contribution{}, Problems: []string{}, Capabilities: []string{}, Tasks: []TaskCommand{}, Images: []Image{}}
	for _, name := range []string{"orca-plugin.json", "chat-plugin.json"} {
		if _, exists := t.Files[name]; exists {
			return m, ErrUnsupportedManifest
		}
	}
	raw, err := t.text("work-plugin.json", maxManifest)
	if err != nil {
		return m, err
	}
	if !json.Valid([]byte(raw)) {
		return m, errors.New("work-plugin.json 不是有效的 JSON")
	}
	var src workManifest
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&src); err != nil {
		return m, fmt.Errorf("work-plugin.json 无效 %w", err)
	}
	// Missing or null fields are not equivalent to an explicit zero.
	if !protocol.Matches(src.ManifestVersion) || !protocol.Matches(src.PluginAPI) || src.Engines.Work != ">="+protocol.Engine() {
		return m, ErrUnsupportedManifest
	}
	if owner == "" {
		owner = src.Publisher
		if owner == "" {
			owner = "local"
		}
	}
	if !validID(owner) || !validID(src.ID) || !validTitle(src.Name) || !validVersion(src.Version) {
		return m, errors.New("插件标识、名称或版本无效")
	}
	m.Engine, m.PluginAPI = src.Engines.Work, *src.PluginAPI
	m.Key = owner + "." + src.ID
	m.Name = src.Name
	m.Version = src.Version
	m.Description = src.Description
	m.Execution = src.Execution
	m.License = src.License
	m.Main = normalize(src.Main)
	level, known := profiles[m.Execution]
	if !known || (m.Execution == "trusted-worker") != (m.Main != "") {
		return m, errors.New("执行类型和 Worker 入口不匹配")
	}
	if m.Main != "" {
		if !regexp.MustCompile(`\.(m?[jt]s)$`).MatchString(m.Main) || !safePath(m.Main) || t.Files[m.Main] == nil {
			return m, errors.New("Worker 入口文件无效")
		}
		m.addKind("worker")
	}
	if src.Cover != nil {
		m.HasCover = true
		m.Images = append(m.Images, *src.Cover)
	}
	m.Images = append(m.Images, src.Screenshots...)
	for i, img := range m.Images {
		p := normalize(img.Path)
		if !safePath(p) || t.Files[p] == nil {
			return m, errors.New("无效的插件截图路径")
		}
		m.Images[i].Path = p
	}
	if len(src.Commands) > 64 {
		return m, errors.New("Work 插件命令过多")
	}
	if src.Service != nil {
		if src.Service.Scope != "application" || !protocol.Matches(src.Service.Protocol) || m.Execution != "trusted-worker" || m.Main == "" {
			return m, fmt.Errorf("应用级服务需要 trusted-worker、main 和协议 %d", protocol.Number())
		}
		m.Service = &PluginServiceSpec{Scope: src.Service.Scope, Protocol: *src.Service.Protocol}
	}

	for _, k := range src.Capabilities {
		add(&m.Capabilities, k)
	}
	if len(m.Capabilities) > 32 {
		return m, errors.New("权限过多")
	}
	if m.Execution == ExecutionTrustedNative {
		if err := validateNativePlugin(t, src); err != nil {
			return m, err
		}
	}
	for _, capability := range m.Capabilities {
		switch capability {
		case CapabilityNativeView:
			if m.Execution != ExecutionTrustedNative {
				return m, errors.New("native:view 只允许用于原生插件")
			}
		case "automation:run":
			if m.Execution != "trusted-worker" || m.Main == "" {
				return m, errors.New("后台插件动作需要原生 Worker")
			}
		case "build:automation":
			if m.Execution != "trusted-worker" || m.Main == "" || !slices.Contains(m.Capabilities, "storage:own") {
				return m, errors.New("流水线自动化需要原生 Worker 和插件私有存储")
			}
		case "testing:web", "testing:trial":
			if m.Execution != "sandboxed-ui" || slices.Contains(m.Capabilities, "testing:desktop") {
				return m, errors.New("网页试跑需要独立沙箱面板，且不能同时申请本机应用测试权限")
			}
		case "testing:desktop":
			if m.Execution != "sandboxed-ui" {
				return m, errors.New("本机应用测试仅可由沙箱面板使用")
			}
		case "worklog:manage":
			if m.Execution != "sandboxed-ui" {
				return m, errors.New("工作日志仅可由沙箱面板使用")
			}
		case "chat:read", "workspace:read", "agent:read", "agent:launch", "terminal:send", "automation:write", "settings:own", "storage:own", "notifications:show", "workspace:write":
		default:
			add(&m.Problems, "暂不支持权限 "+capability)
		}
	}
	commands := map[string]bool{}
	settings := map[string]bool{}
	for _, kind := range slices.Sorted(maps.Keys(src.Contributes)) {
		rows := src.Contributes[kind]
		if len(rows) == 0 {
			continue
		}
		m.addKind(kind)
		if kindProblem(kind) != "" {
			continue
		}
		if len(rows) > 256 {
			return m, fmt.Errorf("%s 数量过多", kind)
		}
		if levels[kind] > level && !(kind == "panels" && m.Execution == "declarative") {
			return m, fmt.Errorf("%s 超出执行类型 %s", kind, m.Execution)
		}
		seen := map[string]bool{}
		for _, row := range rows {
			c, err := m.contribution(t, kind, row)
			if err != nil {
				return m, fmt.Errorf("%s: %w", kind, err)
			}
			if seen[c.ID] {
				return m, fmt.Errorf("重复的 %s 标识 %s", kind, c.ID)
			}
			seen[c.ID] = true
			if kind == "commands" {
				commands[c.ID] = true
			}
			if kind == "settings" {
				settings[c.Key] = true
			}
			m.Items = append(m.Items, c)
		}
	}
	if len(src.MCPServers) > 16 {
		return m, errors.New("插件 MCP 功能过多")
	}
	for _, server := range src.MCPServers {
		if server.DefaultEnabled.value == nil {
			server.DefaultEnabled.value = new(false)
		}
		_, panelErr := m.Find("panels", server.Panel)
		if m.Execution != "trusted-worker" || m.Service == nil || m.Service.Scope != "application" || panelErr != nil || !validID(server.ID) || !validTitle(server.Title) || len(server.Tools) == 0 || len(server.Tools) > 16 || slices.ContainsFunc(m.Items, func(c Contribution) bool { return c.Kind == "mcpServers" && c.ID == server.ID }) {
			return m, errors.New("插件 MCP 需要应用级 Worker、有效面板和唯一标识")
		}
		tools := []MCPTool{}
		for _, tool := range server.Tools {
			var schema map[string]json.RawMessage
			if !validID(tool.Name) || len(tool.Name) > 32 || !validTitle(tool.Description) || len(tool.Description) > 2000 || len(tool.InputSchema) > 16<<10 || json.Unmarshal(tool.InputSchema, &schema) != nil || string(schema["type"]) != `"object"` || slices.ContainsFunc(tools, func(t MCPTool) bool { return t.Name == tool.Name }) {
				return m, errors.New("插件 MCP 工具名称、描述或输入结构无效")
			}
			tools = append(tools, MCPTool{Name: tool.Name, Description: tool.Description, InputSchema: string(tool.InputSchema)})
		}
		add(&m.Kinds, "mcpServers")
		m.Items = append(m.Items, Contribution{Kind: "mcpServers", ID: server.ID, Title: server.Title, Entry: server.Panel, DefaultEnabled: server.DefaultEnabled.value, MCPTools: tools, Extensions: []string{}, Filenames: []string{}, Faces: []FontFace{}})
	}
	// Bot queries are fixed, named reads. A manifest cannot nominate an arbitrary
	// existing method (for example a panel's save or delete handler).
	if len(src.BotQueries) > 32 {
		return m, errors.New("Work Bot 查询过多")
	}
	for _, q := range append(src.BotQueries, src.Queries...) {
		if len(q.Methods) > 16 {
			return m, errors.New("查询方法不能超过 16 项")
		}
		for _, method := range q.Methods {
			if !commandPattern.MatchString(method) {
				return m, errors.New("查询方法名称无效")
			}
		}
		_, err := m.Find("panels", q.Panel)
		if m.Execution != "trusted-worker" || err != nil || !validID(q.ID) || !validTitle(q.Title) || len(q.Title) > 128 || slices.ContainsFunc(m.Items, func(c Contribution) bool {
			return c.Kind == "botQueries" && (c.ID == q.ID || strings.EqualFold(strings.TrimSpace(q.Title), c.Title))
		}) {
			return m, errors.New("Work Bot 查询需要有效的 Worker 面板和唯一的标识、标题")
		}
		add(&m.Kinds, "botQueries")
		m.Items = append(m.Items, Contribution{QueryMethods: q.Methods, Kind: "botQueries", ID: q.ID, Title: strings.TrimSpace(q.Title), Entry: q.Panel, DefaultEnabled: q.DefaultEnabled.value, Extensions: []string{}, Filenames: []string{}, Faces: []FontFace{}})
	}
	// Only host-defined actions are selectable. Background builds require
	// separate trust, a pinned package and a reviewed plan, never a script or URL.
	if len(src.AutomationActions) > 32 {
		return m, errors.New("自动化动作过多")
	}
	for _, action := range src.AutomationActions {
		if !validID(action.ID) || !validTitle(action.Title) || slices.ContainsFunc(m.Items, func(c Contribution) bool { return c.Kind == "automationActions" && c.ID == action.ID }) {
			return m, errors.New("自动化动作名称无效或标识重复")
		}
		capability := map[string]string{"worklog.summarize": "worklog:manage", "storage.receive": "storage:own", "build.pipeline": "build:automation", "worker.run": "automation:run"}[action.Handler]
		if capability == "" || !slices.Contains(m.Capabilities, capability) {
			return m, errors.New("不支持的自动化动作或未声明所需权限")
		}
		add(&m.Kinds, "automationActions")
		m.Items = append(m.Items, Contribution{
			Kind: "automationActions", ID: action.ID, Title: strings.TrimSpace(action.Title), Action: action.Handler,
			DefaultEnabled: action.DefaultEnabled.value, Extensions: []string{}, Filenames: []string{}, Faces: []FontFace{},
		})
	}
	// Only existing panels may gain a second entry on Work's application rail.
	// The two surfaces can select their own renderer but share the install.
	// Omitting the menu entry inherits the panel asset and its renderer.
	for _, link := range src.LeftSidebar {
		i := slices.IndexFunc(m.Items, func(c Contribution) bool { return c.Kind == "panels" && c.ID == link.Panel })
		if i < 0 || m.Items[i].LeftSidebarTitle != "" || !validTitle(link.Title) {
			return m, errors.New("左侧菜单需提供有效的标题，并指向本插件中未重复指定的面板")
		}
		entry, frame := m.Items[i].Entry, m.Items[i].Frame
		if link.Entry != nil {
			if err := json.Unmarshal(link.Entry, &entry); err != nil || string(link.Entry) == "null" {
				return m, errors.New("左侧菜单入口必须是插件包内的文件")
			}
			entry = normalize(entry)
			m.Items[i].LeftSidebarEntry = entry
		}
		if link.Frame != "" {
			frame = link.Frame
			m.Items[i].LeftSidebarFrame = frame
		}
		if err := m.validatePanelEntry(t, entry, frame); err != nil {
			return m, fmt.Errorf("左侧菜单入口无效: %w", err)
		}
		m.Items[i].LeftSidebarTitle = strings.TrimSpace(link.Title)
		m.Items[i].LeftSidebarDefaultEnabled = link.DefaultEnabled.value
		add(&m.Kinds, "leftSidebar")
	}
	for _, c := range m.Items {
		if c.Kind == "trayItems" {
			command, err := m.Find("commands", c.Command)
			if err != nil || command.Action != "" {
				return m, errors.New("菜单栏条目必须引用本插件声明的 Worker 命令")
			}
		}
		if c.Command != "" && !commands[c.Command] {
			return m, fmt.Errorf("找不到命令 %s", c.Command)
		}
	}
	for _, raw := range src.Settings {
		c, err := m.contribution(t, "settings", raw)
		if err != nil || settings[c.Key] {
			return m, errors.New("Work 插件设置重复或无效")
		}
		settings[c.Key] = true
		m.Items = append(m.Items, c)
		m.addKind("settings")
	}
	slashes := map[string]bool{}
	for _, declaration := range src.Commands {
		c := declaration.TaskCommand
		c.DefaultEnabled = declaration.DefaultEnabled.value
		if !validID(c.ID) || commands[c.ID] || !validTitle(c.Title) || len(c.Template) > 65536 || c.Template == "" || (c.Slash == "" && !c.MessageAction) || c.Slash != "" && (!validID(c.Slash) || slashes[c.Slash]) {
			return m, errors.New("Work 插件命令无效或重复")
		}
		if c.MessageAction && !slices.Contains(m.Capabilities, "chat:read") {
			return m, errors.New("消息操作需声明 chat:read")
		}
		if (strings.Contains(c.Template, "{{branch}}") || strings.Contains(c.Template, "{{workspace}}")) && !slices.Contains(m.Capabilities, "workspace:read") {
			return m, errors.New("使用工作区变量需声明 workspace:read")
		}
		commands[c.ID] = true
		slashes[c.Slash] = true
		m.Tasks = append(m.Tasks, c)
		m.addKind("chat")
	}
	for _, access := range m.declarative {
		if access.tools != "" {
			found := false
			for _, item := range m.Items {
				if item.Kind == "panels" && item.ID == access.tools && (item.Frame == "iframe" || item.Frame == "") {
					found = true
				}
			}
			if !found {
				return m, errors.New("聊天 tools 必须引用当前插件注册的 iframe 面板")
			}
		}
	}
	if len(m.Kinds) == 0 {
		add(&m.Problems, "插件没有可用的扩展")
	}
	return m, nil
}
func normalize(path string) string { return strings.ReplaceAll(path, `\`, "/") }
func (m *Manifest) contribution(t *Tree, kind string, raw json.RawMessage) (Contribution, error) {
	if kind == "previewProviders" {
		return m.previewProvider(t, raw)
	}
	var declaration struct {
		Contribution
		DefaultEnabled featureDefault `json:"defaultEnabled"`
	}
	if err := json.Unmarshal(raw, &declaration); err != nil {
		return Contribution{}, err
	}
	c := declaration.Contribution
	c.DefaultEnabled = declaration.DefaultEnabled.value
	if c.DefaultEnabled != nil && (kind == "settings" || kind == "keybindings") {
		return c, errors.New("设置与快捷键不支持 defaultEnabled")
	}
	c.Kind = kind
	c.LeftSidebarTitle = ""
	c.LeftSidebarEntry = ""
	c.LeftSidebarFrame = ""
	c.LeftSidebarDefaultEnabled = nil
	c.ThemeMode = ""
	c.Setting = ""
	for _, p := range []*string{&c.Entry, &c.Path, &c.Configuration, &c.Template} {
		*p = normalize(*p)
		if *p != "" && (!safePath(*p) || t.Files[*p] == nil) {
			return c, fmt.Errorf("插件文件不存在 %s", *p)
		}
	}
	c.Extensions = append([]string{}, c.Extensions...)
	c.Filenames = append([]string{}, c.Filenames...)
	c.Faces = append([]FontFace{}, c.Faces...)
	for _, ext := range c.Extensions {
		if !extensionPattern.MatchString(ext) {
			return c, fmt.Errorf("文件扩展名无效 %q", ext)
		}
	}
	if c.When != "" && c.When != "workspace" && c.When != "global" {
		return c, errors.New("命令上下文无效")
	}
	switch kind {
	case "commands":
		if !commandPattern.MatchString(c.ID) || len(c.ID) > 256 || !validTitle(c.Title) || c.Action == "" && m.Main == "" {
			return c, errors.New("命令名称或动作无效")
		}
		if c.Replaces != "" || c.Action != "" && !slices.Contains(SupportedActions, c.Action) {
			add(&m.Problems, "不支持替换命令或该内置动作 "+c.Action+c.Replaces)
		}
	case "keybindings":
		c.ID = strings.ToLower(c.Key)
		if !validTitle(c.Key) || len(c.Key) > 128 || c.Command == "" {
			return c, errors.New("快捷键无效")
		}
	case "events":
		c.ID = c.On
		if !slices.Contains([]string{"workspace.changed", "agent.status.changed", "editor.typography.changed"}, c.On) {
			add(&m.Problems, "不支持事件 "+c.On)
		}
	case "hooks":
		c.ID = c.Event
		if !slices.Contains([]string{"terminal.send", "agent.launch.before", "agent.prompt.before", "editor.save.before"}, c.Event) {
			add(&m.Problems, "不支持 Hook "+c.Event)
		}
	case "settings":
		c.ID = c.Key
		c.Setting = string(raw)
		if err := validateSetting(raw); err != nil {
			return c, err
		}
	case "fonts":
		c.ID = c.Family
		if err := validateFont(t, c); err != nil {
			return c, err
		}
	case "trayItems":
		if m.Execution != "trusted-worker" || m.Service == nil || !validID(c.ID) || !validTitle(c.Title) || c.Command == "" {
			return c, errors.New("菜单栏条目需要应用级可信 Worker、有效标识、标题和命令")
		}
	case "statusBarItems":
		if !validID(c.ID) || len(c.Text) > 256 {
			return c, errors.New("状态栏条目无效")
		}
	default:
		if !validID(c.ID) || !validTitle(c.Title) {
			return c, fmt.Errorf("条目名称或标识无效 %s", c.ID)
		}
		switch kind {
		case "panels", "customEditors":
			if kind == "panels" && c.Icon == panelIconFile {
				if err := t.validatePanelIcon(); err != nil {
					return c, err
				}
			}
			if kind == "panels" && (c.Frame == FrameNative || m.Execution == ExecutionTrustedNative) {
				if c.DefaultEnabled == nil || *c.DefaultEnabled || c.UI != "" {
					return c, errors.New("原生页面须禁用侧栏面板，设置 defaultEnabled: false")
				}
				return c, m.validatePanelEntry(t, c.Entry, c.Frame)
			}
			if kind == "panels" && (c.Frame == "react" || c.Frame == "declarative" || m.Execution == "declarative") {
				return c, m.validatePanelEntry(t, c.Entry, c.Frame)
			}
			if c.Frame == "isolated" {
				if kind == "customEditors" {
					m.RequiresIsolation = true
					add(&m.Problems, IsolationRequired)
				} else {
					add(&m.Problems, "暂不支持独立窗口侧栏面板")
				}
			} else if c.Frame != "" && c.Frame != "iframe" {
				return c, errors.New("隔离模式无效")
			}
			if c.UI == "components" {
				add(&m.Problems, "仅支持 HTML 面板")
			} else if !strings.HasSuffix(c.Entry, ".html") {
				return c, errors.New("仅支持 HTML 页面")
			}
			if kind == "customEditors" && (len(c.Extensions) == 0 || c.ContentKind != "" && c.ContentKind != "text" && c.ContentKind != "bytes") {
				return c, errors.New("编辑器文件类型无效")
			}
			if _, err := t.text(c.Entry, 16<<20); err != nil {
				return c, err
			}
		case "newFiles":
			if !extensionPattern.MatchString(c.Extension) || c.Template == "" || len(t.Files[c.Template]) > 8<<20 {
				return c, errors.New("新建文件模板无效")
			}
		default:
			if err := validateData(t, &c); err != nil {
				return c, err
			}
		}
	}
	return c, nil
}
