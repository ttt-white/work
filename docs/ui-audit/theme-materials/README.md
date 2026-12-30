# 主题材质验证

使用统一生产构建运行 `tests/browser/theme-settings.mjs`：

- WebKit：7 项通过、0 项失败、2 项媒体仿真跳过。手动关闭透明效果、持久化与恢复均通过。
- Chromium：9 项通过、0 项失败，包含减少透明度、高对比度与强制颜色媒体回退。
- 两引擎合计：16 项通过、0 项失败、2 项跳过。WebKit 不假定宿主提供系统减少透明度媒体特性。

最终构建运行 `theme-settings.mjs` 与 `workspace-menus.mjs`：WebKit 15 项通过、0 项失败、2 项跳过；Chromium 17 项通过、0 项失败。合计 32 项通过、0 项失败、2 项跳过，包含工作区搜索弹框居中、窄窗 200% 输入宽度、矮窗列表独立滚动，以及筛选按钮 Enter／空格激活、输入法组合键、独立焦点和 Tab 返回路径。

覆盖九款主题的浅深切换、保存与恢复、窄窗键盘选择、插件主题清除内置材质，以及透明效果开关。主题选项使用名称与小色点；`*-preview.png` 仅为紧凑选项按钮的裁切截图。截图来自实际设置界面和实际浮层，没有添加背景图。

Playwright WebKit 27.2 的 `page.screenshot` 在 headless 和 headed 模式下均未捕获背景模糊，独立纯 DOM 常量 blur 也可复现；同一 headed 测试窗口的系统截图显示屏幕合成模糊正常，见[最简对照截图](webkit-native-backdrop.png)（左侧模糊，右侧无模糊）。WebKit 测试验证设置、计算样式与回退行为，Chromium 页面截图用于项目背景模糊的视觉确认。MyGo 原生 WKWebView 尚未单独人工验收。

## WebKit

| 材质 | 浅色浮层 | 深色浮层 | 浅色选项 | 深色选项 |
| --- | --- | --- | --- | --- |
| 液态玻璃 | [截图](webkit/liquid-glass-light-floating.png) | [截图](webkit/liquid-glass-dark-floating.png) | [预览](webkit/liquid-glass-light-preview.png) | [预览](webkit/liquid-glass-dark-preview.png) |
| 雾面磨砂 | [截图](webkit/frosted-glass-light-floating.png) | [截图](webkit/frosted-glass-dark-floating.png) | [预览](webkit/frosted-glass-light-preview.png) | [预览](webkit/frosted-glass-dark-preview.png) |
| 柔光陶瓷 | [截图](webkit/porcelain-light-floating.png) | [截图](webkit/porcelain-dark-floating.png) | [预览](webkit/porcelain-light-preview.png) | [预览](webkit/porcelain-dark-preview.png) |

## Chromium

| 材质 | 浅色浮层 | 深色浮层 | 浅色选项 | 深色选项 |
| --- | --- | --- | --- | --- |
| 液态玻璃 | [截图](chromium/liquid-glass-light-floating.png) | [截图](chromium/liquid-glass-dark-floating.png) | [预览](chromium/liquid-glass-light-preview.png) | [预览](chromium/liquid-glass-dark-preview.png) |
| 雾面磨砂 | [截图](chromium/frosted-glass-light-floating.png) | [截图](chromium/frosted-glass-dark-floating.png) | [预览](chromium/frosted-glass-light-preview.png) | [预览](chromium/frosted-glass-dark-preview.png) |
| 柔光陶瓷 | [截图](chromium/porcelain-light-floating.png) | [截图](chromium/porcelain-dark-floating.png) | [预览](chromium/porcelain-light-preview.png) | [预览](chromium/porcelain-dark-preview.png) |

另外保存了每个引擎的 `porcelain-dark-narrow.png`、`porcelain-dark.png` 和 `porcelain-light.png`，检查窄窗和整页布局。三款材质的浅深浮层与文字色点选项均有截图；内容区域保持实色。

复跑命令：

```sh
WORK_THEME_SHOTS=docs/ui-audit/theme-materials/webkit node --test tests/browser/theme-settings.mjs
WORK_PREVIEW_BROWSER=chromium WORK_THEME_SHOTS=docs/ui-audit/theme-materials/chromium node --test tests/browser/theme-settings.mjs
```
