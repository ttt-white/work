import { useEffect, useState } from 'react';
import { AppService } from '@/mygo';
import { useShell } from '../../../store';
import { recovery, recoveryEvent, recoveryScope, scopeParts, type RecoveryRow } from '../lib/recovery-drafts';
import { Button } from '../../../ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../../../ui/dialog';
import { Input } from '../../../ui/input';
import { SelectField } from '../../../ui/select';
import { diffLines } from 'diff';

const names = { file: '编辑文件', commit: '提交信息', chat: '聊天', plugin: '插件设置' };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const label = (r: RecoveryRow) => names[r.kind] + ' · ' + (r.kind === 'chat' ? r.agent || '新会话' : r.object);
function load() {
  try {
    return { rows: recovery.list(), size: recovery.size(), error: '' };
  } catch (e) {
    return { rows: [], size: 0, error: message(e) };
  }
}
export default function RecoveryCenter({ close }: { close: () => void }) {
  const { shell, actions } = useShell();
  const [state, set] = useState(load);
  const [query, search] = useState('');
  const [revision, pick] = useState('');
  const [busy, working] = useState(false);
  const [error, report] = useState('');
  const [disk, compare] = useState<string>();
  const [copy, name] = useState('');
  const [deleting, ask] = useState(false);
  const scope = recoveryScope(shell.workspace);
  const row = state.rows.find((r) => r.revision === revision);
  const policy = recovery.policy();
  const refresh = () => set(load());
  useEffect(() => {
    window.addEventListener(recoveryEvent, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(recoveryEvent, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  async function run(task: () => void | Promise<void>) {
    if (busy) return;
    working(true);
    report('');
    try {
      await task();
      refresh();
    } catch (e) {
      report(message(e));
    } finally {
      working(false);
    }
  }
  function select(r?: RecoveryRow) {
    pick(r?.revision ?? '');
    ask(false);
    compare(undefined);
    report('');
    name(r?.kind === 'file' ? r.object + '.recovered' : '');
  }
  const rows = state.rows.filter((r) =>
    [label(r), r.text, r.path, r.branch].some((v) => v.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const target = row && scopeParts(row.scope);
  const local = scope === row?.scope;
  const peer =
    row &&
    state.rows.find(
      (r) => r.revision !== row.revision && r.scope === row.scope && r.object === row.object && r.kind === row.kind,
    );
  const before = disk ?? peer?.text ?? row?.base ?? '';
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent className="max-h-[85dvh] max-w-3xl overflow-y-auto text-sm">
        <DialogHeader>
          <DialogTitle className="font-semibold">草稿与恢复</DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs">
            本机存储约 {(state.size / 1048576).toFixed(2)} MiB。聊天最多保留 30 份。切换到原项目及分支后可恢复。
          </DialogDescription>
        </DialogHeader>
        {state.error && (
          <p role="alert">
            {state.error}
            <Button onClick={refresh}>重试</Button>
          </p>
        )}
        {!row ? (
          <>
            <div className="flex flex-wrap gap-2">
              <Input
                className="min-w-36 flex-1"
                aria-label="搜索草稿"
                placeholder="搜索项目、分支、文件或内容"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              <SelectField
                className="w-auto"
                label="草稿容量"
                value={String(policy.limit)}
                options={[1, 2, 4, 8].map((n) => ({ value: String(n), label: n + ' MiB' }))}
                change={(v) => void run(() => recovery.configure({ ...policy, limit: Number(v) }))}
              />
              <SelectField
                className="w-auto"
                label="过期清理"
                value={String(policy.days)}
                options={{ 0: '手动清理', 7: '启动时清理 7 天前', 30: '启动时清理 30 天前', 90: '启动时清理 90 天前' }}
                change={(v) => void run(() => recovery.configure({ ...policy, days: Number(v) }))}
              />
            </div>
            <div className="scrollbar-sleek max-h-[54dvh] overflow-y-auto overscroll-contain">
              {rows.length === 0 && (
                <p className="text-muted-foreground py-8 text-center">{query ? '未找到匹配草稿' : '暂无可恢复的草稿'}</p>
              )}
              {rows.map((r) => (
                <Button
                  variant="plain"
                  type="button"
                  key={r.revision}
                  onClick={() => select(r)}
                  className="hover:bg-muted flex w-full flex-col items-stretch gap-1 rounded-lg border-b border-(--work-divider) p-3 text-left focus-visible:ring-inset"
                >
                  <span className="block truncate font-medium">{label(r)}</span>
                  <span className="text-muted-foreground block truncate text-xs">
                    {r.path} · {r.branch || '无分支'} · {r.when ? new Date(r.when).toLocaleString() : '旧版草稿'}
                  </span>
                  <span className="block truncate">{r.text.slice(0, 160) || '空白内容'}</span>
                </Button>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Button disabled={busy} variant="outline" size="sm" onClick={() => select()}>
                返回列表
              </Button>
              <span className="break-all">
                {label(row)} · {row.path} · {row.branch}
              </span>
            </div>
            {peer && (
              <p className="text-status-warning-text">
                同一对象有多个版本，均已保留。{disk === undefined ? '下方与另一份草稿比较。' : ''}
              </p>
            )}
            {disk !== undefined && <p>与磁盘内容比较</p>}
            <pre className="bg-muted max-h-[38dvh] min-h-20 shrink-0 overflow-auto rounded-md p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap select-text">
              {(
                diffLines(before, row.text, { timeout: 80, maxEditLength: 2000 }) ?? [
                  { value: row.text, added: false, removed: false },
                ]
              ).map((p, i) => (
                <span key={i} className={p.removed ? 'bg-destructive/15 line-through' : p.added ? 'bg-status-success/15' : ''}>
                  {p.value}
                </span>
              ))}
            </pre>
            {!local && (
              <p>
                请切换至对应工作区再恢复。
                {row.path && row.path !== shell.workspace.path && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      void run(async () => {
                        await actions.openProject(row.path);
                      })
                    }
                  >
                    打开原项目
                  </Button>
                )}
              </p>
            )}
            {local && target && row.kind === 'file' && (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const doc = await AppService.readRecoverySource({ workspace: target, identity: row.identity }, row.object);
                      compare(doc.content);
                      if (doc.content !== row.base || (row.version && row.version !== doc.version))
                        report('磁盘版本已变更，请恢复副本并保留原文件');
                    })
                  }
                >
                  比较磁盘版本
                </Button>
                <Input
                  className="min-w-32 flex-1"
                  aria-label="副本相对路径"
                  value={copy}
                  onChange={(e) => name(e.target.value)}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy || !copy || copy === row.object}
                  onClick={() =>
                    void run(async () => {
                      if (!recovery.read(revision)) throw new Error('草稿已变化');
                      await AppService.recoverEditorCopy({ workspace: target, identity: row.identity }, copy, row.text);
                      if (recoveryScope(shell.workspace) === scope) actions.openFile(copy);
                      close();
                    })
                  }
                >
                  恢复副本
                </Button>
              </div>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                size="sm"
                disabled={busy}
                variant="destructive"
                onClick={() =>
                  deleting
                    ? void run(() => {
                        recovery.remove(revision);
                        select();
                      })
                    : ask(true)
                }
              >
                {deleting ? '确认删除此草稿' : '删除草稿'}
              </Button>
              <Button size="sm" variant="outline" onClick={() => void run(() => navigator.clipboard.writeText(row.text))}>
                复制内容
              </Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={close}>
                保留当前
              </Button>
              <Button
                size="sm"
                disabled={busy || !local}
                onClick={() =>
                  void run(async () => {
                    if (row.kind === 'plugin') {
                      const [key] = JSON.parse(row.object);
                      const { selectSettingDraft } = await import('../../../plugins/market/plugin-setting');
                      selectSettingDraft(revision);
                      actions.openSettings('plugins', null, 'plugin-setting:' + key);
                    } else await actions.restoreSnapshot(revision);
                    close();
                  })
                }
              >
                {busy ? '处理中…' : '恢复草稿'}
              </Button>
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="text-destructive break-all">
            {error}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
