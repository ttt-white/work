import { useState } from 'react';
import { cn } from '@/lib/class-names';
import { FileArchive, Loader2, Plus, FolderOpen, Trash2, RefreshCw } from 'lucide-react';
import { PluginService, type PluginSnapshot } from '../../../mygo';

import { Button } from '../../ui/button';
import { Input } from '../../ui/input';

import { source } from '../model';
import { catalogName, catalogSourceLabel, marketEntries } from './market';
import { gitInstallSource, repositoryInput } from './install-source';

import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../../ui/tabs';
import { PluginSDKDialog } from './sdk-dialog';

import type { useMarketOperations } from './use-market-operations';
type Props = { ops: ReturnType<typeof useMarketOperations>; snapshot: PluginSnapshot };
const labelClass = 'flex items-center gap-2 text-sm leading-none font-medium select-none';
function InstallFrom({ ops }: { ops: Props['ops'] }) {
  const {
    mode,
    show,
    handlers: { run, busy },
    check,
    error,
  } = ops;
  const [tab, choose] = useState(mode === 'git' ? 'git' : 'local-path');
  const [path, setPath] = useState('');
  const [url, setURL] = useState('');
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-6 text-base leading-snug font-semibold wrap-anywhere">安装插件</DialogTitle>
        <DialogDescription className="text-muted-foreground text-[13px] leading-5 wrap-anywhere">
          安装后默认启用，可运行的 Worker 自动启动。原生程序在打开页面时启动。
        </DialogDescription>
      </DialogHeader>
      <form
        className="contents"
        onSubmit={(e) => {
          e.preventDefault();
          run(async (operation) => {
            if (tab === 'git') return check(operation, gitInstallSource(url));
            const local = path.trim() || (await PluginService.chooseFolder());
            if (local) {
              setPath(local);
              await check(operation, source('folder', '', '', local));
            }
          });
        }}
      >
        <Tabs value={tab} onValueChange={choose} className="flex min-w-0 flex-col gap-4">
          <TabsList aria-label="安装来源" className="grid grid-cols-2">
            <TabsTrigger disabled={busy} className="h-7" value="local-path">
              本地文件夹
            </TabsTrigger>
            <TabsTrigger disabled={busy} className="h-7" value="git">
              Git URL
            </TabsTrigger>
          </TabsList>
          <TabsContent value="local-path" className="flex min-w-0 flex-col gap-2">
            <label className={labelClass} htmlFor="plugin-local-path">
              插件文件夹路径
            </label>
            <div className="relative">
              <Input
                id="plugin-local-path"
                disabled={busy}
                className="pr-10 font-mono text-xs"
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder="插件文件夹路径"
                spellCheck={false}
                aria-invalid={!!error}
              />
              <Button
                size="icon-sm"
                variant="ghost-muted"
                className="absolute top-0.5 right-0.5"
                type="button"
                aria-label="选择文件夹"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const dir = await PluginService.chooseFolder();
                    if (dir) setPath(dir);
                  })
                }
              >
                <FolderOpen />
              </Button>
            </div>
            <p className="text-muted-foreground text-xs leading-5">选择包含 work-plugin.json 的 Work 插件文件夹。</p>
          </TabsContent>
          <TabsContent value="git" className="flex min-w-0 flex-col gap-2">
            <label className={labelClass} htmlFor="plugin-git-url">
              仓库 URL
            </label>
            <Input
              id="plugin-git-url"
              disabled={busy}
              className="font-mono text-xs"
              value={url}
              onChange={(e) => setURL(e.target.value)}
              placeholder="https://github.com/acme/work-notes"
              spellCheck={false}
              aria-invalid={!!error}
            />
            <p className="text-muted-foreground text-xs leading-5">
              粘贴仓库、发行版或标签链接。未指定 #tag 或 #commit 时，Work 使用最新的版本标签
            </p>
          </TabsContent>
        </Tabs>
        <ErrorLine error={error} />
        <DialogFooter className="flex-wrap">
          <Button type="button" size="sm" variant="ghost" onClick={() => show(null)} disabled={busy}>
            取消
          </Button>
          <Button type="submit" size="sm" className="w-31" disabled={busy}>
            {busy ? (
              <>
                <Loader2 className="animate-spin" />
                正在安装…
              </>
            ) : (
              '安装'
            )}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
function ErrorLine({ error }: { error: string }) {
  return error ? (
    <p role="alert" className="text-destructive text-xs wrap-anywhere">
      {error}
    </p>
  ) : null;
}
function Sources({ ops, snapshot }: Props) {
  const [url, setURL] = useState('');
  const [ref, setRef] = useState('main');
  const {
    show,
    error,
    handlers: { run, busy },
  } = ops;
  function add(repo: string, branch: string) {
    run(async () => {
      await PluginService.catalog(repo, branch, true);
      setURL('');
      setRef('main');
    });
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-6 text-base leading-snug font-semibold wrap-anywhere">目录来源</DialogTitle>
        <DialogDescription className="text-muted-foreground text-[13px] leading-5 wrap-anywhere">
          列出插件的 Git 仓库
        </DialogDescription>
      </DialogHeader>
      <form
        className="space-y-3 rounded-lg bg-(--work-field) p-3"
        onSubmit={(e) => {
          e.preventDefault();
          add(repositoryInput(url), ref.trim() || 'main');
        }}
      >
        <div className="space-y-1">
          <label className={labelClass} htmlFor="plugin-marketplace-url">
            Git URL
          </label>
          <p className="text-muted-foreground text-xs">HTTPS 或 SSH，需包含 work-catalog.json</p>
        </div>
        <Input
          id="plugin-marketplace-url"
          spellCheck={false}
          required
          value={url}
          disabled={busy}
          placeholder="https://git.example.com/team/plugins.git"
          onChange={(e) => setURL(e.target.value)}
        />
        <div className="space-y-1">
          <label className={labelClass} htmlFor="plugin-marketplace-ref">
            Git 引用
          </label>
          <p className="text-muted-foreground text-xs">分支、标签或提交</p>
        </div>
        <div className="flex gap-2">
          <Input id="plugin-marketplace-ref" value={ref} onChange={(e) => setRef(e.target.value)} disabled={busy} />
          <Button className="w-28" disabled={busy}>
            添加源
          </Button>
        </div>
      </form>
      <div className="space-y-2">
        <p className="text-muted-foreground text-[11px] font-semibold tracking-[0.05em] uppercase">来源</p>
        {snapshot.catalogs.length === 0 ? (
          <p className="text-muted-foreground px-4 py-4 text-center text-[13px]">暂无来源</p>
        ) : (
          <div className="bg-background overflow-hidden rounded-md">
            {snapshot.catalogs.map((c) => {
              const name = catalogName(c);
              const label = name === c.url ? name : name + ' · ' + c.url;
              return (
                <div key={c.url} className="[&+&]:border-border/60 flex items-start gap-3 px-3.5 py-3 [&+&]:border-t">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium wrap-anywhere">{catalogSourceLabel(name, c.url)}</p>
                    <p className="text-muted-foreground mt-1 font-mono text-xs wrap-anywhere select-text">
                      {c.url}#{c.ref}
                    </p>
                    {c.commit && (
                      <p className="text-muted-foreground truncate font-mono text-[11px]" title={c.commit}>
                        固定在 {c.commit.slice(0, 10)}
                      </p>
                    )}
                    {c.warning && <p className="text-destructive mt-1 text-xs wrap-anywhere">{c.warning}</p>}
                  </div>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label={'刷新 ' + label}
                    disabled={busy || snapshot.checking}
                    onClick={() => run(() => PluginService.refreshCatalog(c.url))}
                  >
                    <RefreshCw
                      className={
                        snapshot.checking && (!snapshot.checkingCatalog || snapshot.checkingCatalog === c.url)
                          ? 'motion-safe:animate-spin'
                          : undefined
                      }
                    />
                  </Button>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={busy}
                    aria-label={'移除 ' + label}
                    onClick={() => run(() => PluginService.catalog(c.url, c.ref, false))}
                  >
                    <Trash2 className="text-destructive" />
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <ErrorLine error={error} />
      <DialogFooter className="flex-wrap">
        <Button variant="ghost" onClick={() => show(null)} disabled={busy}>
          完成
        </Button>
      </DialogFooter>
    </>
  );
}
function Development({ ops, snapshot }: Props) {
  const [path, setPath] = useState('');
  const {
    handlers: { run, busy, confirm },
    show,
    check,
    error,
  } = ops;
  const sources = marketEntries(snapshot).filter((e) => e.installed && e.row.release.source.kind === 'development');
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-6 text-base leading-snug font-semibold wrap-anywhere">开发文件夹</DialogTitle>
        <DialogDescription className="text-muted-foreground text-[13px] leading-5 wrap-anywhere">
          首次加载默认授予声明的权限并信任 React 界面和 Worker。文件更改后自动重载，已撤销的权限和信任不会恢复。
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        {sources.map((entry) => (
          <div key={entry.pluginKey} className="flex min-w-0 items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded-md bg-(--work-field) px-2 py-1.5 font-mono text-xs">
              {entry.row.release.source.path}
            </code>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={'移除 ' + entry.name}
              disabled={busy}
              onClick={() => confirm(entry, 'uninstall')}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        <form
          className="flex min-w-0 items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(async (operation) => {
              const folder = path.trim() || (await PluginService.chooseFolder());
              if (folder) {
                setPath(folder);
                await check(operation, source('development', '', '', folder));
              }
            });
          }}
        >
          <Input
            value={path}
            className="h-8 min-w-0 font-mono text-xs"
            aria-label="开发文件夹路径"
            placeholder="插件文件夹路径"
            onChange={(e) => setPath(e.target.value)}
          />
          <Button size="sm" variant="outline" disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : <Plus />}添加
          </Button>
        </form>
      </div>
      <ErrorLine error={error} />
      <DialogFooter className="flex-wrap">
        {snapshot.sdkFile && (
          <Button variant="ghost-muted" size="sm" className="mr-auto" disabled={busy} onClick={() => show('sdk')}>
            <FileArchive />
            插件开发公共包…
          </Button>
        )}
        <Button variant="ghost" disabled={busy} onClick={() => show(null)}>
          完成
        </Button>
      </DialogFooter>
    </>
  );
}
export function MarketDialogs({ ops, snapshot }: Props) {
  const {
    mode,
    error,
    target,
    handlers: { busy },
    show,
  } = ops;
  const decision = mode === 'uninstall' || mode === 'rollback';
  const close = () => {
    if (!busy) show(null);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className={cn(
          'plugin-security-chrome text-foreground max-w-xl gap-4 wrap-anywhere [&>*]:min-w-0 [&>*]:shrink-0',
          decision && 'max-w-[420px]',
        )}
        showClose={!busy}
      >
        {mode === 'sources' ? (
          <Sources ops={ops} snapshot={snapshot} />
        ) : mode === 'development' ? (
          <Development ops={ops} snapshot={snapshot} />
        ) : mode === 'sdk' ? (
          <PluginSDKDialog ops={ops} snapshot={snapshot} />
        ) : mode === 'git' || mode === 'local-path' ? (
          <InstallFrom ops={ops} />
        ) : decision && target ? (
          <>
            <DialogHeader>
              <DialogTitle className="pr-6 text-base leading-snug font-semibold wrap-anywhere">
                {mode === 'rollback' ? '回滚' : '移除'} {target.name}？
              </DialogTitle>
              <DialogDescription className="text-muted-foreground text-[13px] leading-5 wrap-anywhere">
                {mode === 'rollback'
                  ? '恢复到版本 ' + target.installed?.previous?.manifest.version + '。已撤销的权限和信任不会恢复。'
                  : '移除安装、设置和授权，并清理本机应用测试数据。保留私有存储（如便签）和工作日志。独立自动化仍可运行，依赖此插件的任务将无法执行。'}
              </DialogDescription>
            </DialogHeader>
            <ErrorLine error={error} />
            <DialogFooter className="flex-wrap">
              <Button variant="ghost" size="sm" onClick={close} disabled={busy}>
                取消
              </Button>
              <Button size="sm" variant={mode === 'uninstall' ? 'destructive' : 'default'} disabled={busy} onClick={ops.manage}>
                {busy && <Loader2 className="animate-spin" />}
                {mode === 'uninstall' ? '移除' : '回滚'}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
