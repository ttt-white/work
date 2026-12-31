---
name: mygo-skills
description: 用于 Work 的 MyGo 开发、升级、原生模块和窗口操作。用户说「打开 MyGo 测试环境」或「执行 MyGo 测试脚本」时，运行结束后自动退出的原生测试。其他开发任务按项目锁定的 MyGo CLI 版本读取指南。
---

# MyGo skills

## Work 的 MyGo 测试环境

用户说「打开 / 启动 MyGo 测试环境」时，直接在项目根目录执行一次性原生测试，等待脚本完成并自动关闭临时窗口。只有用户明确要求手动操作开发版、热更新或保持窗口打开时，才用 `pnpm dev`（`mygo dev`）。

有指定脚本或功能时优先运行对应的原生用例。未指定时，按以下顺序分别运行窗口自检、插件宿主和插件市场测试。市场测试需要当前前端产物；`dist/index.html` 缺失或产物过期时先运行 `pnpm build:web`。

```sh
go run ./scripts/check/verify-plugin-window
go test -race -tags=plugin_native -count=1 -run '^TestPluginNativeHost$' -v ./internal/backend
WORK_PLUGIN_DIST="$PWD/dist" go test -race -tags=plugin_native -count=1 -run '^TestPluginNativeMarket$' -v ./internal/backend
```

涉及共享文件预览时，补跑以下后端用例，单独报告其结果：

```sh
go test -race -tags=plugin_native -count=1 -run '^(TestPluginPreviewConsumer|TestPluginPreviewChunk|TestPreviewProviderFeatureAndAsset)$' -v ./internal/backend
```

核对退出码和通过、失败、跳过的用例，确认本次测试进程已退出。若失败或超时，只清理本次启动的进程，保留用户已有的开发窗口和服务。

## MyGo CLI 指南

The MyGo CLI carries its guidance for agents, matching its version. Run it from the app's module directory, as the first of these that works:

```sh
go tool mygo skills                          # the module declares the CLI as a tool
./node_modules/.bin/mygo skills              # a project with a web frontend
go run github.com/egoist/mygo/cmd/mygo skills   # any module that requires MyGo
```

Each runs the CLI of the MyGo version in `go.mod` (or `package.json`), so the guidance follows the app's upgrades. `skills` lists what there is, each with when to use it. Read the one the task needs, and only that one, with the same command: `go tool mygo skills get maintenance`, say.
