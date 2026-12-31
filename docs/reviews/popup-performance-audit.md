# 展开层性能检查

## 检查范围

静态检查宿主与插件 SDK 的 DropdownMenu、ContextMenu、Popover、Select 及其组合组件，包括消息、工作区、侧栏、终端、文件树、Git、设置、自动化、编排、插件选择器。直接使用 Radix 的源码管理选择框和跳转筛选层也检查了样式与模态配置。静态检查覆盖共用入口；浏览器回归覆盖下列测试实际触达的操作，不等同于逐一手动操作所有业务路径。

## 修改

- 普通菜单默认非模态，避免每次展开都锁定滚动、屏蔽背景与处理整个页面的可访问树。调用方仍可显式启用模态。
- 宿主与 SDK 多级菜单在鼠标进入时立即打开，保留 Radix 的键盘导航、同级切换与指针跨越子菜单间隙的处理；禁用项继续不可操作。
- 普通 Popover 和 Select 去掉入场、退场动画与背景模糊，关闭时立即释放浮层。
- 搜索选择器、提交配方和插件项目选择器使用非模态 Popover。
- Select 仍保留原生组件的模态选择语义；从 iframe 发起的宿主模型选择器保留模态，以处理跨 iframe 的焦点与外部交互。这些入口也参与展开时延检查。
- 子菜单限制可用宽高并允许滚动，避免长列表或窄窗口溢出。

## 实测

Chromium 生产构建中，前后相同的 74 条用例里，21 次 Select 展开的输入到可操作时间中位数从 **165ms 降至 16ms**，P95 从 **181ms 降至 19ms**。Popover 挂载到可操作的 P95 从 **155ms 降至 32ms**。这些是本机自动化测量，样本数量和页面负载会影响结果。

独立生产构建 fixture 使用宿主与 SDK 的真实组件，背景包含 160 条记录，选择框包含 80 个选项；覆盖首次与重复展开、两级子菜单、同级切换、禁用项、键盘导航、外部点击、Esc、焦点恢复，以及模态编辑器内的嵌套菜单和搜索选择。Chromium 子菜单约 **11–14ms**，WebKit 约 **19–25ms**；Select 分别约 **25–32ms** 与 **66–78ms**。此处精确计时额外等待一帧，因此与审计采样数值不同。

`tests/browser/support/popup-audit.mjs` 是按环境变量启用的观察器，不替换计时器、DOM API 或焦点逻辑。它记录展开类型、触发来源、挂载耗时、动画、背景模糊和页面锁定状态。`inputMs` 可能包含两个独立自动化操作之间的间隔或异步数据等待；不能把所有较大值直接解释为渲染卡顿。专门的 `popup-timing.mjs` 从输入事件内部开始计时，并确认浮层已不透明、可命中且动画结束。

## 验证结果

- 最终生产构建、TypeScript 检查和 lint 通过；lint 仍有仓库已有警告。
- Chromium 重点业务回归：57/57 通过，记录 143 次展开。
- WebKit 大范围业务回归：290 项中 286 通过、3 跳过、1 失败，记录 386 次展开。记录到的浮层挂载到可操作耗时均低于 25ms。
- WebKit 补充菜单回归：18/18 通过，涉及文件树、分支、GitHub、分屏、终端、侧栏历史和模型选择。
- 宿主与 SDK 组件 fixture：Chromium、WebKit 各 3/3 通过。
- SDK 的 `check:ui`、`typecheck`、离线构建通过，测试 11/11 通过，生成资源已更新。

未通过项是 `tests/browser/plugins/plugins.test.mjs` 中「全部测试外观资源在工作台、xterm 和文件树应用并还原」：清除插件主题后，等待根元素的内联 `--background` 清空超时（4809 行）。同项在 Chromium 大范围检查中也超时，触发点是程序化切换主题后的还原断言。本次没有修改主题还原逻辑，也未将它计为菜单回归通过；需另行排查。另有一项主题卡片键盘选择测试在修改前的 Chromium 基线中已超时，本次 WebKit 回归通过。

## 复查命令

```bash
pnpm build:web
WORK_PREVIEW_BROWSER=chromium node --test tests/browser/shared/popup-primitives.test.mjs
node --test tests/browser/shared/popup-primitives.test.mjs

WORK_POPUP_AUDIT_DIR=/tmp/work-popup-audit node --test --test-concurrency=2 \
  tests/browser/agents/agent-settings.test.mjs tests/browser/workspace/workspace-menus.test.mjs \
  tests/browser/source-control/git-settings.test.mjs tests/browser/shared/action-popovers.test.mjs \
  tests/browser/shared/tooltips.test.mjs tests/browser/settings/theme-settings.test.mjs \
  tests/browser/plugins/messages-plugin.test.mjs tests/browser/source-control/source-control.test.mjs \
  tests/browser/automations/automations.test.mjs tests/browser/orchestration/orchestration.test.mjs \
  tests/browser/plugins/plugins.test.mjs tests/browser/plugins/plugin-model-picker.test.mjs \
  tests/browser/sidebar/sidebar-layout.test.mjs tests/browser/remote/remote.test.mjs \
  tests/browser/markdown/markdown-document.test.mjs

pnpm lint
pnpm --dir packages/plugin-sdk check:ui
pnpm --dir packages/plugin-sdk typecheck
pnpm --dir packages/plugin-sdk build
pnpm --dir packages/plugin-sdk test
```

WebKit 用于接近 macOS WebView 的引擎回归；本轮没有在实际桌面 WebView 中录制时序，不能据此保证所有机器上的绝对耗时。
