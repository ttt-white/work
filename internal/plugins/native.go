package plugins

import (
	"debug/macho"
	"encoding/binary"
	"encoding/json"
	"errors"
	"os"
	"path"
	"path/filepath"
	"slices"
	"strings"

	"ttjl/work/internal/plugins/protocol"
)

const (
	ExecutionTrustedNative = "trusted-native"
	CapabilityNativeView   = "native:view"
	FrameNative            = "native"
	nativeEntry            = "native.json"
)

type NativeManifest struct {
	ProtocolVersion int    `json:"protocolVersion"`
	Platform        string `json:"platform"`
	Arch            string `json:"arch"`
	Executable      string `json:"executable"`
	Resources       string `json:"resources"`
}

func validateNativePlugin(t *Tree, src workManifest) error {
	if !slices.Contains(src.Capabilities, CapabilityNativeView) {
		return errors.New("原生插件须声明 native:view")
	}
	for _, c := range src.Capabilities {
		if c != CapabilityNativeView && c != "workspace:read" && c != "notifications:show" {
			return errors.New("原生页面不支持权限 " + c)
		}
	}
	if len(src.Contributes) != 1 || len(src.Contributes["panels"]) != 1 || len(src.LeftSidebar) != 1 || len(src.Commands)+len(src.Settings)+len(src.AutomationActions)+len(src.MCPServers)+len(src.BotQueries)+len(src.Queries) != 0 {
		return errors.New("原生插件只允许声明一个左侧菜单独立页面")
	}
	_, err := t.NativeManifest()
	return err
}

// Read only the authorized snapshot. Check the fixed header without parsing
// untrusted Mach-O load commands. macOS verifies the signature before launch.
func (t *Tree) NativeManifest() (NativeManifest, error) {
	var n NativeManifest
	raw, err := t.text(nativeEntry, 16<<10)
	if err != nil {
		return n, err
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(raw), &fields) != nil || len(fields) != 5 || json.Unmarshal([]byte(raw), &n) != nil {
		return n, errors.New("native.json 格式无效")
	}
	for _, key := range []string{"protocolVersion", "platform", "arch", "executable", "resources"} {
		if v := fields[key]; v == nil || string(v) == "null" {
			return n, errors.New("native.json 缺少字段 " + key)
		}
	}
	if n.ProtocolVersion != protocol.Number() || n.Platform != "darwin" || n.Arch != "arm64" {
		return n, errors.New("原生视图仅支持协议 0 和 macOS Apple 芯片")
	}
	if !safePath(n.Executable) || path.Dir(n.Executable) != "runtime/darwin-arm64" || n.Resources != "resources" {
		return n, errors.New("原生运行时或资源路径无效")
	}
	hasResource := false
	for name := range t.Files {
		if strings.HasPrefix(name, "runtime/") && name != n.Executable {
			return n, errors.New("原生插件仅支持单个可执行程序")
		}
		if strings.HasPrefix(name, n.Resources+"/") {
			hasResource = true
		}
	}
	if !hasResource {
		return n, errors.New("原生插件缺少资源目录")
	}
	b := t.Files[n.Executable]
	if len(b) < 32 || binary.LittleEndian.Uint32(b) != macho.Magic64 || macho.Cpu(binary.LittleEndian.Uint32(b[4:])) != macho.CpuArm64 || macho.Type(binary.LittleEndian.Uint32(b[12:])) != macho.TypeExec {
		return n, errors.New("原生入口必须是 macOS arm64 单架构可执行程序")
	}
	return n, nil
}

// The caller owns a new private directory and removes it when this session ends.
func (t *Tree) MaterializeNative(dir string) (string, error) {
	n, err := t.NativeManifest()
	if err != nil {
		return "", err
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 || !filepath.IsAbs(dir) {
		return "", errors.New("原生程序需要独立的私有目录")
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) > 0 {
		return "", errors.New("原生程序目录必须为空")
	}
	if err = t.materialize(dir); err != nil {
		return "", err
	}
	snapshot, err := ReadTree(dir, false)
	if err != nil || snapshot.Hash != t.Hash {
		return "", errors.New("原生插件副本完整性校验失败")
	}
	exe := filepath.Join(dir, filepath.FromSlash(n.Executable))
	if err = os.Chmod(exe, 0700); err != nil {
		return "", err
	}
	return exe, nil
}
