import { CheckCircle2, Copy, Download, FileArchive, FolderOpen, FolderPlus, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { AppService, PluginService, type PluginSnapshot } from '../../../mygo';
import { absoluteFilePath } from '../../features/workspace/lib/workspace-drag';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { SelectField } from '../../ui/select';
import { source } from '../model';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog';
import type { useMarketOperations } from './use-market-operations';

type Props = { ops: ReturnType<typeof useMarketOperations>; snapshot: PluginSnapshot };

export function PluginSDKDialog({ ops, snapshot }: Props) {
  const { project, identity, epoch, sdkFile } = snapshot;
  const {
    handlers: { busy, run, copy },
    error,
    show,
    check,
  } = ops;
  const [id, setID] = useState('quick-note');
  const [name, setName] = useState('随手记');
  const [menuFrame, setMenuFrame] = useState('iframe');
  const [saved, setSaved] = useState('');
  const [folder, setFolder] = useState('');
  const [downloading, setDownloading] = useState(false);
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9]|constructor|prototype)$/.test(id);
  const valid = !reserved && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id);
  const canCreate = !!project && !!identity;
  const relative = 'plugins/' + (valid ? id : '<id>');

  function download() {
    run(async () => {
      setSaved('');
      setDownloading(true);
      try {
        setSaved(await PluginService.downloadSDK());
      } finally {
        setDownloading(false);
      }
    });
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-6 text-base leading-snug font-semibold wrap-anywhere">插件开发公共包</DialogTitle>
        <DialogDescription className="text-muted-foreground text-[13px] leading-5 wrap-anywhere">
          下载完整开发包与他人分享，也可以直接在当前项目创建插件。
        </DialogDescription>
      </DialogHeader>
      <div className="border-border flex flex-col gap-2 rounded-lg border p-3.5">
        <div className="flex flex-wrap items-center gap-3">
          <FileArchive className="text-muted-foreground size-5 shrink-0" aria-hidden="true" />
          <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1">
            <p className="text-sm font-medium wrap-anywhere">{sdkFile}</p>
            <p className="text-muted-foreground text-xs leading-5">
              声明式模板、React、shadcn/ui 组件、开发 Skill 和 TypeScript 接口
            </p>
          </div>
          <Button size="sm" variant="outline" disabled={busy} onClick={download}>
            {downloading ? <Loader2 className="animate-spin" /> : <Download />}
            下载公共包
          </Button>
        </div>
        {saved && (
          <p className="text-muted-foreground text-xs wrap-anywhere" role="status">
            已保存至 {saved}
          </p>
        )}
      </div>
      {folder ? (
        <div className="flex flex-col gap-2">
          <p role="status" className="flex items-center gap-2 text-sm font-medium wrap-anywhere">
            <CheckCircle2 className="text-status-success size-4 shrink-0" />
            已生成 {name.trim()}
          </p>
          <div className="bg-muted/40 flex items-center gap-1 rounded-md px-2 py-1">
            <code className="min-w-0 flex-1 text-xs wrap-anywhere">{folder}</code>
            <Button variant="ghost" size="icon-sm" aria-label="复制插件路径" onClick={() => copy(folder, '已复制插件路径')}>
              <Copy />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="显示插件文件夹"
              disabled={busy}
              onClick={() => run(() => AppService.revealWorkspaceItem(project, relative))}
            >
              <FolderOpen />
            </Button>
          </div>
          <p className="text-muted-foreground text-xs leading-5">
            用 <code>$work-plugin-ui</code> 开发右侧面板 <code>ui/panel.tsx</code> 和左侧菜单页{' '}
            <code>
              {menuFrame === 'declarative' ? 'src/note.json' : menuFrame === 'react' ? 'ui/notebook.react.tsx' : 'ui/page.tsx'}
            </code>
            。{menuFrame === 'declarative' && '仅修改 JSON 时可直接预览。'}修改 TSX 前先运行 <code>pnpm install</code>，再用{' '}
            <code>pnpm dev</code> 监听修改。加载后会自动重载 <code>src/</code>。
          </p>
        </div>
      ) : canCreate ? (
        <form
          id="plugin-sdk-create"
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid || !name.trim()) return;
            run(async () =>
              setFolder(
                await PluginService.createPlugin({
                  project,
                  identity,
                  epoch,
                  id,
                  name: name.trim(),
                  ...(menuFrame !== 'iframe' && { menuFrame }),
                }),
              ),
            );
          }}
        >
          <div>
            <h3 className="text-sm font-medium">新建插件</h3>
            <p className="text-muted-foreground mt-1 text-xs leading-5">
              在 <code>src/work-plugin.json</code> 配置插件。随手记示例可直接预览。
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor="plugin-sdk-name">插件名称</Label>
              <Input id="plugin-sdk-name" value={name} onChange={(e) => setName(e.target.value)} required disabled={busy} />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor="plugin-sdk-id">插件 ID</Label>
              <Input
                id="plugin-sdk-id"
                variant="code"
                value={id}
                onChange={(e) => setID(e.target.value)}
                required
                disabled={busy}
                spellCheck={false}
                maxLength={64}
                aria-invalid={!valid}
                aria-describedby="plugin-id-hint"
              />
            </div>
          </div>
          <p id="plugin-id-hint" className={valid ? 'text-muted-foreground text-xs' : 'text-destructive text-xs'}>
            {reserved ? '此 ID 是保留名称，请换一个。' : 'ID 使用小写字母或数字，可用单个连字符分隔，最多 64 位。'}
          </p>
          <div className="flex flex-col gap-1">
            <Label htmlFor="plugin-sdk-frame">菜单渲染方式</Label>
            <SelectField
              id="plugin-sdk-frame"
              label="菜单渲染方式"
              value={menuFrame}
              disabled={busy}
              change={setMenuFrame}
              options={{ declarative: '声明式 · 内置组件', iframe: 'iframe · 沙箱隔离', react: 'React · 共享宿主运行时' }}
            />
            <p className="text-muted-foreground text-xs leading-5">
              {menuFrame === 'declarative'
                ? '适合笔记、表单、清单和仪表盘。菜单使用 Work 内置组件，只需编辑 JSON。右侧面板仍使用 iframe。'
                : menuFrame === 'react'
                  ? '菜单可直接使用 React 和 hooks，安装后默认信任。右侧面板使用 iframe。'
                  : '菜单和右侧面板都在沙箱内运行。三种渲染方式都会保留最近打开的菜单页。'}
            </p>
          </div>
          <p className="text-muted-foreground text-xs leading-5 wrap-anywhere">
            将创建 <code className="text-foreground">{absoluteFilePath(project, relative)}</code>，已有目录不会被覆盖。
          </p>
        </form>
      ) : (
        <p className="text-muted-foreground text-sm">打开本机项目后，即可在项目内生成插件。</p>
      )}
      {error && (
        <p role="alert" className="text-destructive text-xs wrap-anywhere">
          {error}
        </p>
      )}
      <DialogFooter className="flex-wrap">
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => show(null)}>
          完成
        </Button>
        {folder ? (
          <Button
            size="sm"
            disabled={busy}
            onClick={() => run((operation) => check(operation, source('development', '', '', absoluteFilePath(folder, 'src'))))}
          >
            加载插件
          </Button>
        ) : (
          canCreate && (
            <Button size="sm" type="submit" form="plugin-sdk-create" disabled={busy || !valid || !name.trim()}>
              {busy && !downloading ? <Loader2 className="animate-spin" /> : <FolderPlus />}生成到当前项目
            </Button>
          )
        )}
      </DialogFooter>
    </>
  );
}
