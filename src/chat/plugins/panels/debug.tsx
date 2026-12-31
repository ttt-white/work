import { useEffect, useState } from 'react';
import { PluginService, type PluginSnapshot, type PluginInstall } from '@/mygo';
import { Button } from '../../ui/button';
import { SelectField } from '../../ui/select';
import { useScopedRead } from '../../shared/lib/use-scoped-read';
import { featureEnabled, featureItems, hasGrant, isRead, pluginKinds, pluginRef } from '../model';
import { PanelView } from '../panel';
import { subscribeDebug, diagnosticReport, type DebugEntry } from './debug-events';

export default function Debug({ snapshot, install }: { snapshot: PluginSnapshot; install: PluginInstall }) {
  const { manifest: m, source } = install.current;
  const scope = pluginRef(snapshot, m);
  const key = JSON.stringify(scope);
  const [events, record] = useState<DebugEntry[]>([]);
  const [theme, choose] = useState('light');
  const [panel, select] = useState('');
  const [tick, refresh] = useState(0);
  const [message, report] = useState('');
  const [busy, lock] = useState(false);
  const [read] = useState(() => (signal: AbortSignal) => PluginService.diagnostics.with({ signal })(JSON.parse(key), false));
  const { value, error, loading } = useScopedRead(true, read, tick);
  useEffect(() => subscribeDebug(key, (e) => record((old) => [...old.slice(-99), e])), [key]);
  const panels = featureItems(m)
    .filter(({ kind, item }) => install.enabled && item.kind === 'panels' && featureEnabled(install, kind, item.id))
    .map(({ kind, item, title }) => ({ value: kind + '/' + item.id, label: title + ' · ' + pluginKinds[kind], item, kind }));
  const preview = panels.find((p) => p.value === panel);
  const logs = snapshot.logs.filter((l) => l.key === m.key).slice(-30);
  const issues = [...new Set([...m.problems, ...(value?.problems ?? [])])];
  async function action(fn: () => Promise<string>) {
    lock(true);
    try {
      report(await fn());
    } catch (e) {
      report(String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <section className="bg-muted/40 mt-2 grid min-w-0 gap-2 rounded-lg p-3 text-xs" data-plugin-debug="">
      <p>
        {install.enabled ? '已启用' : '停用'} · Worker {install.running ? '运行中' : install.trusted ? '已信任' : '未信任'} ·
        仅在此页记录最近 100 条事件
      </p>
      {loading && <p>正在核对安装包…</p>}
      {error && <p role="alert">{error}</p>}
      {value && (
        <p>
          清单检查{issues.length ? '异常' : '通过'} · {value.elapsed} ms · 存储 {value.bytes} / {value.limit} B · {value.keys} 项
        </p>
      )}
      {issues.map((x) => (
        <p key={x}>{x}</p>
      ))}
      {install.updateError && <p role="alert">更新失败 · {install.updateError}</p>}
      {m.capabilities.map((c) => (
        <p key={c}>
          {c} ·{' '}
          {isRead(c)
            ? hasGrant(install, scope, c)
              ? '项目已授权'
              : '项目未授权'
            : c === 'worklog:manage'
              ? install.worklogSince
                ? '已授权'
                : '未授权'
              : c.endsWith(':own')
                ? '插件私有'
                : '按宿主规则检查'}
        </p>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button size="xs" variant="outline" disabled={loading} onClick={() => refresh((t) => t + 1)}>
          重新检查
        </Button>
        {source.kind === 'development' && (
          <Button
            size="xs"
            disabled={busy || !install.enabled}
            onClick={() =>
              void action(async () => {
                await PluginService.diagnostics(scope, true);
                refresh((t) => t + 1);
                return '已重新检查开发目录，内容变化时自动重载，保留已撤销的权限';
              })
            }
          >
            重载开发目录
          </Button>
        )}
        <Button
          size="xs"
          variant="outline"
          disabled={busy || !value}
          onClick={() =>
            void action(async () => {
              await navigator.clipboard.writeText(diagnosticReport(events, value!.bytes, issues.length, install.running));
              return '已复制脱敏 JSON';
            })
          }
        >
          复制脱敏报告
        </Button>
      </div>
      {message && <p role="status">{message}</p>}
      {panels.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <SelectField
            label="独立预览"
            className="w-auto"
            value={preview?.value ?? ''}
            options={[{ label: '关闭预览', value: '' }, ...panels]}
            change={select}
          />
          <SelectField
            label="预览主题"
            className="w-auto"
            value={theme}
            options={{ light: '浅色', dark: '深色' }}
            change={choose}
          />
        </div>
      )}
      {preview && (
        <div className="flex h-80 min-w-0 overflow-hidden rounded-lg border">
          <PanelView
            key={panel + theme + tick}
            scope={scope}
            extension={{ manifest: m, item: preview.item }}
            page={preview.kind === 'leftSidebar'}
            previewTheme={theme}
          />
        </div>
      )}
      <div className="max-h-48 overflow-auto break-all">
        <p>事件与宿主调用</p>
        {events.length === 0
          ? '等待插件活动'
          : events
              .slice()
              .reverse()
              .map((e, i) => (
                <p key={i}>
                  {new Date(e.at).toLocaleTimeString()} · {e.kind} · {e.name} · {e.ms} ms
                </p>
              ))}
        <p>运行日志（不导出）</p>
        {logs.length ? logs.map((l, i) => <p key={i}>{l.message.slice(0, 512)}</p>) : '暂无日志'}
      </div>
    </section>
  );
}
