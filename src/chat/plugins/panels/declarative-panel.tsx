import type { DeclarativeView, DeclarativeChatView, DeclarativeDataView, JSONValue } from '../../../../packages/plugin-sdk/src/sdk';
import { retryableLazy } from '../../shared/components/retryable-lazy';
import { CheckSquare, LayoutDashboard, ListChecks, NotebookPen, Plus, Save, Settings2, Trash2 } from 'lucide-react';
import { memo, useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import { PluginService } from '../../../mygo';
import { cn } from '@/lib/class-names';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { PanelLoading } from '../../ui/panel-loading';
import { Switch } from '../../ui/switch';
import { Textarea } from '../../ui/textarea';
import { pluginError } from '../client';
import { listLimit, readContent, readDraft, type Content, type Row, type Values } from './declarative';
import { panelAsset } from './page-assets';
import { usePageRetention, usePageScroll } from './page-lifecycle';
import { callPanel, subscribePanel, usePanelEvents } from './panel-host';
import type { PanelRenderProps as Props } from './panel-loader';
import { maxPageState } from './page-memory';
const DeclarativeChat = retryableLazy<Props & { view: DeclarativeChatView }>('插件对话区', () => import('../chat/declarative-chat'));
type Document = {
  view: DeclarativeDataView;
  data: Content;
  saved: string;
  input: string;
  write: (data: Content) => Promise<void>;
};
const icons = { note: NotebookPen, list: ListChecks, form: Settings2, dashboard: LayoutDashboard };
const saveLabels = { note: '保存笔记', list: '保存清单', form: '保存表单', dashboard: '' };

// The plugin supplies data only. The host owns all controls, events and storage calls.
function DeclarativeDataPanel({
  scope,
  extension,
  page,
  lifecycle,
  previewTheme,
  view: definition,
}: Props & { view: DeclarativeDataView }) {
  const [doc, update] = useState<Document>();
  const [error, fail] = useState('');
  const [readFailed, blockSave] = useState(false);
  const [attempt, retry] = useState(0);
  const [saving, setSaving] = useState(false);
  const visible = usePageRetention(lifecycle, !!doc);
  const memory = useEffectEvent(() => lifecycle?.state);
  const { project, identity, epoch, key, hash } = scope;
  const id = extension.item.id;
  const surface = page ? 'leftSidebar' : 'panels';
  const refresh = useRef<((field: string) => void) | null>(null);
  const emit = usePanelEvents(visible, (event, payload) => {
    if (event === 'storage.changed') refresh.current?.((payload as { key: string }).key);
  });
  useEffect(() => {
    const current = { project, identity, epoch, key, hash };
    const instance = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    const ctrl = new AbortController();
    const { signal } = ctrl;
    let off: (() => void) | undefined;
    const detach = () => void PluginService.detachFrame(instance).catch(() => {});
    const stop = () => {
      if (signal.aborted) return;
      clearTimeout(timer);
      ctrl.abort();
      off?.();
      refresh.current = null;
      detach();
    };
    const timer = window.setTimeout(() => {
      stop();
      fail('声明式界面加载超时');
    }, 15000);
    async function connect() {
      const view = definition;
      const methods = await PluginService.methods.with({ signal })(current, surface, id, instance);
      if (signal.aborted) {
        detach();
        return;
      }
      // Go validates and re-encodes this exact entry from the verified install.
      if (
        !Object.hasOwn(icons, view.view) ||
        !methods.includes('storage.get') ||
        (view.view !== 'dashboard' && !methods.includes('storage.set'))
      )
        throw new Error('声明式界面或存储权限无效');
      let sequence = 0;
      async function write(data: Content) {
        // Ignore a read started before the write, but keep later change events.
        const before = sequence;
        await callPanel(current, surface, instance, 'storage.set', { key: view.field, value: data }, signal);
        if (sequence === before) sequence++;
      }
      async function load() {
        const turn = ++sequence;
        try {
          const reply = (await callPanel(current, surface, instance, 'storage.get', { key: view.field }, signal)) as {
            value: JSONValue;
          };
          if (signal.aborted || turn !== sequence) return;
          const data = readContent(view, reply.value);
          const saved = JSON.stringify(data);
          const draft = readDraft(view, memory()?.get() ?? null);
          clearTimeout(timer);
          update((previous) => {
            if (!previous) return { view, data: draft?.data ?? data, input: draft?.input ?? '', saved, write };
            return { ...previous, saved, data: previous.saved === JSON.stringify(previous.data) ? data : previous.data, write };
          });
          blockSave(false);
          fail('');
        } catch (cause) {
          if (turn === sequence && !signal.aborted) {
            clearTimeout(timer);
            blockSave(true);
            fail(pluginError(cause));
          }
        }
      }
      refresh.current = (field) => {
        if (field === view.field) void load();
      };
      off = subscribePanel(current, id, instance, emit);
      await load();
    }
    void connect().catch((cause) => {
      if (!signal.aborted) {
        stop();
        fail(pluginError(cause));
      }
    });
    return stop;
  }, [project, identity, epoch, key, hash, id, surface, emit, attempt, definition]);
  const serialized = useMemo(() => JSON.stringify(doc?.data), [doc?.data]);
  const summary = useMemo(() => {
    const data = doc?.data;
    if (typeof data === 'string') return Array.from(data).length + ' 字';
    if (Array.isArray(data)) return data.filter((row) => row.done).length + ' / ' + data.length + ' 已完成';
    return '';
  }, [doc?.data]);
  const dirty = !!doc && serialized !== doc.saved;
  const change = useCallback(
    (data: Content, input?: string) => update((old) => old && { ...old, data, input: input ?? old.input }),
    [],
  );
  const keepDraft = !!lifecycle && !!doc;
  const draft = useMemo(() => {
    if (!keepDraft || (!dirty && !doc.input)) return 'null';
    return JSON.stringify({ data: dirty ? doc.data : undefined, input: doc.input });
  }, [keepDraft, dirty, doc]);
  const oversize = draft.length > maxPageState;
  useEffect(() => {
    if (keepDraft) memory()?.setSerialized(oversize ? 'null' : draft);
  }, [keepDraft, draft, oversize]);
  const area = useRef<HTMLDivElement>(null);
  usePageScroll(area, lifecycle, !!doc);
  async function save() {
    if (!doc || !visible || !dirty || saving || readFailed || doc.view.view === 'dashboard') return;
    setSaving(true);
    fail('');
    try {
      await doc.write(doc.data);
      update((previous) => previous && { ...previous, saved: JSON.stringify(doc.data) });
    } catch (cause) {
      fail(pluginError(cause));
    } finally {
      setSaving(false);
    }
  }
  function onRetry() {
    if (!doc) {
      fail('');
      retry((n) => n + 1);
      return;
    }
    if (readFailed) refresh.current?.(doc.view.field);
    else void save();
  }
  const problem = error && (
    <div role="alert" className="text-destructive flex items-center justify-between gap-2 text-sm wrap-anywhere">
      <span>{error}</span>
      <Button variant="outline" size="sm" onClick={onRetry}>
        重试
      </Button>
    </div>
  );
  if (!doc) return problem ? <div className="m-auto p-4">{problem}</div> : <PanelLoading label={extension.item.title} />;
  const { view, data, input } = doc;
  const Icon = icons[view.view];
  return (
    <div
      ref={area}
      data-plugin-renderer="declarative"
      data-plugin-surface={surface}
      className={cn(
        'scrollbar-sleek @container min-h-0 flex-1 overflow-auto overscroll-contain',
        previewTheme && 'bg-background text-foreground',
        previewTheme,
        previewTheme === 'dark' ? 'scheme-dark' : previewTheme === 'light' ? 'scheme-light' : undefined,
      )}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          void save();
        }
      }}
    >
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-5 @lg:px-8 @lg:py-8">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b pb-4">
          <h2 className="flex min-w-0 items-center gap-2 text-base font-semibold wrap-anywhere @lg:text-xl">
            <Icon aria-hidden className="size-5 shrink-0" />
            {view.title}
          </h2>
          {view.view !== 'dashboard' && (
            <Button size="sm" disabled={!dirty || saving || readFailed} onClick={() => void save()}>
              <Save data-icon="inline-start" />
              {saving ? '保存中…' : saveLabels[view.view]}
            </Button>
          )}
        </header>
        {problem}
        <Fields view={view} data={data} input={input} change={change} />
        {view.view !== 'dashboard' && (
          <footer className="text-muted-foreground flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>{summary}</span>
            <span role="status">
              {readFailed
                ? '读取失败，草稿已保留'
                : oversize
                  ? '草稿较大，请及时保存'
                  : saving
                    ? '正在保存…'
                    : dirty
                      ? '尚未保存'
                      : input.trim()
                        ? '新事项待添加'
                        : '已与本机存储同步'}
            </span>
          </footer>
        )}
      </div>
    </div>
  );
}

type Change = (value: Content, input?: string) => void;
const Fields = memo(function Fields({
  view,
  data,
  input,
  change,
}: {
  view: DeclarativeDataView;
  data: Content;
  input: string;
  change: Change;
}) {
  const prefix = useId();
  if (view.view === 'note')
    return (
      <Textarea
        rows={16}
        maxLength={20000}
        aria-label="笔记正文"
        placeholder={view.placeholder}
        value={data as string}
        className="resize-y leading-7"
        onChange={(e) => change(e.target.value)}
      />
    );
  if (view.view === 'list') {
    const rows = data as Row[];
    const full = rows.length >= listLimit;
    return (
      <div className="flex flex-col gap-3">
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!full && input.trim()) change([...rows, { text: input.trim(), done: false }], '');
          }}
        >
          <Input
            aria-label="新事项"
            placeholder={full ? '清单已满' : (view.placeholder ?? '添加事项')}
            disabled={full}
            value={input}
            maxLength={400}
            onChange={(e) => change(rows, e.target.value)}
          />
          <Button type="submit" size="sm" variant="outline" disabled={full || !input.trim()}>
            <Plus data-icon="inline-start" />
            添加
          </Button>
        </form>
        {!rows.length && (
          <p className="text-muted-foreground flex items-center justify-center gap-2 py-8 text-sm">
            <CheckSquare aria-hidden className="size-4" />
            暂无事项
          </p>
        )}
        <Checklist rows={rows} change={change} />
      </div>
    );
  }
  const values = data as Values;
  if (view.view === 'dashboard')
    return (
      <dl className="grid grid-cols-1 gap-3 @sm:grid-cols-2 @xl:grid-cols-3">
        {view.fields.map(({ id, label }) => {
          const value = values[id];
          return (
            <div key={id} className="bg-card flex flex-col gap-2 rounded-lg border p-4 wrap-anywhere">
              <dt className="text-muted-foreground text-xs">{label}</dt>
              <dd className="text-xl font-semibold tabular-nums">
                {typeof value === 'boolean' ? (value ? '是' : '否') : (value ?? '—')}
              </dd>
            </div>
          );
        })}
      </dl>
    );
  return (
    <div className="flex flex-col gap-4">
      {view.fields.map(({ id, label, type }) => {
        const set = (next: string | boolean) => change({ ...values, [id]: next });
        const props = {
          id: prefix + id,
          value: String(values[id] ?? ''),
          onChange: (e: { target: { value: string } }) => set(e.target.value),
        };
        return (
          <div key={id} className={cn('flex gap-2', type === 'switch' ? 'items-center justify-between' : 'flex-col')}>
            <Label htmlFor={prefix + id} className="wrap-anywhere">
              {label}
            </Label>
            {type === 'switch' ? (
              <Switch id={prefix + id} checked={values[id] === true} onCheckedChange={set} />
            ) : type === 'text' ? (
              <Input {...props} maxLength={1024} />
            ) : (
              <Textarea {...props} rows={4} maxLength={20000} />
            )}
          </div>
        );
      })}
    </div>
  );
});

// Typing a new task should not re-render up to 200 existing checkboxes.
const Checklist = memo(function Checklist({ rows, change }: { rows: Row[]; change: Change }) {
  const prefix = useId();
  return (
    <ul className="divide-y">
      {rows.map(({ text, done }, index) => (
        <li key={index} className="flex items-center gap-2 py-2">
          <Checkbox
            id={prefix + index}
            checked={done}
            onCheckedChange={(checked) => change(rows.map((r, i) => (index === i ? { ...r, done: checked === true } : r)))}
          />
          <Label
            htmlFor={prefix + index}
            className={cn('min-w-0 flex-1 wrap-anywhere', done && 'text-muted-foreground line-through')}
          >
            {text}
          </Label>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={'移除 ' + text}
            onClick={() => change(rows.filter((_, i) => i !== index))}
          >
            <Trash2 />
          </Button>
        </li>
      ))}
    </ul>
  );
});

export default function DeclarativePanel(props: Props) {
  const [view, setView] = useState<DeclarativeView>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const surface = props.page ? 'leftSidebar' : 'panels';
  useEffect(() => {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      ctrl.abort();
      setError('声明式界面加载超时');
    }, 15000);
    void panelAsset(props.scope, surface, props.extension.item.id, ctrl.signal)
      .then((raw) => {
        if (!ctrl.signal.aborted) setView(JSON.parse(raw));
      })
      .catch((cause) => {
        if (!ctrl.signal.aborted) setError(pluginError(cause));
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [
    props.scope.project,
    props.scope.identity,
    props.scope.epoch,
    props.scope.key,
    props.scope.hash,
    surface,
    props.extension.item.id,
    attempt,
  ]);
  if (error)
    return (
      <div role="alert" className="p-4 text-sm">
        {error}
        <Button
          onClick={() => {
            setError('');
            setAttempt((n) => n + 1);
          }}
        >
          重试
        </Button>
      </div>
    );
  if (!view) return <PanelLoading label={props.extension.item.title} />;
  return view.view === 'chat' ? (
    <DeclarativeChat key={JSON.stringify([props.scope, surface, props.extension.item.id])} {...props} view={view} />
  ) : (
    <DeclarativeDataPanel {...props} view={view} />
  );
}
