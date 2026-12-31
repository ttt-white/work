# 交互复查证据

实现与验证边界见 [全局 UI 与交互复查](../ui-interaction-audit.md)。下列 12 张定向截图来自隔离生产夹具，不含真实账户或项目数据。

| 状态 | Chromium 浅色 / 深色 | WebKit 浅色 / 深色 |
| --- | --- | --- |
| 技能设置：480×360 矮窗 | [浅色](../../assets/ui/interaction/mcp-short-chromium-light.png) / [深色](../../assets/ui/interaction/mcp-short-chromium-dark.png) | [浅色](../../assets/ui/interaction/mcp-short-webkit-light.png) / [深色](../../assets/ui/interaction/mcp-short-webkit-dark.png) |
| 技能设置：650×680、200% 根字号 | [浅色](../../assets/ui/interaction/mcp-large-text-chromium-light.png) / [深色](../../assets/ui/interaction/mcp-large-text-chromium-dark.png) | [浅色](../../assets/ui/interaction/mcp-large-text-webkit-light.png) / [深色](../../assets/ui/interaction/mcp-large-text-webkit-dark.png) |
| 设置搜索：560×800、200% 根字号、聚焦展开 | [浅色](../../assets/ui/interaction/search-chromium/settings-search-large-text-light.png) / [深色](../../assets/ui/interaction/search-chromium/settings-search-large-text-dark.png) | [浅色](../../assets/ui/interaction/search-webkit/settings-search-large-text-light.png) / [深色](../../assets/ui/interaction/search-webkit/settings-search-large-text-dark.png) |

前两类共 8 张对应 [MCP 回归](../../../tests/browser/settings/mcp.test.mjs)：矮窗与放大字号时列表可见，放大后列表高度 80px。19 项智能体的方向键遍历、滚动与完整名称检查由运行断言提供，单张截图不能证明整个交互过程。

搜索类 4 张对应 [Apple 设计回归](../../../tests/browser/shared/apple-design.test.mjs)：字段覆盖展开后边界为 x=96–464px，输入宽度 242px；键盘切到清空按钮仍保持展开，失焦收回且侧栏宽度不变。WebKit 鼠标清空的焦点修复也有运行断言。当前搜索截图同时暴露常规说明的固定行高与返回文字换行；相应排版修正后仍需重生成这 4 张图并复核，不能将搜索交互通过当成整页 200% 排版通过。

`reports/ui-audit/interaction/mention-input.json` 保存 30,000 文件候选的输入后测原始值，比较方式及单次基线见主报告。
