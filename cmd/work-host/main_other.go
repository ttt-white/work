//go:build !windows

package main

import (
	"fmt"
	"os"
)

func main() {
	fmt.Fprintln(os.Stderr, "Work Host 无界面主机目前仅发行 Windows x64 版本")
	os.Exit(1)
}
