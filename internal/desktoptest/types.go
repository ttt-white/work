// Package desktoptest implements Work's supervised, single-window desktop tests.
// The browser and CLI never receive an AX reference or an individual write API.
package desktoptest

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

type ComputerControl struct {
	Name string `json:"name"`
	Role string `json:"role"`
	Kind string `json:"kind"`
}
type ComputerView struct {
	Window    string            `json:"window"`
	Controls  []ComputerControl `json:"controls"`
	Truncated bool              `json:"truncated"`
	Next      int               `json:"next,omitempty"`
}
type computerChoice struct {
	name string
	open func() (computerWindow, error)
}
type computerWindow interface {
	read(context.Context) (ComputerView, error)
	act(context.Context, int, string, string) error
	close()
}

var (
	errWindowChanged  = errors.New("应用或窗口已变化，请重新选择")
	errControlChanged = errors.New("控件已变化，请重新读取并核对")
	errUnconfirmed    = errors.New("应用未确认操作，请手动核对")
	errBoundary       = errors.New("滚动条已到边界")
	errAmbiguous      = errors.New("存在多个匹配的控件，请缩小范围")
	errTruncated      = errors.New("窗口读取不完整，无法确认写入目标唯一")
	errMissing        = errors.New("找不到匹配的控件")
	errInvalid        = errors.New("本机测试参数无效")
	errExpired        = errors.New("窗口授权或预览已失效，请重新选择并核对")
	errBusy           = errors.New("已有本机测试正在占用窗口，请先停止或解除绑定")
	errDenied         = errors.New("本机测试未授权，请检查项目权限和辅助功能")
	errStopped        = errors.New("已停止")
	errOffline        = errors.New("测试调度服务已断开")
	token             = regexp.MustCompile(`^[a-zA-Z0-9_-]{12,128}$`)
	verbs             = map[string]string{"fill": "填写", "press": "点击", "check": "检查", "left": "向左滚动", "right": "向右滚动", "up": "向上滚动", "down": "向下滚动"}
)

// Input and storable fields are deliberately different types.
type Template struct {
	Action string `json:"action"`
	Name   string `json:"name"`
}
type Step struct {
	Action string `json:"action"`
	Name   string `json:"name"`
	Value  string `json:"value"`
	Line   int    `json:"line"`
}

func clean(s string) bool {
	return utf8.ValidString(s) && !strings.ContainsFunc(s, func(r rune) bool {
		return r == '「' || r == '」' || r == '\u2028' || r == '\u2029' || r == utf8.RuneError || unicode.IsControl(r) || unicode.Is(unicode.Cf, r)
	})
}
func validStep(action, name string) bool {
	if verbs[action] == "" || strings.TrimSpace(name) != name || len(name) > 512 || !clean(name) {
		return false
	}
	return name != "" || action == "left" || action == "right" || action == "up" || action == "down"
}
func validate(steps []Step) error {
	if len(steps) == 0 || len(steps) > 40 {
		return errors.New("每次允许 1 至 40 步")
	}
	prev := 0
	for _, s := range steps {
		if s.Line <= prev || s.Line > 1<<20 || !validStep(s.Action, s.Name) || len(s.Value) > 4096 || !clean(s.Value) || (s.Action == "fill") != (s.Value != "") {
			return fmt.Errorf("第 %d 行的操作或内容无效，填写上限为 4096 字节", s.Line)
		}
		prev = s.Line
	}
	return nil
}
func matches(c ComputerControl, s Step) bool {
	if s.Name != "" && s.Name != c.Name {
		return false
	}
	switch s.Action {
	case "check":
		return true
	case "press", "fill":
		return s.Action == c.Kind
	case "up", "down":
		return c.Kind == "vertical"
	case "left", "right":
		return c.Kind == "horizontal"
	}
	return false
}
func controlIndex(view ComputerView, step Step) (int, error) {
	if step.Action != "check" && view.Truncated {
		return -1, errTruncated
	}
	index := -1
	for i, c := range view.Controls {
		if !matches(c, step) {
			continue
		}
		if step.Action == "check" {
			return i, nil
		}
		if index != -1 {
			return -1, errAmbiguous
		}
		index = i
	}
	if index < 0 {
		return -1, errMissing
	}
	return index, nil
}
