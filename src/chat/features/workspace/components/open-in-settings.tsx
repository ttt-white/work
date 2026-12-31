import { Input } from '@/chat/ui/input';
import { useState, useRef } from 'react';
import { AppWindow, Check, ChevronDown, Pencil, Trash2, Upload } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AppService, type OpenInApplication } from '@/mygo';
import { Button } from '@/chat/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuTrigger,
  DropdownMenuSeparator,
  DropdownMenuItem,
} from '@/chat/ui/dropdown-menu';
import { applicationPresets as presets, iconFormats, readApplicationIcon } from '@/chat/features/workspace/lib/open-in-applications';
import { ApplicationIcon, applicationSymbols } from './open-in-icon';

import { useApplications } from './workspace-open-in';
import { RadioGroup, RadioGroupItem } from '@/chat/ui/radio-group';

export function OpenInSettings() {
  const { apps, error } = useApplications();
  return (
    <section
      className="border-border bg-background flex scroll-m-4 flex-col gap-3 rounded-xl border p-4"
      id="general-open-in-apps"
      tabIndex={-1}
    >
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : apps ? (
        <ApplicationList initial={apps} />
      ) : null}
    </section>
  );
}
function ApplicationList({ initial }: { initial: OpenInApplication[] }) {
  const [draft, renderDraft] = useState(initial);
  // An upload may finish after another field was edited or another row was removed.
  const currentDraft = useRef(initial);
  const setDraft = (next: OpenInApplication[]) => {
    currentDraft.current = next;
    renderDraft(next);
  };
  const [editing, setEditing] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const latest = useRef(initial);
  const confirmed = useRef(initial);
  const pending = useRef(Promise.resolve());
  const focus = useRef('');
  const commit = (next: OpenInApplication[]) => {
    const saved = next.flatMap((row) => {
      if (row.command.trim() && row.label.trim()) return [{ ...row, label: row.label.trim(), command: row.command.trim() }];
      return latest.current.filter((item) => item.id === row.id);
    });
    if (JSON.stringify(saved) === JSON.stringify(latest.current)) return;
    latest.current = saved;
    if (!isMyGo()) return;
    pending.current = pending.current.then(async () => {
      try {
        confirmed.current = await AppService.setOpenInApplications(saved);
        if (latest.current === saved) setError('');
      } catch (e) {
        if (latest.current !== saved) return;
        latest.current = confirmed.current;
        setError(e instanceof Error ? e.message : '无法保存打开方式设置');
      }
    });
  };
  const change = (next: OpenInApplication[]) => {
    setDraft(next);
    commit(next);
  };
  const changeIcon = (id: string, icon: string) => {
    change(
      currentDraft.current.map((app) => {
        if (app.id !== id) return app;
        const updated = { ...app };
        if (icon) updated.icon = icon;
        else delete updated.icon;
        return updated;
      }),
    );
  };
  const toggle = (id: string) =>
    setEditing((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const add = (preset?: (typeof presets)[number]) => {
    if (draft.length >= 8) return;
    const id = preset && !draft.some((r) => r.id === preset.id) ? preset.id : crypto.randomUUID();
    const next = [...draft, { id, label: preset?.label ?? '', command: preset?.command ?? '' }];
    if (preset) change(next);
    else {
      focus.current = id;
      setDraft(next);
      toggle(id);
    }
  };
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 grow basis-40 flex-col gap-1">
          <h3 className="text-sm font-medium">在应用程序中打开</h3>
          <p className="text-muted-foreground text-xs">选择文件和工作区“打开于”菜单中的应用。</p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline" disabled={draft.length >= 8}>
              添加应用程序
              <ChevronDown data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-64"
            align="end"
            onCloseAutoFocus={(event) => {
              if (!focus.current) return;
              event.preventDefault();
              document.getElementById('app-label-' + focus.current)?.focus();
              focus.current = '';
            }}
          >
            <DropdownMenuGroup>
              {presets.map((p) => {
                const added = draft.some((row) => row.command.trim().toLowerCase() === p.command);
                return (
                  <DropdownMenuItem key={p.id} disabled={added} onSelect={() => add(p)}>
                    <ApplicationIcon command={p.command} />
                    {p.label}
                    {added ? (
                      <span className="text-muted-foreground ml-auto flex items-center gap-1 text-xs">
                        <Check className="size-3" />
                        已添加
                      </span>
                    ) : null}
                  </DropdownMenuItem>
                );
              })}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => add()}>
                <AppWindow className="size-3.5" />
                定制应用程序
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {draft.map((row) => {
        const edit = editing.has(row.id);
        const input = (field: 'label' | 'command', label: string) => (
          <label className="flex min-w-0 flex-col gap-1 text-xs">
            {label}
            <Input
              surface="plain"
              id={'app-' + field + '-' + row.id}
              aria-label={label}
              className="border-input bg-background focus-visible:ring-ring block h-8 w-full rounded-md border px-2 text-xs outline-none focus-visible:ring-1"
              value={row[field]}
              placeholder={field === 'label' ? '应用名称' : 'cursor'}
              spellCheck={false}
              onChange={(event) =>
                setDraft(draft.map((item) => (item.id === row.id ? { ...item, [field]: event.target.value } : item)))
              }
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
            />
            {field === 'command' ? (
              <span className="text-muted-foreground block text-[11px]">可填写命令或可执行文件的绝对路径。</span>
            ) : null}
          </label>
        );
        return (
          <div key={row.id} className="border-border rounded-lg border p-3">
            <div className="flex items-center gap-2">
              <ApplicationIcon {...row} size={16} />
              <div className="min-w-0 flex-1 text-xs">
                <p className="truncate font-medium">{row.label || '新应用程序'}</p>
                <p className="text-muted-foreground truncate font-mono">{row.command || '设置命令'}</p>
              </div>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={edit ? '折叠应用程序详细信息' : '编辑应用程序'}
                aria-expanded={edit}
                onClick={() => toggle(row.id)}
              >
                <Pencil className="size-3.5" />
              </Button>
              <Button
                variant="ghost-muted"
                size="icon-xs"
                className="hover:text-destructive"
                aria-label="删除应用程序"
                onClick={() => change(draft.filter((item) => item.id !== row.id))}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
            {edit ? (
              <div className="mt-3 flex flex-col gap-3">
                <div
                  className="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-3"
                  onBlur={(event) => {
                    if (event.currentTarget.contains(event.relatedTarget)) return;
                    commit(currentDraft.current);
                    setError(
                      !row.label.trim()
                        ? '请输入菜单标签以保存此应用。'
                        : !row.command.trim()
                          ? '请输入终端命令以保存此应用。'
                          : '',
                    );
                  }}
                >
                  {input('label', '菜单标签')}
                  {input('command', '终端命令')}
                </div>
                <ApplicationIconPicker app={row} onChange={(icon) => changeIcon(row.id, icon)} />
              </div>
            ) : null}
          </div>
        );
      })}
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </>
  );
}

function ApplicationIconPicker({ app, onChange }: { app: OpenInApplication; onChange: (icon: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const uploaded = app.icon?.startsWith('data:image/png;base64,');
  const upload = async (file: File) => {
    setPending(true);
    setError('');
    try {
      const icon = await readApplicationIcon(file);
      if (input.current) onChange(icon);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法上传图标');
    } finally {
      setPending(false);
    }
  };
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1.5 text-xs">应用图标</legend>
      <div className="flex flex-wrap items-center gap-2">
        <RadioGroup
          aria-label="应用图标"
          layout="inline"
          className="gap-1"
          disabled={pending}
          value={uploaded ? 'uploaded' : app.icon || 'auto'}
          onValueChange={(id) => {
            setError('');
            onChange(id === 'auto' ? '' : id);
          }}
        >
          <RadioGroupItem variant="pill" className="h-8 rounded-md" value="auto">
            自动
          </RadioGroupItem>
          {[...presets, ...applicationSymbols].map(({ id, label }) => (
            <RadioGroupItem
              key={id}
              variant="pill"
              className="size-8 justify-center rounded-md px-0"
              value={id}
              aria-label={label}
              title={label}
            >
              <ApplicationIcon command="" icon={id} size={18} />
            </RadioGroupItem>
          ))}
          {uploaded && (
            <RadioGroupItem
              variant="pill"
              className="size-8 justify-center rounded-md px-0"
              aria-label="已上传的图标"
              value="uploaded"
            >
              <ApplicationIcon {...app} size={18} />
            </RadioGroupItem>
          )}
        </RadioGroup>
        <Input
          ref={input}
          surface="plain"
          type="file"
          className="hidden"
          aria-label="上传应用图标"
          accept={iconFormats.join(',')}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void upload(file);
          }}
        />
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => input.current?.click()}>
          <Upload data-icon="inline-start" />
          {uploaded ? '更换图片' : '上传图标'}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : (
        <p className="text-muted-foreground text-[11px]">支持 PNG、JPG、WebP、SVG 和 ICO，最大 2 MB。</p>
      )}
    </fieldset>
  );
}
