import { Input } from '@/chat/ui/input';
import { Textarea } from '@/chat/ui/textarea';
import { SelectField } from '@/chat/ui/select';
import { useContext, useState } from 'react';
import * as Dialog from '@/chat/ui/dialog-base';
import * as AlertDialog from '@/chat/ui/alert-dialog-base';
import { ChevronDown, X } from 'lucide-react';
import { cn } from '@/lib/class-names';
import { AGENT_NAMES, AGENT_ORDER } from '@/chat/data';
import { useShell } from '@/chat/store';
import { quickCommandSize, unsafeTerminalInput } from '@/chat/features/composer/lib/quick-commands';
import { WorktreeCatalogContext, type WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import type { AgentId, QuickCommand } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { Switch } from '@/chat/ui/switch';

export type QuickCommandEdit = { action: 'add' } | { action: 'edit' | 'delete'; item: QuickCommand };
export type EditorProps = { current: QuickCommandEdit; close: () => void; project: string; catalog?: WorktreeCatalog };
const modal =
  'work-dialog fixed left-1/2 top-1/2 z-[125] flex w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden';
const field =
  'border-input bg-background focus-visible:ring-ring/50 h-8 w-full min-w-0 rounded-md border px-2.5 text-form outline-none focus-visible:ring-2';
export default function QuickCommandDialog({ current, close, project, catalog }: EditorProps) {
  const { shell, actions } = useShell();
  const active = useContext(WorktreeCatalogContext);
  const previous = current.action === 'add' ? undefined : current.item;
  const [title, setTitle] = useState(previous?.title ?? '');
  const [action, setAction] = useState<QuickCommand['action']>(previous?.action ?? 'terminal-command');
  const [command, setCommand] = useState(previous?.action === 'terminal-command' ? previous.command : '');
  const [prompt, setPrompt] = useState(previous && previous.action !== 'terminal-command' ? previous.command : '');
  const [agent, setAgent] = useState(
    previous?.action === 'agent-prompt'
      ? previous.agent
      : shell.available.includes(shell.defaultAgent)
        ? shell.defaultAgent
        : (shell.available[0] ?? shell.defaultAgent),
  );
  const [appendEnter, setAppend] = useState(previous?.action === 'terminal-command' ? previous.appendEnter : true);
  const [repo, setRepo] = useState(previous?.scope === 'global' ? '' : (previous?.workspacePath ?? project));
  const [error, setError] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const projects = new Map<string, string>();
  for (const p of shell.workspace.recent) {
    const root = (catalog ?? active)?.byPath.get(p.path)?.repository ?? p;
    projects.set(root.path, root.name);
  }
  if (repo && !projects.has(repo)) projects.set(repo, repo);
  const terminal = action === 'terminal-command';
  const body = terminal ? command : prompt;
  const { used, max, unit } = quickCommandSize(action, body);
  const forbidden = terminal && unsafeTerminalInput(body);
  const invalid = used > max || forbidden;
  const save = () => {
    if (!title.trim()) return setError('请填写快捷命令名称。');
    if (!body.trim()) return setError(terminal ? '请填写终端命令。' : '请填写提示词。');
    if (invalid) return;
    const item: QuickCommand = {
      id: previous?.id ?? crypto.randomUUID(),
      title: title.trim(),
      command: body.trimEnd(),
      ...(repo ? { scope: 'workspace', workspacePath: repo } : { scope: 'global' }),
      ...(action === 'terminal-command' ? { action, appendEnter } : action === 'agent-prompt' ? { action, agent } : { action }),
    };
    if (actions.saveQuickCommand(item)) close();
    else setError('无法保存快捷命令，请检查可用存储空间和命令内容。');
  };
  if (current.action === 'delete')
    return (
      <AlertDialog.Root
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-[124] bg-black/35" />
          <AlertDialog.Content className={cn(modal, 'max-w-sm gap-3 p-4')}>
            <AlertDialog.Title className="text-sm font-semibold">删除快捷命令？</AlertDialog.Title>
            <AlertDialog.Description className="text-muted-foreground text-sm wrap-anywhere">
              将删除「{current.item.title}」，此操作无法撤销。
            </AlertDialog.Description>
            <div className="flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button size="sm" variant="outline">
                  取消
                </Button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <Button size="sm" variant="destructive" onClick={() => actions.deleteQuickCommand(current.item.id)}>
                  删除
                </Button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    );
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[124] bg-black/35" />
        <Dialog.Content
          className={cn(modal, 'max-h-[min(90dvh,52rem)] max-w-4xl')}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229 &&
              (event.metaKey || event.ctrlKey)
            ) {
              event.preventDefault();
              save();
            }
          }}
        >
          <div className="px-4 pt-4">
            <Dialog.Title className="text-base font-semibold">{previous ? '编辑' : '添加'}快捷命令</Dialog.Title>
            <Dialog.Description className="text-muted-foreground mt-1 text-sm">
              {terminal
                ? '从标签栏运行时，始终在新终端中执行此命令。'
                : action === 'draft'
                  ? '此提示词仅填入当前聊天的草稿。'
                  : '保存后可从标签栏菜单启动智能体并发送提示词。'}
            </Dialog.Description>
            <Dialog.Close asChild>
              <Button className="absolute top-3 right-3" size="icon-sm" variant="ghost" aria-label="关闭">
                <X />
              </Button>
            </Dialog.Close>
          </div>
          <form
            noValidate
            className="flex min-h-0 flex-col"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <div className="scrollbar-sleek flex min-h-0 flex-col gap-3 overflow-y-auto p-3">
              <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
                <label className="text-form flex flex-col gap-1 font-medium">
                  <span className="block">名称</span>
                  <Input
                    surface="plain"
                    autoFocus
                    required
                    maxLength={80}
                    className={field}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder="例如，运行测试"
                  />
                </label>
                {previous?.action !== 'draft' && (
                  <div className="flex flex-col gap-1">
                    <span className="text-sm font-medium">操作</span>
                    <div className="bg-muted grid h-8 w-[11.5rem] grid-cols-2 rounded-md p-1">
                      {(['terminal-command', 'agent-prompt'] as const).map((kind) => (
                        <Button
                          variant="plain"
                          type="button"
                          key={kind}
                          className={cn(
                            'rounded-sm px-2 text-xs font-medium',
                            action === kind ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground',
                          )}
                          aria-pressed={kind === action}
                          onClick={() => setAction(kind)}
                        >
                          {kind === 'terminal-command' ? '终端' : '智能体'}
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              {action === 'agent-prompt' && (
                <label className="text-form flex flex-col gap-1 font-medium">
                  <span className="block">智能体</span>
                  <SelectField
                    label="智能体"
                    value={agent}
                    options={AGENT_ORDER.filter((id) => shell.agentPrefs.overrides[id].enabled).map((value) => ({
                      value,
                      label: AGENT_NAMES[value] + (!shell.available.includes(value) ? '（不可用）' : ''),
                    }))}
                    change={(value) => setAgent(value as AgentId)}
                  />
                </label>
              )}
              <div className="work-compound-field border-border rounded-lg border">
                <div className="border-border bg-muted/70 flex items-center rounded-t-lg border-b px-3 py-2 text-[11px] font-semibold tracking-wide uppercase">
                  {terminal ? '命令' : '提示词'}
                </div>
                <Textarea
                  variant="plain"
                  aria-label={terminal ? '命令' : '提示词'}
                  aria-invalid={invalid}
                  required
                  value={body}
                  rows={14}
                  placeholder={terminal ? 'npm run dev' : '让智能体检查此工作区'}
                  spellCheck={!terminal}
                  className={cn(
                    'h-[clamp(8rem,calc(90dvh-26rem),21rem)] min-h-28 w-full resize-y border-0 bg-transparent px-3.5 py-3 text-sm outline-none',
                    terminal && 'font-mono text-[13px]',
                  )}
                  onChange={(event) => (terminal ? setCommand : setPrompt)(event.target.value)}
                />
                <div className="bg-muted/50 text-muted-foreground flex flex-wrap items-center justify-between gap-2 rounded-b-lg border-t px-3 py-2 text-[11px]">
                  {terminal ? (
                    <label className="flex items-center gap-2">
                      <Switch checked={appendEnter} onCheckedChange={setAppend} aria-label="追加回车" />
                      {appendEnter ? '在当前终端中立即运行' : '插入当前终端，等待按下回车'}
                    </label>
                  ) : (
                    <span>支持多行提示词</span>
                  )}
                  <span className={cn(invalid && 'text-destructive')}>
                    {used} / {max} {unit}
                  </span>
                </div>
              </div>
              {invalid && (
                <p className="text-destructive text-xs" role="alert">
                  {forbidden ? '请移除命令中的控制字符。' : '内容过长，请缩短后再保存。'}
                </p>
              )}
              <Button
                variant="plain"
                type="button"
                className="text-muted-foreground hover:text-foreground flex min-w-0 items-center gap-2 text-xs"
                aria-expanded={advanced}
                onClick={() => setAdvanced(!advanced)}
              >
                高级<span className="truncate">{repo ? projects.get(repo) : '全局'}</span>
                <ChevronDown className={cn('size-3.5', advanced && 'rotate-180')} />
              </Button>
              {advanced && (
                <label className="text-form flex flex-col gap-1">
                  <span className="block">范围</span>
                  <SelectField
                    label="范围"
                    value={repo}
                    options={[
                      { value: '', label: '全局' },
                      ...[...projects].map(([value, label]) => ({ value, label, description: value })),
                    ]}
                    change={setRepo}
                  />
                </label>
              )}
              {error && (
                <p role="alert" className="text-destructive text-xs">
                  {error}
                </p>
              )}
            </div>
            <div className="flex shrink-0 justify-end gap-2 border-t p-3">
              <Button type="button" size="sm" variant="outline" onClick={close}>
                取消
              </Button>
              <Button size="sm" type="submit" disabled={invalid || !body.trim() || !title.trim() || title.length > 80}>
                保存
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
