# Work UI

宿主与插件基础控件的维护源。src 保留现有 Radix、IME 和浮层行为；styles.css 统一圆角、阴影和焦点，颜色继续由现有主题提供。聊天字号仍限定在聊天容器。

在宿主根目录运行：

    pnpm ui:sync
    pnpm ui:check
    pnpm ui:sync --plugins
    pnpm ui:check --plugins

--plugins 同时处理兄弟插件仓库；可用 --plugin-repo 指定其他位置。

宿主 src/chat/ui 保留兼容入口；SDK 和外部插件获得可独立离线构建的源码快照，运行时没有跨仓库依赖。work-ui.json 记录版本、源指纹、文件清单和适配。修改控件后同步、重建插件资源并执行对应检查。

adapters 中的 hinted-button 和 hinted-tooltip 为宿主与 Work Bot 保留快捷键和自动图标提示，普通 iframe 无需额外 Provider。所有按钮保留 Safari 操作锚点捕获。宿主业务 ActionPopover 继续负责工作区工具栏锚点，插件 ActionPopover 负责触控 Dialog 回退；两者共用基础浮层、IME 保护与视觉令牌。ShadowRoot Portal 仍由宿主桥接提供。

不在生成文件中扩展业务逻辑；业务组合另建文件。新增基础组件时同时更新 SDK 的 Go 归档白名单与测试。
