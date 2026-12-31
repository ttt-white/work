package plugins

import (
	"errors"
	"fmt"
	"io"
	"net/url"
	"path"
	"regexp"
	"strings"

	"github.com/evanw/esbuild/pkg/api"
	"golang.org/x/net/html"
)

const maxPanelBytes = 16 << 20

// srcdoc has no plugin origin. Only resolve files in the verified snapshot,
// never against the workbench, the live checkout, node_modules or the network.
func panelPath(from, ref string) (string, error) {
	u, err := url.Parse(ref)
	if err != nil || u.IsAbs() || u.Host != "" || u.Path == "" || strings.HasPrefix(u.Path, "/") {
		return "", errors.New("面板只能引用插件包内的相对路径")
	}
	name := path.Join(path.Dir(from), u.Path)
	if !safePath(name) {
		return "", errors.New("面板资源路径超出插件目录")
	}
	return name, nil
}

func (t *Tree) panelModule(entry string) (string, error) {
	plugin := api.Plugin{Name: "plugin-files", Setup: func(build api.PluginBuild) {
		build.OnResolve(api.OnResolveOptions{Filter: ".*"}, func(args api.OnResolveArgs) (api.OnResolveResult, error) {
			name := entry
			if args.Kind != api.ResolveEntryPoint {
				if !strings.HasPrefix(args.Path, "./") && !strings.HasPrefix(args.Path, "../") {
					return api.OnResolveResult{}, errors.New("面板模块只能导入包内的相对路径")
				}
				var err error
				name, err = panelPath(args.Importer, args.Path)
				if err != nil {
					return api.OnResolveResult{}, err
				}
			}
			return api.OnResolveResult{Path: name, Namespace: "plugin"}, nil
		})
		build.OnLoad(api.OnLoadOptions{Filter: ".*", Namespace: "plugin"}, func(args api.OnLoadArgs) (api.OnLoadResult, error) {
			loader := api.LoaderJS
			switch path.Ext(args.Path) {
			case ".js", ".mjs":
			case ".ts", ".mts":
				loader = api.LoaderTS
			case ".json":
				loader = api.LoaderJSON
			default:
				return api.OnLoadResult{}, errors.New("不支持的面板模块类型")
			}
			source, err := t.text(args.Path, maxPanelBytes)
			return api.OnLoadResult{Contents: &source, Loader: loader}, err
		})
	}}
	result := api.Build(api.BuildOptions{
		EntryPoints: []string{entry}, Bundle: true, Write: false, Format: api.FormatESModule,
		Platform: api.PlatformBrowser, Plugins: []api.Plugin{plugin}, TsconfigRaw: "{}",
		LogLevel: api.LogLevelSilent, Supported: map[string]bool{"inline-script": false},
	})
	if len(result.Errors) != 0 {
		return "", fmt.Errorf("无法加载面板模块 %s · %s", entry, result.Errors[0].Text)
	}
	if len(result.OutputFiles) != 1 || len(result.OutputFiles[0].Contents) > maxPanelBytes {
		return "", errors.New("面板模块无效或过大")
	}
	return string(result.OutputFiles[0].Contents), nil
}

var closingRawElement = regexp.MustCompile("(?i)</(script|style)")

// Keep existing self-contained HTML byte-for-byte. Tokenize to avoid treating
// comments, textareas or strings inside inline scripts as external resources.
func (t *Tree) panelHTML(entry string) (string, error) {
	source, err := t.text(entry, maxPanelBytes)
	if err != nil {
		return "", err
	}
	z := html.NewTokenizer(strings.NewReader(source))
	var out strings.Builder
	start, offset, count := 0, 0, 0
	for {
		kind := z.Next()
		pos := offset
		offset += len(z.Raw())
		if kind == html.ErrorToken {
			if z.Err() != io.EOF {
				return "", z.Err()
			}
			break
		}
		if kind != html.StartTagToken && kind != html.SelfClosingTagToken {
			continue
		}
		tok := z.Token()
		if tok.Data != "script" && tok.Data != "link" {
			continue
		}
		attrs := map[string]string{}
		for _, a := range tok.Attr {
			attrs[a.Key] = a.Val
		}
		ref := attrs["src"]
		if tok.Data == "link" {
			if !strings.EqualFold(attrs["rel"], "stylesheet") {
				continue
			}
			ref = attrs["href"]
		}
		if ref == "" {
			continue
		}
		count++
		if count > 32 {
			return "", errors.New("面板引用的资源过多")
		}
		name, err := panelPath(entry, ref)
		if err != nil {
			return "", err
		}
		out.WriteString(source[start:pos])
		if tok.Data == "link" {
			css, err := t.text(name, maxPanelBytes)
			if err != nil {
				return "", err
			}
			out.WriteString("<style>" + closingRawElement.ReplaceAllString(css, "<\\/$1") + "</style>")
		} else {
			var script string
			switch strings.ToLower(attrs["type"]) {
			case "module":
				script, err = t.panelModule(name)
				out.WriteString("<script type=\"module\">")
			case "", "text/javascript", "application/javascript":
				script, err = t.text(name, maxPanelBytes)
				out.WriteString("<script>")
			default:
				return "", errors.New("不支持的面板脚本类型")
			}
			if err != nil {
				return "", err
			}
			out.WriteString(closingRawElement.ReplaceAllString(script, "<\\/$1"))
			// An external script ignores its inline fallback. Keep that behavior.
			for {
				next := z.Next()
				offset += len(z.Raw())
				if next == html.EndTagToken {
					break
				}
				if next != html.TextToken {
					return "", errors.New("面板脚本标签未闭合")
				}
			}
			out.WriteString("</script>")
		}
		start = offset
		if out.Len()+len(source)-start > maxPanelBytes {
			return "", errors.New("面板内容超过 16 MiB")
		}
	}
	if count == 0 {
		return source, nil
	}
	out.WriteString(source[start:])
	return out.String(), nil
}

// Entries are resolved independently for each surface.
func (m *Manifest) validatePanelEntry(t *Tree, entry, frame string) error {
	if !safePath(entry) {
		return errors.New("面板入口必须是插件包内的相对路径")
	}
	if m.Execution == "declarative" && frame != "declarative" {
		return errors.New("声明式插件只能使用声明式界面")
	}
	if m.Execution == ExecutionTrustedNative || frame == FrameNative {
		if m.Execution != ExecutionTrustedNative || frame != FrameNative || entry != nativeEntry {
			return errors.New("原生页面仅支持 trusted-native、native 和 native.json")
		}
		return nil
	}
	switch frame {
	case "declarative":
		return m.validateDeclarative(t, entry)
	case "", "iframe":
		if !strings.HasSuffix(entry, ".html") {
			return errors.New("iframe 面板入口必须是 HTML 文件")
		}
	case "react":
		if m.Execution != "trusted-ui" && m.Execution != "trusted-worker" {
			return errors.New("React 面板须声明 trusted-ui 或 trusted-worker，运行前需单独信任界面代码")
		}
		if !strings.HasSuffix(entry, ".js") && !strings.HasSuffix(entry, ".mjs") {
			return errors.New("React 面板入口必须是编译后的 JS 模块")
		}
	default:
		return errors.New("面板仅支持 declarative、iframe 或 react")
	}
	_, err := t.text(entry, maxPanelBytes)
	return err
}

// ReactModule returns only the exact panel entry selected by this verified release.
func (t *Tree) ReactModule(m Manifest, surface, id string) (string, error) {
	c, err := m.FindAsset(surface, id)
	if err != nil || c.Kind != "panels" || c.Frame != "react" || m.Hash != t.Hash {
		return "", errors.New("未找到已声明的 React 面板入口")
	}
	return t.text(c.Entry, maxPanelBytes)
}
