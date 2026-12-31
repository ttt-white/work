# 主题材质验证

使用统一生产构建运行 `tests/browser/settings/theme-settings.test.mjs`：

- WebKit：7 项通过、0 项失败、2 项媒体仿真跳过。手动关闭透明效果、持久化与恢复均通过。
- Chromium：9 项通过、0 项失败，包含减少透明度、高对比度与强制颜色媒体回退。
- 两引擎合计：16 项通过、0 项失败、2 项跳过。WebKit 不假定宿主提供系统减少透明度媒体特性。

最终构建运行 `theme-settings.test.mjs` 与 `workspace-menus.test.mjs`：WebKit 15 项通过、0 项失败、2 项跳过；Chromium 17 项通过、0 项失败。合计 32 项通过、0 项失败、2 项跳过，包含工作区搜索弹框居中、窄窗 200% 输入宽度、矮窗列表独立滚动，以及筛选按钮 Enter／空格激活、输入法组合键、独立焦点和 Tab 返回路径。

覆盖九款主题的浅深切换、保存与恢复、窄窗键盘选择、插件主题清除内置材质，以及透明效果开关。主题选项使用名称与小色点；`*-preview.png` 仅为紧凑选项按钮的裁切截图。截图来自实际设置界面和实际浮层，没有添加背景图。

Playwright WebKit 27.2 的 `page.screenshot` 在 headless 和 headed 模式下均未捕获背景模糊，独立纯 DOM 常量 blur 也可复现；同一 headed 测试窗口的系统截图显示屏幕合成模糊正常，见[最简对照截图](../../assets/ui/theme-materials/webkit-native-backdrop.png)（左侧模糊，右侧无模糊）。WebKit 测试验证设置、计算样式与回退行为，Chromium 页面截图用于项目背景模糊的视觉确认。MyGo 原生 WKWebView 尚未单独人工验收。

## 精选样例

| 材质 | WebKit 浅色浮层 | WebKit 深色浮层 |
| --- | --- | --- |
| 液态玻璃 | [浅色](../../assets/ui/theme-materials/webkit/liquid-glass-light-floating.png) | [深色](../../assets/ui/theme-materials/webkit/liquid-glass-dark-floating.png) |
| 雾面磨砂 | [浅色](../../assets/ui/theme-materials/webkit/frosted-glass-light-floating.png) | [深色](../../assets/ui/theme-materials/webkit/frosted-glass-dark-floating.png) |
| 柔光陶瓷 | [浅色](../../assets/ui/theme-materials/webkit/porcelain-light-floating.png) | [深色](../../assets/ui/theme-materials/webkit/porcelain-dark-floating.png) |

本地历史矩阵位于 `reports/ui-audit/theme-materials/`，含两个引擎的选项、浮层、窄窗和整页截图。复跑输出写入 `reports/ui/`，不覆盖归档样例。

复跑命令：

```sh
WORK_THEME_SHOTS=reports/ui/theme-materials/webkit node --test tests/browser/settings/theme-settings.test.mjs
WORK_PREVIEW_BROWSER=chromium WORK_THEME_SHOTS=reports/ui/theme-materials/chromium node --test tests/browser/settings/theme-settings.test.mjs
```
