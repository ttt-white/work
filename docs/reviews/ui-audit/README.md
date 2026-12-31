# UI 统一首轮验收

日期：2026-12-30。范围为当前工作树中的主应用、内置 SDK、外部模板和 10 个业务插件。本轮完成公共控件与交互层统一，逐页视觉验收和原生实机检查继续按 [实施计划](../../plans/ui-unification-plan.md) 推进。

## 已交付

- `packages/work-ui` 统一基础控件、浮层、IME、尺寸、字号、圆角、阴影、焦点和减少动态效果规则。宿主保留原有 import 与 Tooltip／快捷键行为；插件获得独立源码快照。
- `pnpm ui:sync --plugins` 同步宿主与 12 份独立快照；`pnpm ui:check --plugins` 检查漂移。各插件在构建前验证本地快照，无需宿主源码或网络。
- 移动端 12 处原生确认替换为异步应用内确认，默认聚焦取消，作用域变化取消旧请求；保留原生页面离开保护。
- 公共 PageState 率先覆盖懒加载恢复、关联目录、用量和自动化运行记录。

## 样板截图

左侧为宿主，右侧为独立 iframe；截图只证明样板状态，不代表所有业务页已验收。右侧焦点环对应截图前最后一次键盘操作。

![浅色宿主与插件控件](../../assets/ui/components-light.png)

![深色宿主与插件控件](../../assets/ui/components-dark.png)

![移动端草稿确认](../../assets/ui/mobile-confirm.png)

## 验证记录

以下是最终一轮结果；机器可读记录见 `reports/ui-audit/verification.json`。日志路径保存在该文件中，临时日志并非长期归档。

| 检查 | 结果与范围 |
| --- | --- |
| 公共源码同步／漂移 | 宿主与 12 份独立快照一致；重复 ui:sync 没有修改 |
| 主应用类型／SDK 契约／SDK 类型 | 全部通过 |
| 主应用 lint | 退出 0；当前工作树仍有 React Compiler 等 warning，本轮没有清理全部既有告警 |
| Web／Mobile／官网构建 | 全部通过；Mobile 使用优化后的 WASM，最后的公共 Popover／Sheet 修复不影响移动生产入口 |
| 内置 SDK、外部模板与 10 个业务插件 | 12／12 的 check:ui、typecheck、build、test 通过；Work Bot test:go 通过 |
| SDK Go 归档测试 | go test ./packages/plugin-sdk 通过 |
| 宿主插件／主题／操作浮层回归 | WebKit：170 通过、3 跳过、0 失败；3 项可选 docx／xlsx／png 实际编辑器预览因未提供 WORK_PLUGIN_REPORT 而跳过 |
| 移动端回归 | WebKit 与 Chromium：38 通过、0 失败；覆盖配对、文件、Git、AI、终端、弱网、续聊与草稿 |
| 公共样板与快照 | 5 通过；两个浏览器的宿主／独立 iframe 及移动确认、尺寸、焦点、IME、嵌套选择器、抽屉与快照漂移 |
| popup-primitives／tooltips | 15 通过；普通浮层响应预算与提示保留 |
| 官网浏览器 | 10 通过 |
| 外部插件浏览器 | 9／9 个 test:ui 套件通过：TAPD、工作日历、构建中心、钉钉、知识库、接口测试、网页测试、AI 测试、本机测试 |
| 差异检查 | 两个仓库 git diff --check 通过 |

截图已人工查看。构建仍保留现有大分包提示；本轮未据此宣称性能或包体积优于改造前。

复跑核心命令：

```sh
pnpm ui:check --plugins
pnpm typecheck
pnpm lint
pnpm plugin:check-contracts
pnpm plugin:typecheck
pnpm build:web
pnpm build:mobile
pnpm build:homepage
node --test tests/browser/shared/work-ui.test.mjs tests/unit/shared/work-ui.test.mjs
node --test tests/browser/shared/popup-primitives.test.mjs tests/browser/shared/tooltips.test.mjs
node --test --test-concurrency=2 tests/browser/shared/action-popovers.test.mjs tests/browser/settings/theme-settings.test.mjs tests/browser/plugins/plugin-chat.test.mjs tests/browser/plugins/plugins.test.mjs tests/browser/plugins/messages-plugin.test.mjs tests/browser/plugins/plugin-model-picker.test.mjs
node --test --test-concurrency=1 tests/browser/mobile/mobile.test.mjs tests/browser/mobile/mobile-continuations.test.mjs
go test ./packages/plugin-sdk
```

各插件从自身目录执行 `pnpm check:ui`、`pnpm typecheck`、`pnpm build`、`pnpm test`；有 `test:ui` 的插件另跑离线浏览器用例，Work Bot 另跑 `test:go`。宿主浏览器使用当前 dist，移动端浏览器使用当前 build/mobile/site 和隔离测试主机。

## 失败调查与修复

- 知识库旧 iframe 浏览器夹具仅暴露 storage 方法，当前 Worker 要求明确的 project.roots／project.linked。现在只为合成文档夹具提供这两个方法，生产权限逻辑保持原样。14 项用例重新通过。声明式 chat.json 主入口另由宿主插件聊天回归覆盖；旧 iframe 套件不冒充主入口验收。
- 导航排序用例原来的 370px 高度足以容纳全部图标，没有触发折叠。改为 320px，仍验证拖动、隐藏／恢复顺序以及通过“更多”打开插件。
- 终端主题原用例寻找已不存在的独立主题按钮。改为实际窗格菜单，逐项断言主题颜色和选中 radio，恢复后核对“跟随应用”。
- 手机草稿用例原来自动接受原生 confirm。现在分别操作离开项目和移除主机的 alertdialog，继续验证草稿持久化、清除和未发送。

## 尚未覆盖

D1–D5 全页面状态截图、Work Bot 大块业务 CSS、钉钉重复业务样式、原生恢复页主题、macOS 实际 MyGo WebView、Windows／Linux、全部主题对比度、200% 缩放／系统大字体，以及同条件真实性能前后比较。没有替换已安装插件、提交或发布。
