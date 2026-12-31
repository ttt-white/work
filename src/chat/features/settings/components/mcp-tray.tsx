import { titleOnOverflow } from '@/chat/shared/lib/title-on-overflow';
import { Button } from '@/chat/ui/button';
import { useMemo } from 'react';
import { useMcpServers } from '@/chat/features/settings/lib/use-mcp-servers';
import { ArrowUpRight, Loader2, X } from 'lucide-react';

import { agentLabel } from '@/chat/features/agents/lib/option-copy';
import { useChat, useShell } from '@/chat/store';
import { cn } from '@/lib/class-names';
import type { McpServerEntry } from '@/mygo';

function sourceLabel(source: string): string {
  switch (source) {
    case 'project':
      return '项目';
    case 'user':
    default:
      return '用户';
  }
}

function dotClassFor(status: string): string {
  switch (status) {
    case 'connected':
      return 'bg-emerald-500';
    case 'needs-auth':
      return 'bg-amber-500';
    case 'failed':
      return 'bg-destructive';
    case 'disabled':
    case 'not-started':
    case 'unreported':
    default:
      return 'bg-muted-foreground/40';
  }
}

export function NativeChatMcpTray({ onClose }: { onClose: () => void }) {
  const { state } = useChat();
  const { actions: shellActions } = useShell();
  const agent = state.pendingSwitch ?? state.activeAgent;
  const { catalog, loading, stale, busyServer, errorText, retry, handleToggle } = useMcpServers(
    state.workspace.path,
    agent,
    state.mcpTrayOpens,
  );

  const groups = useMemo(() => {
    const servers = catalog?.servers ?? [];
    const map = new Map<string, McpServerEntry[]>();
    for (const server of servers) {
      const key = server.source || 'user';
      const list = map.get(key);
      if (list) list.push(server);
      else map.set(key, [server]);
    }
    return Array.from(map.entries()).map(([source, items]) => ({
      source,
      label: sourceLabel(source),
      items,
    }));
  }, [catalog?.servers]);

  const label = agentLabel(agent);
  const servers = catalog?.servers ?? [];
  const hasUnreported = servers.some((s) => s.status === 'unreported');

  return (
    <div
      data-native-chat-composer-tray-frame=""
      data-native-chat-mcp-tray=""
      className="border-chat-composer-border bg-muted text-muted-foreground mb-2 overflow-hidden rounded-xl border text-xs"
    >
      <section
        aria-label="MCP 服务器"
        aria-busy={loading || busyServer !== null}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
      >
        <div className="flex min-h-8 items-center gap-2 pr-1.5 pl-3">
          <div className="min-w-0 flex-1 truncate" ref={titleOnOverflow(!loading && errorText ? errorText : undefined)}>
            <span className="text-foreground font-medium">MCP 服务器</span>
            {loading ? (
              <span role="status" className="text-muted-foreground">
                {' · '}
                <Loader2 className="mr-1 inline-block size-3 animate-spin align-[-0.125em]" />
                正在加载…
              </span>
            ) : errorText ? (
              <span role="alert" className="text-destructive">
                {' '}
                · {errorText}
                {stale ? '（显示上次读取的配置）' : null}
              </span>
            ) : servers.length === 0 ? (
              <span className="text-muted-foreground"> · 当前对话未配置 MCP 服务器</span>
            ) : null}
          </div>
          {errorText && !loading ? (
            <Button
              variant="plain"
              type="button"
              className="text-foreground hover:bg-accent shrink-0 rounded px-2 py-1"
              onClick={retry}
            >
              重试
            </Button>
          ) : null}
          <Button
            variant="plain"
            type="button"
            tooltip
            aria-label="关闭"
            onClick={onClose}
            className="text-muted-foreground hover:bg-accent hover:text-foreground inline-flex size-6 shrink-0 items-center justify-center rounded-md transition-colors"
          >
            <X className="size-3.5" />
          </Button>
        </div>

        {servers.length > 0 && (!catalog?.reportsStatus || hasUnreported) ? (
          <p className="border-border text-muted-foreground border-t px-3 py-1.5">{label} 不报告连接状态</p>
        ) : null}

        {groups.length > 0 ? (
          <div className="scrollbar-sleek border-border max-h-56 overflow-y-auto border-t py-1">
            {groups.map((group) => (
              <div key={group.source}>
                <p className="text-muted-foreground px-3 pt-1.5 pb-0.5 font-mono text-[10px] tracking-wider uppercase">
                  {group.label}
                </p>
                <ul role="list" aria-label={group.label}>
                  {group.items.map((server) => {
                    const isBusy = server.canToggle && busyServer === server.name;
                    const disabled = !server.enabled || server.status === 'disabled';
                    return (
                      <li key={`${group.source}:${server.name}`}>
                        <div className="flex h-8 min-w-0 items-center gap-2 pr-2.5 pl-3">
                          <span aria-hidden className="flex size-3 shrink-0 items-center justify-center">
                            {isBusy ? (
                              <Loader2 className="text-muted-foreground size-3 animate-spin" />
                            ) : (
                              <span className={cn('size-[7px] rounded-full', dotClassFor(server.status))} />
                            )}
                          </span>
                          <span
                            className="text-foreground max-w-1/2 shrink-0 truncate font-medium"
                            ref={titleOnOverflow(server.name)}
                          >
                            {server.name}
                          </span>
                          <span className="text-muted-foreground min-w-0 flex-1 truncate">{disabled ? '已禁用' : ''}</span>
                          {server.canToggle ? (
                            <Button
                              variant="plain"
                              type="button"
                              role="switch"
                              aria-checked={server.enabled}
                              aria-label={`启用 ${server.name}`}
                              disabled={busyServer !== null || loading || stale}
                              onClick={() => void handleToggle(server)}
                              className={cn(
                                'focus-visible:ring-ring relative inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors focus-visible:ring-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
                                server.enabled ? 'bg-foreground/85' : 'bg-muted-foreground/25',
                              )}
                            >
                              <span
                                className={cn(
                                  'bg-background pointer-events-none block size-3 rounded-full shadow-xs transition-transform',
                                  server.enabled ? 'translate-x-3.5' : 'translate-x-0.5',
                                )}
                              />
                            </Button>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        ) : null}

        <div className="border-border flex h-8 items-center border-t px-3">
          <Button
            variant="plain"
            type="button"
            onClick={() => shellActions.openSettings('skills-mcp', null, 'skills-mcp-' + agent)}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-sm transition-colors outline-none focus-visible:ring-2"
          >
            <span>管理 MCP 服务器</span>
            <ArrowUpRight className="size-3" aria-hidden />
          </Button>
        </div>
      </section>
    </div>
  );
}
