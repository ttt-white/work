package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"

	"ttjl/work/internal/backend"
	"ttjl/work/internal/frontend"
	"ttjl/work/internal/orchestration"
	"ttjl/work/internal/pluginmcp"

	"github.com/egoist/mygo"
)

var frontendDigest, transportDigest string

func main() {
	if len(os.Args) > 1 && os.Args[1] == "plugin-mcp" {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		code := pluginmcp.CLI(ctx, os.Args[2:], os.Stdin, os.Stdout, os.Stderr)
		stop()
		os.Exit(code)
	}

	if runtime.GOOS == "windows" && len(os.Args) == 2 && os.Args[1] == "--prepare-frontend" {
		exe, err := os.Executable()
		if err == nil && transportDigest != "" {
			err = frontend.Prepare(filepath.Dir(exe), transportDigest, frontendDigest)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && (os.Args[1] == "orchestration" || os.Args[1] == "skills") {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		code := orchestration.CLI(ctx, os.Args[1:], os.Stdin, os.Stdout, os.Stderr)
		stop()
		os.Exit(code)
	}
	if len(os.Args) > 1 && os.Args[1] == "--init-relay" {
		if err := backend.InitializeRelayHost(os.Args[2:], os.Stdin); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		fmt.Println("已验证中继并将配置保存到本机用户目录。打开 Work，在「设置 → 远程主机」生成配对链接。")
		return
	}
	service := backend.NewAppService()
	if frontendDigest != "" && os.Getenv("MYGO_GENERATE") == "" && (!mygo.IsDev() || os.Getenv("MYGO_DEV_URL") == "") {
		dir, err := mygo.App.Path(mygo.PathResources)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		ui, err := frontend.Open(filepath.Join(dir, "frontend.zip"), frontendDigest, transportDigest)
		if err != nil {
			fmt.Fprintln(os.Stderr, "无法读取前端资源：", err)
			os.Exit(1)
		}
		defer ui.Close()
		mygo.SetFrontend(ui)
		if err := backend.RegisterPreviews(service, ui); err != nil {
			fmt.Fprintln(os.Stderr, "预览将使用兼容模式：", err)
		}
	}
	mygo.Bind(service)
	mygo.Bind(backend.NewAcceptanceService(service))
	mygo.Bind(backend.NewRemoteService(service))
	mygo.Bind(backend.NewPluginService(service))
	backend.Run(service)
}
