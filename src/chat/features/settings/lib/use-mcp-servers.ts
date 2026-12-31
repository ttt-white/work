import { useEffect, useMemo, useRef, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import type { AgentId } from '@/chat/types';
import { AppService, type McpServerCatalog, type McpServerEntry } from '@/mygo';

const PREVIEW_MCP_SERVERS: Record<string, McpServerEntry[]> = {
  pi: [
    {
      name: 'antd',
      source: 'user',
      status: 'unreported',
      enabled: true,
      canToggle: false,
      configPath: '~/.pi/agent/mcp-adapter.json',
      transport: 'stdio',
    },
    {
      name: 'context7',
      source: 'user',
      status: 'unreported',
      enabled: true,
      canToggle: false,
      configPath: '~/.pi/agent/mcp-adapter.json',
      transport: 'http',
    },
    {
      name: 'cps-knowledge',
      source: 'user',
      status: 'disabled',
      enabled: false,
      canToggle: true,
      configPath: '~/.pi/agent/mcp.json',
      transport: 'stdio',
    },
    {
      name: 'masterlink-ops',
      source: 'user',
      status: 'disabled',
      enabled: false,
      canToggle: true,
      configPath: '~/.pi/agent/mcp.json',
      transport: 'http',
    },
    {
      name: 'mcp-server-tapd',
      source: 'user',
      status: 'unreported',
      enabled: true,
      canToggle: true,
      configPath: '~/.pi/agent/mcp.json',
      transport: 'stdio',
    },
  ],
  claude: [
    {
      name: 'context7',
      source: 'user',
      status: 'unreported',
      enabled: true,
      canToggle: false,
      configPath: '~/.claude.json',
      transport: 'http',
    },
    {
      name: 'mcp-server-tapd',
      source: 'user',
      status: 'unreported',
      enabled: true,
      canToggle: false,
      configPath: '~/.claude.json',
      transport: 'stdio',
    },
  ],
  codex: [
    {
      name: 'context7',
      source: 'user',
      status: 'unreported',
      enabled: true,
      canToggle: false,
      configPath: '~/.codex/config.toml',
      transport: 'http',
    },
  ],
};

function previewCatalogFor(agent: AgentId): McpServerCatalog {
  return {
    agent,
    reportsStatus: false,
    configPath:
      agent === 'pi'
        ? '~/.pi/agent/mcp.json'
        : agent === 'codex'
          ? '~/.codex/config.toml'
          : agent === 'claude'
            ? '~/.claude.json'
            : '',
    servers: PREVIEW_MCP_SERVERS[agent] ?? [],
  };
}

// A server can appear in project and user groups under the same name. Only
// a user entry that the backend identified as writable can issue a change.
const changes = new EventTarget();

export function useMcpServers(workspacePath: string, agent: AgentId, opens: number) {
  const [revision, setRevision] = useState(0);
  const scope = useMemo(() => ({ workspacePath, agent }), [workspacePath, agent]);
  const request = useMemo(() => ({ scope, opens, revision }), [scope, opens, revision]);
  const [result, setResult] = useState<{
    request: typeof request;
    catalog?: McpServerCatalog;
    errorText?: string;
    busyServer?: string;
  }>();
  const writing = useRef<AbortController | null>(null);
  const retry = () => setRevision((n) => n + 1);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const read = async () => {
      try {
        const catalog = isMyGo()
          ? await AppService.mcpServers.with({ signal })(scope.workspacePath, scope.agent)
          : previewCatalogFor(scope.agent);
        if (!signal.aborted) setResult({ request, catalog });
      } catch (error) {
        if (!signal.aborted)
          setResult((previous) => ({
            request,
            ...(previous?.request.scope === scope && previous.catalog ? { catalog: previous.catalog } : {}),
            errorText: error instanceof Error ? error.message : '无法读取 MCP 配置',
          }));
      }
    };
    void read();
    const onChange = (event: Event) => {
      if (event instanceof CustomEvent && event.detail !== scope) retry();
    };
    changes.addEventListener(scope.agent, onChange);
    return () => {
      changes.removeEventListener(scope.agent, onChange);
      controller.abort();
      writing.current?.abort();
      writing.current = null;
    };
  }, [request, scope]);

  const active = result?.request.scope === scope ? result : undefined;
  const current = active?.request === request ? active : undefined;
  const catalog = active?.catalog;
  const handleToggle = async (server: McpServerEntry) => {
    if (
      !current?.catalog ||
      current.errorText ||
      !catalog ||
      !server.canToggle ||
      server.source !== 'user' ||
      writing.current ||
      !catalog.servers.includes(server)
    )
      return;
    const enabled = !server.enabled;
    if (!isMyGo()) {
      const servers = catalog.servers.map((row) =>
        row === server ? { ...row, enabled, status: enabled ? 'unreported' : 'disabled' } : row,
      );
      setResult({ request, catalog: { ...catalog, servers } });
      return;
    }
    const controller = new AbortController();
    writing.current = controller;
    setResult({ request, catalog, busyServer: server.name });
    try {
      const updated = await AppService.toggleMcpServer.with({ signal: controller.signal })(
        workspacePath,
        agent,
        server.name,
        enabled,
      );
      if (!controller.signal.aborted) setResult({ request, catalog: updated });
      changes.dispatchEvent(new CustomEvent(agent, { detail: scope }));
    } catch (error) {
      if (!controller.signal.aborted)
        setResult({ request, catalog, errorText: error instanceof Error ? error.message : '切换 MCP 状态失败' });
    } finally {
      if (writing.current === controller) writing.current = null;
    }
  };

  return {
    catalog,
    loading: !current,
    stale: !!catalog && (!current || !!current.errorText),
    busyServer: current?.busyServer ?? null,
    errorText: current?.errorText || catalog?.warning,
    retry,
    handleToggle,
  };
}
