//go:build !darwin

package desktoptest

import "errors"

func computerChoices() ([]computerChoice, error) {
	return nil, errors.New("本机应用控制目前支持 macOS 桌面端")
}

func authorized() bool      { return false }
func systemVersion() string { return "" }
