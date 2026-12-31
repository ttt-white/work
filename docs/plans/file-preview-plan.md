# Work 共享文件预览与「预览扩展」

**当前状态：宿主与 SDK 已实现共享预览。** Office、PSD、高级图片处理和音视频解码器计划由独立插件「预览扩展」提供，本次未打包这些引擎。详见 [SDK 调用和注册示例](../../packages/plugin-sdk/README.md#共享文件预览)。

## 多个入口使用同一套预览

| 入口 | 如何展示 |
| --- | --- |
| Work 文件树 | 二进制文件进入共享预览。可编辑文本匹配到扩展且没有未保存的编辑时，可切换「只读预览」和「返回编辑」。 |
| 可信 React 插件 | 在有可用高度的布局中渲染 `<ui.FilePreview fileRef={fileRef} />`，组件卸载时释放预览器。 |
| 沙箱网页、React 面板和整页 | `preview.open` 默认在同一页面分栏显示。用户点击后还可以用 `dialog` 快览，或用 `tab` 将项目文件打开到独立只读标签页。 |
| 声明式聊天插件 | 「查看原文」可返回 `preview: { title, path }` 预览已授权的项目文件；`preview: { title, content }` 仍用于纯文本。 |

例如，知识库插件选中 PDF 时，Work 使用内置预览；选中表格时，Work 查找已启用的表格预览器。扩展增加 EPUB 等格式后，调用方只需继续传入文件，无需复制后缀白名单或打包解析库。

## 文件来源和权限

- `preview.file({ path })` 使用项目相对路径，要求当前面板已获 `workspace:read` 授权。宿主检查项目、面板、文件类型和版本，拒绝链接。`preview.create({ name, content })` 接收插件自己的文本（128 KiB）或 Blob（64 MiB），无需项目权限。单个面板最多保留 16 个引用，常驻数据预算为 128 MiB。
- 文件引用仅在签发它的面板实例中使用。`preview.resolve` 返回 `available`、`installable`、`disabled` 或 `unsupported`；`preview.open` 返回会话标识；`preview.close` 只能关闭本实例的会话。切换项目或撤权后，原项目引用失效。用户主动打开的独立只读标签页由 Work 持有，不依赖面板继续运行。
- [渲染端](../../src/chat/plugins/workspace/preview-frame.tsx)通过专用通道获得文件名、大小及 `read(offset, length)`，拿不到项目路径、调用方引用或保存接口。每次最多 1 MiB，最多 4 个并行请求。项目文件通过 [Go 分段读取](../../internal/backend/plugin_preview.go)核对版本和提供方；Blob 在本地切片。关闭预览会取消在途请求。

## 扩展新格式

在 `sandboxed-ui` 插件的清单中添加 [previewProviders](../../internal/plugins/preview_provider.go)，每个入口可独立启停，按需加载。下面为清单片段示例：

```json
{
  "id": "preview-extension",
  "name": "预览扩展",
  "execution": "sandboxed-ui",
  "contributes": {
    "previewProviders": [
      { "id": "office", "title": "Office", "extensions": [".docx", ".xlsx", ".pptx"], "entry": "office.html" },
      { "id": "psd", "title": "Photoshop", "extensions": [".psd"], "entry": "psd.html" }
    ]
  }
}
```

[宿主](../../src/chat/plugins/workspace/shared-file-preview.tsx)按文件名后缀匹配已启用入口，优先使用用户为该格式选择的预览器。默认使用内置文本、代码、Markdown、PDF、常见图片和系统可播放的媒体。内置不支持时，若仅一个扩展匹配则直接打开；多个匹配时由用户选择。扩展不可用时，宿主可返回内置预览，或根据本地插件目录提示安装和启用。

入口运行在受限 iframe 内，使用 `getPreviewProviderAPI()` 取得只读通道。首屏可用时调用 `ready()`，失败时调用 `fail(message)`。启动超时为 30 秒。现有通道允许包内脚本、WASM 和 Blob Worker；原生解码组件的安装、调用与连续媒体流仍需另行设计。

## 验收范围

宿主测试覆盖面板实例隔离、分段读取、启停回退、授权撤回、附件识别、聊天引用、弹窗和独立只读标签页。浏览器使用模拟 MyGo 和测试预览器。待「预览扩展」实现后，在 Apple 芯片 Mac 和 Windows x64 上验证真实文档排版、图层与媒体播放，测量首屏时间、内存和各包体积。单包超过 30 MB 时提醒用户。
