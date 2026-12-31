import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { PluginRef } from '../../../mygo';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { callPanel } from './panel-host';

type Choices = { projects: { id: string; name: string; path: string }[]; selected: string[] };
type Picker = Choices & { name: string; finish: (ids?: string[]) => void };

export function useProjectLinks(visible: boolean) {
  const [picker, setPicker] = useState<Picker | null>(null);
  const pending = useRef<Picker | null>(null);
  const active = useRef(visible);
  useLayoutEffect(() => {
    active.current = visible;
    const hide = () => {
      if (!visible || document.hidden) pending.current?.finish();
    };
    hide();
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [visible]);
  const chooseProjects = useCallback(
    async (name: string, ref: PluginRef, surface: string, nonce: string, signal: AbortSignal) => {
      const invoke = (params: unknown) => callPanel(ref, surface, nonce, 'work.projectLinks', params, signal);
      const choices = (await invoke({})) as Choices;
      if (pending.current || signal.aborted || !active.current || document.hidden) return { changed: false };
      const selected = await new Promise<string[] | undefined>((resolve) => {
        const cancel = () => next.finish();
        const timer = window.setTimeout(cancel, 270000);
        const next: Picker = {
          ...choices,
          name,
          finish(ids) {
            if (pending.current !== next) return;
            pending.current = null;
            setPicker(null);
            clearTimeout(timer);
            signal.removeEventListener('abort', cancel);
            resolve(ids);
          },
        };
        pending.current = next;
        signal.addEventListener('abort', cancel, { once: true });
        setPicker(next);
      });
      if (!selected || signal.aborted || !active.current || document.hidden) return { changed: false };
      const saved = (await invoke({ before: choices.selected, selected })) as { changed: boolean };
      return { changed: saved.changed === true };
    },
    [],
  );
  return { chooseProjects, projectDialog: visible && picker ? <ProjectLinks {...picker} /> : null };
}

function ProjectLinks({ name, projects, selected, finish }: Picker) {
  const [ids, setIds] = useState(() => projects.filter((p) => selected.includes(p.id)).map((p) => p.id));
  const [query, search] = useState('');
  const needle = query.trim().toLowerCase();
  const rows = projects.filter((p) => (p.name + ' ' + p.path).toLowerCase().includes(needle));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finish();
      }}
    >
      <DialogContent className="plugin-security-chrome max-w-lg gap-3" data-plugin-project-links="">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold">关联项目</DialogTitle>
          <DialogDescription className="text-muted-foreground text-sm leading-5">
            允许「{name}」的原生 Worker 获取所选项目的本机目录并读取文件。取消勾选并保存即可解除关联。
          </DialogDescription>
        </DialogHeader>
        {projects.length > 5 && (
          <Input placeholder="搜索项目名称或路径" aria-label="查找项目" value={query} onChange={(e) => search(e.target.value)} />
        )}
        <div className="scrollbar-sleek max-h-[46vh] space-y-1 overflow-y-auto">
          {!rows.length && (
            <p className="text-muted-foreground p-3 text-sm">
              {projects.length ? '没有匹配的项目' : '请先在 Work 中添加本机项目'}
            </p>
          )}
          {rows.map((p) => (
            <Label key={p.id} className="hover:bg-accent flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-2">
              <Checkbox
                aria-label={p.name}
                checked={ids.includes(p.id)}
                onCheckedChange={(v) => setIds((prev) => (v === true ? [...prev, p.id] : prev.filter((i) => i !== p.id)))}
              />
              <span className="grid min-w-0 flex-1 gap-1">
                <span className="truncate text-sm">{p.name}</span>
                <span className="text-muted-foreground text-xs font-normal break-all">{p.path}</span>
              </span>
            </Label>
          ))}
        </div>
        <DialogFooter>
          <span className="text-muted-foreground mr-auto text-xs">已选 {ids.length} 个项目</span>
          <Button variant="outline" size="sm" onClick={() => finish()}>
            取消
          </Button>
          <Button size="sm" onClick={() => finish(ids)}>
            保存关联
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
