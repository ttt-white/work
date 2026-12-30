# 交互复查证据

[全局 UI 与交互复查](../../ui-interaction-audit.md) · [主题材质](../theme-materials/README.md)。以下 50 张截图来自隔离生产夹具。

| 状态 | Chromium 浅色 / 深色 | WebKit 浅色 / 深色 |
| --- | --- | --- |
| 工作台 | [浅色](glass-chromium/light-workspace.png) / [深色](glass-chromium/dark-workspace.png) | [浅色](glass-webkit/light-workspace.png) / [深色](glass-webkit/dark-workspace.png) |
| 外观与选择菜单 | [浅色](glass-chromium/light-appearance.png) / [深色](glass-chromium/dark-appearance.png) | [浅色](glass-webkit/light-appearance.png) / [深色](glass-webkit/dark-appearance.png) |
| 关闭透明 | [浅色](glass-chromium/light-opaque.png) / [深色](glass-chromium/dark-opaque.png) | [浅色](glass-webkit/light-opaque.png) / [深色](glass-webkit/dark-opaque.png) |
| 居中搜索 | [浅色](search-chromium/workspace-jump-light.png) / [深色](search-chromium/workspace-jump-dark.png) | [浅色](search-webkit/workspace-jump-light.png) / [深色](search-webkit/workspace-jump-dark.png) |
| 窄窗 200% | [浅色](search-chromium/workspace-jump-light-narrow-200.png) / [深色](search-chromium/workspace-jump-dark-narrow-200.png) | [浅色](search-webkit/workspace-jump-light-narrow-200.png) / [深色](search-webkit/workspace-jump-dark-narrow-200.png) |
| 矮窗滚动 | [浅色](search-chromium/workspace-jump-light-short.png) / [深色](search-chromium/workspace-jump-dark-short.png) | [浅色](search-webkit/workspace-jump-light-short.png) / [深色](search-webkit/workspace-jump-dark-short.png) |
| 设置搜索 | [浅色](search-chromium/settings-search-light.png) / [深色](search-chromium/settings-search-dark.png) | [浅色](search-webkit/settings-search-light.png) / [深色](search-webkit/settings-search-dark.png) |
| 设置 560px / 200% | [浅色](search-chromium/settings-search-large-text-light.png) / [深色](search-chromium/settings-search-large-text-dark.png) | [浅色](search-webkit/settings-search-large-text-light.png) / [深色](search-webkit/settings-search-large-text-dark.png) |
| 模型搜索 | [浅色](search-chromium/model-search-light.png) / [深色](search-chromium/model-search-dark.png) | [浅色](search-webkit/model-search-light.png) / [深色](search-webkit/model-search-dark.png) |
| 技能设置 480×360 | [浅色](mcp-short-chromium-light.png) / [深色](mcp-short-chromium-dark.png) | [浅色](mcp-short-webkit-light.png) / [深色](mcp-short-webkit-dark.png) |
| 技能设置 650×680 / 200% | [浅色](mcp-large-text-chromium-light.png) / [深色](mcp-large-text-chromium-dark.png) | [浅色](mcp-large-text-webkit-light.png) / [深色](mcp-large-text-webkit-dark.png) |

[设置搜索](../../../tests/browser/apple-design.mjs)检查单层焦点、清空回焦、无结果提示和放大文字布局；[技能设置](../../../tests/browser/mcp.mjs)检查列表可见与 19 项键盘遍历。WebKit 页面截图不能完整显示背景模糊，效果对照见材质报告。

移动端：[浅色](mobile/chromium-design-light.png) · [深色](mobile/webkit-design-dark.png) · [对话历史](mobile/chromium-chat-history.png) · [窄窗提交](mobile/chromium-narrow.png) · [大字输入](mobile/chromium-design-large-chat.png) · [大字弹层](mobile/webkit-design-large-sheet.png)。

性能采样：[文件候选](mention-input.json) · [插件菜单](plugin-menu.json) · [启动基线](startup-initial.json) / [最终](startup-final.json) · [长对话基线](chat-initial.json) / [最终](chat-final.json)。最终报告记录提交前的生产源码摘要，revision 是构建时的父提交。
