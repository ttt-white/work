package main

import (
	"context"
	"os"
	"os/signal"
	"ttjl/work/internal/hostcontrol"
	_ "ttjl/work/internal/noninteractive"
	"ttjl/work/internal/orchestration"
	"ttjl/work/internal/pluginmcp"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "host" {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		code := hostcontrol.CLI(ctx, os.Args[2:], os.Stdin, os.Stdout, os.Stderr)
		stop()
		os.Exit(code)
	}
	if len(os.Args) > 1 && os.Args[1] == "plugin-mcp" {
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
		code := pluginmcp.CLI(ctx, os.Args[2:], os.Stdin, os.Stdout, os.Stderr)
		stop()
		os.Exit(code)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	code := orchestration.CLI(ctx, os.Args[1:], os.Stdin, os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}
