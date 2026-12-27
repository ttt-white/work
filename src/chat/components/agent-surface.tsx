import { PERMISSION_LABELS } from '@/chat/data';
import { agentPermission } from '@/chat/lib/agent-preferences';
import { useShell } from '@/chat/store';
import type { PermissionMode } from '@/chat/types';
import { Button } from '@/chat/ui/button';
import { cn } from '@/lib/class-names';
import { ArrowRight, ArrowUp, Check, ChevronDown, ChevronRight, Eye, Plus, X } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { AgentIcon } from './AgentIcon';
import { PermissionModeIcon } from './options';
import { pageCard } from './page-layout';

const question = '梳理一下登录是怎么工作的';
const answer = '登录从 auth.ts 开始：浏览器提交到 /login，服务器检查密码并创建会话，然后将你重定向到应用。流程如下';

function MiniWindow({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div aria-hidden className="bg-muted/70 h-[292px] rounded-lg p-3">
      <div className="bg-background flex h-full flex-col overflow-hidden rounded-lg border text-left text-[10px] leading-[15px] shadow-xs">
        <div className="flex h-7 shrink-0 items-center gap-2 border-b px-1.5">
          <div className="bg-foreground/12 flex h-[22px] min-w-0 items-center gap-1.5 rounded-lg px-2 text-[10.5px]">
            <AgentIcon agent="claude" size={12} />
            <span className="truncate">{title}</span>
            <X className="text-muted-foreground size-2.5" />
          </div>
          <Plus className="text-muted-foreground size-3" />
        </div>
        {children}
      </div>
    </div>
  );
}

function ChatPreview({ permission }: { permission: PermissionMode }) {
  return (
    <MiniWindow title="解释登录流程">
      <div className="flex min-h-0 flex-1 flex-col justify-center gap-[7px] overflow-hidden px-3 pt-2">
        <span className="bg-muted max-w-full self-end truncate rounded-[10px] border px-2 py-1">{question}</span>
        <span className="text-muted-foreground flex items-center gap-1">
          <Eye className="size-[11px]" />
          读取了 <span className="text-foreground">auth.ts</span>
        </span>
        <p className="line-clamp-4">{answer}</p>
        <div className="flex items-center justify-between gap-1 pt-3 text-[10px] font-semibold">
          {['浏览器', '/login', '会话', '应用'].map((step, i) => (
            <div key={step} className={cn('flex min-w-0 items-center justify-end gap-1', i > 0 && 'flex-1')}>
              {i > 0 && (
                <div className="relative h-px min-w-1 flex-1 bg-blue-600">
                  <ArrowRight className="absolute -top-[5.5px] -right-1 size-3 text-blue-600" />
                </div>
              )}
              <span className="truncate rounded-md border border-blue-400 bg-blue-500/8 px-1.5 py-1.5">{step}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="text-muted-foreground mx-3 mt-2 mb-3 rounded-[10px] border p-1.5 text-[9px] shadow-xs">
        <p className="truncate pb-1.5 pl-1 text-[9.5px]">随心输入，@ 引用文件，/ 使用命令</p>
        <div className="flex items-center gap-1 whitespace-nowrap">
          <Plus className="size-3" />
          <PermissionModeIcon mode={permission} className="size-2.5" />
          {PERMISSION_LABELS[permission]}
          <ChevronDown className="size-2.5" />
          <span className="ml-auto">Opus</span>
          <ChevronDown className="size-2.5" />
          <ArrowUp className="bg-primary/50 text-primary-foreground size-[17px] rounded-full p-0.5" />
        </div>
      </div>
    </MiniWindow>
  );
}

function TerminalPreview() {
  return (
    <MiniWindow title="Claude">
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 px-3 pt-2.5 pb-3 font-mono">
        <div className="flex items-center gap-2.5">
          <svg width="27" height="15" viewBox="0 0 9 5" className="shrink-0 fill-[#d97757]" shapeRendering="crispEdges">
            <path fillRule="evenodd" d="M1 0h7v2h1v1H8v2H7V4H6v1H5V4H4v1H3V4H2v1H1V3H0V2h1zM2 1v1h1V1zm4 0v1h1V1z" />
          </svg>
          <div className="min-w-0">
            <b>Claude Code</b>
            <div className="text-muted-foreground truncate">Opus · ~/projects/acme-web</div>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden">
          <p className="text-muted-foreground truncate">&gt; {question}</p>
          <span className="text-green-600">● </span>
          <b>Read</b>(src/auth.ts)
          <p className="text-muted-foreground pl-3">⎿ Read 84 lines</p>
          <div className="flex gap-1">
            <span>●</span>
            <p className="line-clamp-3">{answer}</p>
          </div>
        </div>
        <div className="border-foreground/30 flex h-[22px] shrink-0 items-center gap-1.5 border-y">
          ❯ <span className="bg-foreground h-3 w-1.5" />
        </div>
      </div>
    </MiniWindow>
  );
}

export function AgentSurfaceSettings({ showAgents }: { showAgents: () => void }) {
  const {
    shell: { agentPrefs },
    actions,
  } = useShell();
  const name = useId();
  return (
    <section className="@container space-y-3">
      <div>
        <h3 className="text-[15px] font-semibold">智能体打开方式</h3>
        <p className="text-muted-foreground mt-1 text-[12.5px]">
          新建智能体时的默认打开方式，单独设置过的智能体会保留自己的选择。
        </p>
      </div>
      <div className={cn(pageCard, 'p-3')}>
        <div role="radiogroup" aria-label="智能体打开方式" className="grid gap-3.5 @2xl:grid-cols-2">
          {(['chat', 'terminal'] as const).map((surface) => {
            const checked = agentPrefs.surface === surface;
            const chat = surface === 'chat';
            return (
              <label
                key={surface}
                className={cn(
                  'block min-w-0 cursor-pointer rounded-lg border p-2 pb-3 transition-[border-color,box-shadow] has-focus-visible:outline-2 has-focus-visible:outline-offset-2',
                  checked
                    ? 'border-foreground bg-card ring-foreground ring-1'
                    : 'border-foreground/15 hover:border-foreground/40',
                )}
              >
                <input
                  type="radio"
                  name={name}
                  aria-label={chat ? '聊天' : '终端'}
                  checked={checked}
                  onChange={() => actions.setAgentPreferences({ ...agentPrefs, surface })}
                  className="sr-only"
                />
                {chat ? <ChatPreview permission={agentPermission(agentPrefs, 'claude')} /> : <TerminalPreview />}
                <div className="mt-3 flex items-center gap-2 px-1">
                  <span
                    className={cn(
                      'flex size-[18px] items-center justify-center rounded-full border',
                      checked ? 'border-foreground bg-foreground text-background' : 'border-foreground/30',
                    )}
                  >
                    {checked && <Check className="size-3" strokeWidth={3} />}
                  </span>
                  <span className="text-[15px] font-semibold">{chat ? '聊天' : '终端'}</span>
                </div>
                <p className="text-muted-foreground mt-0.5 pl-[34px] text-[12.5px] leading-[18px]">
                  {chat ? '富文本消息、可视化内容和图片' : '每个智能体自己的 CLI'}
                </p>
              </label>
            );
          })}
        </div>
        <div className="mt-3 flex justify-end">
          <Button type="button" size="xs" variant="ghost" className="gap-0.5 px-0" onClick={showAgents}>
            按智能体选择
            <ChevronRight />
          </Button>
        </div>
      </div>
    </section>
  );
}
