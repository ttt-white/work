import { AgentSettings, DefaultAgentSelect } from '../../agents/components/agent-settings';
import { isRemote } from '../../../shared/lib/remote-window';
import { RemoteSettings } from '../../remote/components/remote-settings';
import { AppUpdateSettings } from './app-update-settings';
import { WindowCloseSettings } from './window-close-settings';
import { ClosePageButton, PageHeader, pageSurface } from '../../../shared/components/page-layout';
import { railDestinations } from '@/chat/features/sidebar/lib/rail-layout';
import { Badge } from '@/chat/ui/badge';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/chat/ui/tabs';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import { automationHost } from '../../automations/components/shared';
import { SelectField } from '@/chat/ui/select';
import { localPlugins } from '../../../plugins/client';
import PluginCenter from '../../../plugins/center';
import { preloadMarket } from '../../../plugins/market/market-loader';
import { shortcutCovered } from '../../../shared/lib/workbench-shortcuts';
import { IS_MAC, matchesShortcutSetting, shortcutAction } from '../../../shared/lib/keyboard-bindings';
import { useKeyboardBindings } from '../../../shared/lib/use-keyboard-bindings';
import { ShortcutSettings } from './shortcut-settings';
import { IconThemeSetting } from '../../../plugins/appearance/icon-theme-setting';
import { ThemeSettings } from '../../../plugins/appearance/theme-settings';
import { useRailPreferences } from '@/chat/features/sidebar/lib/use-rail-preferences';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { QuickCommandSettings } from '../../composer/components/quick-command-settings';
import { scopeLabel, slashItems } from '@/chat/features/composer/lib/slash-picker';
import { AutoRenameBranchSetting } from '../../source-control/components/auto-rename-branch-setting';
import { BranchPrefixSetting } from '../../source-control/components/branch-prefix-setting';
import { SettingsToggle, SettingsRow, SettingsCard, SettingsChoiceRow } from './settings-layout';
import { EditorSettings, EditorSettingsLink } from '../../editor/components/editor-settings';
import { SourceControlAISettings, RepositoryAISettings } from '../../source-control/components/source-control-ai-settings';
import { RepositoryBaseSetting } from '../../source-control/components/source-control-branch';
import { useSourceControlOrder, useComparePolicy } from '@/chat/features/source-control/lib/use-source-control-settings';
import { TOP_ITEMS, NAV_GROUPS, type NavItem } from '@/chat/features/settings/lib/settings-navigation';
import { ProjectIconSettings } from '../../workspace/components/project-icon-settings';
import { GitHubPromptSetting, GitHubSettings } from '../../github/components/github-settings';
import { githubSettingsId } from '@/chat/features/github/lib/github-pulls';
import { ProjectBadge } from '../../workspace/components/project-icon';
import { OpenInSettings } from '../../workspace/components/open-in-settings';
import { WorktreeVisibilitySettings } from '../../workspace/components/worktree-visibility';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { Switch } from '@/chat/ui/switch';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isMyGo } from 'mygo-runtime';
import { awakeChoices, useAwakeStatus } from '@/chat/app/use-awake-status';
import {
  ArrowLeft,
  BookOpen,
  CalendarClock,
  ChevronRight,
  Copy,
  FolderGit2,
  FolderOpen,
  Loader2,
  Minus,
  Palette,
  Plug,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';

import { AgentIcon } from '@/chat/features/agents/components/agent-icon';
import { AGENT_NAMES, AGENT_ORDER } from '@/chat/data';
import { resolveProjectMarks } from '@/chat/shared/lib/repo-mark';
import { voiceLanguages, type VoicePreferences } from '@/chat/features/composer/lib/dictation';
import { useVoiceCapability } from '@/chat/features/composer/lib/use-composer-dictation';
import { DEFAULT_CHAT_FONT_SIZE, MAX_CHAT_FONT_SIZE, MIN_CHAT_FONT_SIZE, useShellFields } from '@/chat/store';
import type { AgentId, ChatAppearanceWidth } from '@/chat/types';

import {
  getFileLinkClickBehavior,
  setFileLinkClickBehavior,
  type FileLinkClickBehavior,
} from '@/chat/features/files/lib/file-link-preferences';
import { cn } from '@/lib/class-names';
import { AppService, type SlashCatalog } from '@/mygo';
import { useMcpServers } from '@/chat/features/settings/lib/use-mcp-servers';

const AgentUsage = lazy(() => import('../../agents/components/agent-usage'));

function AgentSettingsTabs({ initial }: { initial: 'manage' | 'usage' }) {
  const [tab, setTab] = useState(initial);
  const [visited, setVisited] = useState({ manage: initial === 'manage', usage: initial === 'usage' });
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => {
        const next = value === 'usage' ? 'usage' : 'manage';
        setTab(next);
        setVisited((old) => (old[next] ? old : { ...old, [next]: true }));
      }}
      className="flex flex-col gap-5"
    >
      <TabsList aria-label="智能体设置" className="self-start">
        <TabsTrigger value="manage">管理</TabsTrigger>
        <TabsTrigger value="usage">用量</TabsTrigger>
      </TabsList>
      <TabsContent value="manage" forceMount hidden={tab !== 'manage'} className="data-[state=inactive]:hidden">
        {visited.manage && (
          <div className="flex flex-col gap-6">
            <AgentSettings />
            <AwakeSettings />
          </div>
        )}
      </TabsContent>
      <TabsContent value="usage" forceMount hidden={tab !== 'usage'} className="data-[state=inactive]:hidden">
        {visited.usage && (
          <Suspense
            fallback={
              <p role="status" className="text-muted-foreground py-8 text-sm">
                正在加载用量…
              </p>
            }
          >
            <AgentUsage active={tab === 'usage'} />
          </Suspense>
        )}
      </TabsContent>
    </Tabs>
  );
}
function AwakeSettings() {
  const {
    shell: { agentPrefs },
    actions,
  } = useShellFields('agentPrefs');
  const { mode, screen, available, busy, update, lid } = useAwakeStatus();
  return (
    <SettingsCard title="智能体行为">
      <SettingsRow
        title="自动检查 CLI 更新"
        description="启动时和使用期间每小时检查一次，有新版本时在状态栏提示。"
        control={
          <SettingsToggle
            label="自动检查 CLI 更新"
            checked={agentPrefs.checkUpdates}
            onChange={(checkUpdates) => actions.setAgentPreferences({ ...agentPrefs, checkUpdates })}
          />
        }
      />
      <SettingsRow
        title="防止电脑休眠"
        description={available ? '智能体模式仅在智能体工作时防止电脑休眠。' : '防休眠服务不可用'}
        control={
          <div role="group" aria-label="防止电脑休眠" className="bg-muted inline-flex items-center gap-0.5 rounded-md p-0.5">
            {awakeChoices.map((row) => (
              <Button
                variant="plain"
                type="button"
                key={row.mode}
                disabled={!available || busy}
                aria-pressed={mode === row.mode}
                onClick={() => void update(row.mode)}
                className="aria-pressed:bg-background hover:text-foreground rounded px-2 py-1 text-xs disabled:opacity-50 aria-pressed:shadow-xs"
              >
                {row.label}
              </Button>
            ))}
          </div>
        }
      />
      <SettingsRow
        title="保持屏幕常亮"
        description="防止电脑休眠时不让屏幕关闭"
        control={
          <SettingsToggle
            label="保持屏幕常亮"
            checked={mode !== 'off' && screen}
            disabled={!available || busy || mode === 'off'}
            onChange={(value) => void update(mode, value)}
          />
        }
      />
      {lid && (
        <SettingsRow
          title={lid.label}
          description={lid.settingsDescription}
          control={<SettingsToggle label={lid.label} checked={lid.checked} disabled={lid.disabled} onChange={lid.onChange} />}
        />
      )}
    </SettingsCard>
  );
}

function VoiceSettings() {
  const dictationShortcut = useKeyboardBindings().labels.dictation || '麦克风按钮';
  const dictationModes = [
    { value: 'auto', label: '自动', description: `轻按 ${dictationShortcut} 切换，长按时松开即停止。` },
    { value: 'hold', label: '按住', description: `按住 ${dictationShortcut} 或麦克风说话，松开即停止。` },
    { value: 'toggle', label: '切换', description: `按 ${dictationShortcut} 开始，再按一次停止。` },
  ] as const;

  const {
    shell: { voice },
    actions,
  } = useShellFields('voice');
  const { language, reason } = useVoiceCapability(true, voice.language);
  const names = new Intl.DisplayNames(['zh-CN'], { type: 'language' });
  const setMode = (mode: VoicePreferences['mode']) => actions.setVoice({ mode });
  return (
    <SettingsCard title="语音输入">
      <SettingsRow
        title="听写"
        description={
          reason ||
          (voice.enabled ? '仅在本机识别。首次使用时会请求语音识别和麦克风权限。' : '开启后可在聊天输入框中使用本机语音识别。')
        }
        control={<SettingsToggle label="听写" checked={voice.enabled} onChange={(enabled) => actions.setVoice({ enabled })} />}
      />
      <SettingsRow
        title="模式"
        description={dictationModes.find(({ value }) => value === voice.mode)?.description ?? ''}
        control={
          <div role="group" aria-label="听写模式" className="inline-flex rounded-md bg-(--work-field) p-0.5">
            {dictationModes.map(({ value, label }) => (
              <Button
                variant="plain"
                type="button"
                key={value}
                aria-pressed={voice.mode === value}
                onClick={() => setMode(value)}
                className="text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground rounded-md px-2.5 py-1 text-xs font-medium aria-pressed:shadow-xs"
              >
                {label}
              </Button>
            ))}
          </div>
        }
      />
      <SettingsRow
        title="识别语言"
        description={`当前语言：${language}。不使用云端识别。`}
        control={
          <SelectField
            label="听写语言"
            value={voice.language}
            size="sm"
            density="compact"
            className="w-auto max-w-44"
            change={(language) => actions.setVoice({ language })}
            options={voiceLanguages.map((value) => ({
              value,
              label: value === 'auto' ? '跟随系统' : (names.of(value) ?? value),
            }))}
          />
        }
      />
    </SettingsCard>
  );
}

function SkillsAndMcpPane() {
  const { shell, actions } = useShellFields('settingsTarget', 'workspace');
  const mcpList = useRef<HTMLDivElement>(null);
  const skillsList = useRef<HTMLDivElement>(null);
  const [agent, setAgent] = useState<AgentId>(
    () => AGENT_ORDER.find((id) => shell.settingsTarget === 'skills-mcp-' + id) ?? 'pi',
  );
  const [version, setVersion] = useState(0);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(20);
  const scope = JSON.stringify([shell.workspace.path, agent]);
  const [lastSlashCatalog, setLastSlashCatalog] = useState<{ scope: string; catalog: SlashCatalog }>();
  const {
    catalog: mcpCatalog,
    errorText,
    busyServer,
    loading,
    stale,
    handleToggle,
  } = useMcpServers(shell.workspace.path, agent, version);
  const load = useCallback(
    async (signal: AbortSignal): Promise<SlashCatalog> => {
      const catalog = isMyGo()
        ? await AppService.slashCommands.with({ signal })(agent, shell.workspace.path)
        : { agent, commands: [], skills: [] };
      if (!signal.aborted) setLastSlashCatalog({ scope, catalog });
      return catalog;
    },
    [agent, shell.workspace.path, scope],
  );
  const { value: readSlashCatalog, error: slashError, loading: scanning } = useScopedRead(true, load, version, scope);
  const slashCatalog = readSlashCatalog ?? (lastSlashCatalog?.scope === scope ? lastSlashCatalog.catalog : undefined);

  const servers = mcpCatalog?.servers ?? [];
  const configPath = mcpCatalog?.configPath;
  async function copyConfigPath(path: string) {
    try {
      await navigator.clipboard.writeText(path);
      actions.notifyToast('已复制配置路径：' + path);
    } catch {
      actions.notifyToast('无法复制配置路径');
    }
  }

  const entries = useMemo(
    () =>
      slashItems(
        agent,
        { trigger: '/', query: query.trim().replace(/^[/$]/, ''), start: 0, dispatchable: true, triggerKey: '/:0' },
        slashCatalog ?? undefined,
      ),
    [agent, query, slashCatalog],
  );
  const skills = entries.filter((row) => row.kind === 'skill');
  const commands = entries.filter((row) => row.kind === 'command');

  function updateQuery(value: string) {
    setQuery(value);
    setLimit(20);
    skillsList.current?.scrollTo(0, 0);
  }

  return (
    <Tabs
      defaultValue="mcp"
      aria-busy={loading || scanning}
      className="@container/catalog flex min-h-0 min-w-0 flex-1 flex-col gap-4 @max-[37rem]/settings:gap-2 [@media(max-height:27rem)]:gap-2"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <span role="status" className="sr-only">
          {loading || scanning ? '正在扫描技能与 MCP 配置' : ''}
        </span>
        <TabsList aria-label="技能与 MCP" className="grid grid-cols-2">
          <TabsTrigger value="mcp" className="h-7 px-3 @max-[37rem]/catalog:px-2">
            <Plug size={14} aria-hidden />
            MCP
          </TabsTrigger>
          <TabsTrigger value="skills" className="h-7 px-3 @max-[37rem]/catalog:px-2">
            <BookOpen size={14} aria-hidden />
            技能
          </TabsTrigger>
        </TabsList>
        <ToggleGroup
          type="single"
          variant="segmented"
          size="xs"
          spacing={1}
          aria-label="选择智能体"
          value={agent}
          onValueChange={(value) => {
            const next = AGENT_ORDER.find((id) => id === value);
            if (!next) return;
            setAgent(next);
            setLimit(20);
            mcpList.current?.scrollTo(0, 0);
            skillsList.current?.scrollTo(0, 0);
          }}
          className="ml-auto max-h-[min(5rem,25vh)] max-w-full flex-wrap overflow-y-auto @max-[37rem]/catalog:order-last @max-[37rem]/catalog:ml-0 @max-[37rem]/catalog:max-h-[min(4rem,20vh)] @max-[37rem]/catalog:basis-full @max-[21rem]/catalog:grid @max-[21rem]/catalog:grid-cols-2"
        >
          {AGENT_ORDER.map((id) => (
            <ToggleGroupItem
              key={id}
              id={'skills-mcp-' + id}
              value={id}
              title={AGENT_NAMES[id]}
              className="h-7 max-w-full cursor-pointer gap-1.5"
            >
              <AgentIcon agent={id} size={14} className="shrink-0" />
              <span className="min-w-0 truncate">{AGENT_NAMES[id]}</span>
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <Button
          variant="outline"
          size="toolbar"
          type="button"
          disabled={busyServer !== null || loading || scanning}
          onClick={() => setVersion((n) => n + 1)}
          className="@max-[37rem]/catalog:ml-auto"
        >
          <RefreshCw data-icon="inline-start" className={cn((loading || scanning) && 'motion-safe:animate-spin')} />
          <span className="@max-[16rem]/catalog:sr-only">重新扫描</span>
        </Button>
      </div>

      <TabsContent value="mcp" className="min-h-0 min-w-0 flex-1">
        <SettingsCard
          scrollArea={{ label: 'MCP 服务器列表', ref: mcpList }}
          title={`MCP 服务器 (${servers.length})`}
          action={
            configPath ? (
              <Button
                variant="ghost-muted"
                size="xs"
                aria-label="复制 MCP 配置路径"
                tooltip={configPath}
                type="button"
                onClick={() => void copyConfigPath(configPath)}
                className="h-7 max-w-full min-w-0 shrink @min-[21rem]/catalog:max-w-3/5"
              >
                <Copy data-icon="inline-start" />
                <span className="truncate font-mono">{configPath}</span>
              </Button>
            ) : null
          }
        >
          {errorText ? (
            <div role="alert" className="text-destructive px-3 py-3 text-xs">
              {errorText}
              {stale && !loading ? '。显示上次读取的配置，请重新扫描后再试。' : null}
            </div>
          ) : null}
          {loading && servers.length === 0 ? (
            <div className="text-muted-foreground flex items-center gap-2 px-3 py-3 text-xs">
              <Loader2 className="size-3.5 animate-spin" />
              <span>正在读取本机 MCP 配置…</span>
            </div>
          ) : servers.length === 0 && !errorText ? (
            <div className="text-muted-foreground px-3 py-3 text-xs">未在 {AGENT_NAMES[agent]} 本机配置中发现 MCP 服务器。</div>
          ) : (
            servers.map((server) => (
              <SettingsRow
                key={`${server.source}:${server.name}`}
                title={server.name}
                description={[
                  server.source === 'project' ? '项目配置' : '用户配置',
                  server.transport || 'stdio',
                  server.configPath !== configPath && server.configPath,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                icon={
                  <span
                    className={cn(
                      'block size-2 rounded-full',
                      !server.enabled || server.status === 'disabled'
                        ? 'bg-muted-foreground/35'
                        : server.status === 'connected'
                          ? 'bg-status-success'
                          : 'bg-foreground/65',
                    )}
                  />
                }
                control={
                  server.canToggle ? (
                    <div className="flex items-center gap-2">
                      <span className="text-muted-foreground text-xs">
                        {busyServer === server.name ? '更新中…' : server.enabled ? '已启用' : '已禁用'}
                      </span>
                      <SettingsToggle
                        checked={server.enabled}
                        disabled={busyServer !== null || loading || stale}
                        onChange={() => void handleToggle(server)}
                        label={`切换 ${server.name}`}
                      />
                    </div>
                  ) : (
                    <Badge>配置文件托管</Badge>
                  )
                }
              />
            ))
          )}
        </SettingsCard>
      </TabsContent>

      <TabsContent value="skills" className="min-h-0 min-w-0 flex-1">
        <SettingsCard
          scrollArea={{ label: '技能与命令列表', ref: skillsList }}
          title={`技能 (${skills.length}) · 斜杠命令 (${commands.length})`}
          action={
            <label className="work-search w-full @min-[21rem]/catalog:w-60 @min-[21rem]/catalog:max-w-1/2">
              <Search className="size-3.5 shrink-0" aria-hidden />
              <Input
                surface="embedded"
                density="row"
                data-shortcut-search=""
                id="skills-search"
                type="search"
                aria-label="搜索技能与命令"
                placeholder="搜索技能与命令"
                value={query}
                onChange={(event) => updateQuery(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    event.stopPropagation();
                    updateQuery('');
                  }
                }}
              />
            </label>
          }
        >
          {slashError ? (
            <div role="alert" className="text-destructive px-3 py-3 text-xs">
              {slashError}
              {slashCatalog ? '。显示上次扫描的技能与命令，请重新扫描后再试。' : null}
            </div>
          ) : null}
          {!entries.length && !scanning && !slashError && (
            <p className="text-muted-foreground px-3 py-3 text-xs" role="status">
              没有匹配的技能或命令
            </p>
          )}
          {[...skills, ...commands].slice(0, limit).map((row) => {
            const label = row.kind === 'skill' ? scopeLabel(row.scope) : AGENT_NAMES[agent];
            const title = row.kind === 'skill' && row.displayName ? row.displayName + ' ' + row.token : row.token;
            const detail =
              row.kind === 'skill'
                ? row.unavailableReason || row.description || row.path || '本机技能'
                : row.description || '斜杠命令';
            return (
              <SettingsRow
                key={row.id}
                title={title + (row.argumentHint ? ' ' + row.argumentHint : '')}
                description={row.annotation ? row.annotation + ' · ' + detail : detail}
                control={label && <Badge>{label}</Badge>}
              />
            );
          })}
          {limit < entries.length && (
            <Button
              variant="plain"
              type="button"
              className="text-muted-foreground hover:bg-muted w-full px-5 py-3 text-xs"
              onClick={() => setLimit((n) => n + 20)}
            >
              显示更多（还有 {entries.length - limit} 项）
            </Button>
          )}
        </SettingsCard>
      </TabsContent>
    </Tabs>
  );
}

const settingsNavRow =
  'text-muted-foreground hover:text-foreground hover:bg-(--work-hover) data-[active=true]:bg-(--work-selection) data-[active=true]:text-(--work-selection-foreground) flex min-h-8 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] transition-colors data-[active=true]:font-medium';

const OrchestrationSettings = lazy(() => import('../../orchestration/components/settings'));
export function SettingsPage({ catalog }: { catalog: WorktreeCatalog }) {
  const { shell, actions } = useShellFields(
    'settingsTarget',
    'workspace',
    'settingsSection',
    'settingsProjectPath',
    'defaultAgent',
    'tabOrder',
    'previewTabs',
    'confirmPinnedTabClose',
    'confirmRunningClose',
    'theme',
    'chatAppearance',
    'showContinueInTerminalButton',
  );
  const [fileLinkBehavior, setLinkBehavior] = useState<FileLinkClickBehavior>(() => getFileLinkClickBehavior());
  const bindings = useKeyboardBindings();
  const settingsSearch = useRef<HTMLInputElement>(null);
  const settingsNav = useRef<HTMLElement>(null);
  const [search, setSearch] = useState('');
  const [scrolled, setScrolled] = useState(false);
  const [railPreferences, updateRail] = useRailPreferences();
  const { showAutomations, autoHide } = railPreferences;
  const [{ stagedFirst }, setOrder] = useSourceControlOrder();
  const [{ compareUpstream }, setComparePolicy] = useComparePolicy();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (shortcutAction(event) === 'find' && !shortcutCovered()) {
        const input = document.querySelector<HTMLInputElement>('[data-shortcut-search]') ?? settingsSearch.current;
        event.preventDefault();
        input?.focus();
        input?.select();
        input?.scrollIntoView({ block: 'nearest' });
        return;
      }
      if (
        event.key === 'Escape' &&
        !event.defaultPrevented &&
        !event.isComposing &&
        !shortcutCovered() &&
        !document.querySelector('[role=listbox]:not([aria-hidden=true]):not([data-state=closed])')
      ) {
        event.preventDefault();
        actions.closeSettings();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [actions]);

  const projects = useMemo(
    () =>
      shell.workspace.recent
        .filter((project) => {
          const root = catalog.byPath.get(project.path);
          return !root || root.repository.path === project.path;
        })
        .map((project) => ({ ...project, name: catalog.projectMeta[project.path]?.displayName || project.name })),
    [catalog.byPath, catalog.projectMeta, shell.workspace.recent],
  );
  const marks = useMemo(() => resolveProjectMarks(projects), [projects]);
  useEffect(() => {
    const target = shell.settingsTarget ? document.getElementById(shell.settingsTarget) : null;
    if (target) {
      target.scrollIntoView({ block: 'start' });
      target.focus({ preventScroll: true });
    } else if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [shell.settingsSection, shell.settingsProjectPath, shell.settingsTarget]);

  const q = search.trim().toLowerCase();
  const matchesItem = (item: NavItem) =>
    !q ||
    (item.id === 'shortcuts' && matchesShortcutSetting(q, bindings, localPlugins())) ||
    `${item.label} ${item.keywords}`.toLowerCase().includes(q);
  const visibleTop = TOP_ITEMS.filter(matchesItem);
  const visibleGroups = NAV_GROUPS.map((g) => ({
    ...g,
    items: g.items.filter(
      (item) =>
        (item.id !== 'remote' || !isRemote) &&
        (item.id !== 'automations' || isMyGo()) &&
        (item.id !== 'plugins' || localPlugins()) &&
        matchesItem(item),
    ),
  })).filter((g) => g.items.length > 0);
  const visibleProjects = projects.filter((p) => !q || `${p.name} ${p.path} ${p.branch}`.toLowerCase().includes(q));

  const activeSection = shell.settingsSection;
  const skillsMcpPage = activeSection === 'skills-mcp';
  const pluginsPage = activeSection === 'plugins' && localPlugins();
  const agentUsage = activeSection === 'agents' && shell.settingsTarget === 'agent-usage';
  const editorPage = activeSection === 'general' && shell.settingsTarget === 'general-editor-settings';
  const activeProject =
    activeSection === 'project'
      ? (projects.find(
          (p) => p.path === (catalog.byPath.get(shell.settingsProjectPath ?? '')?.repository.path ?? shell.settingsProjectPath),
        ) ??
        projects[0] ??
        null)
      : null;

  const activeBoard = catalog.data?.boards.find((board) => board.repositoryPath === activeProject?.path);
  const sectionTitle = useMemo(() => {
    if (editorPage) return '编辑器与差异';
    if (activeSection === 'project') return activeProject?.name || '项目';
    for (const item of TOP_ITEMS) if (item.id === activeSection) return item.label;
    for (const g of NAV_GROUPS) {
      for (const item of g.items) if (item.id === activeSection) return item.label;
    }
    return '通用';
  }, [activeProject?.name, activeSection, editorPage]);

  const widthOptions: { value: ChatAppearanceWidth; label: string }[] = [
    { value: 'comfortable', label: '舒适' },
    { value: 'wide', label: '宽幅' },
    { value: 'full', label: '铺满' },
  ];

  return (
    <div data-settings-page="" className="bg-sidebar @container/settings flex min-h-0 min-w-0 flex-1 overflow-hidden">
      {/* Left Settings Sidebar matching Orca SettingsSidebar */}
      <aside
        className={cn(
          'bg-sidebar flex w-64 max-w-[32%] shrink-0 flex-col max-[760px]:w-48 max-[600px]:w-40',
          (pluginsPage || activeSection === 'git') && [
            'max-[500px]:w-12 max-[500px]:[&_button>span.truncate]:sr-only max-[500px]:[&>nav>div>div]:sr-only',
            'max-[500px]:[&>div:first-child>button>span]:sr-only max-[500px]:[&>div:last-child]:hidden',
            'max-[500px]:[&_.work-search:focus-within]:relative max-[500px]:[&_.work-search:focus-within]:z-30 max-[500px]:[&_.work-search:focus-within]:w-56',
          ],
        )}
      >
        <div className="space-y-2 px-2 pt-1 pb-2 @max-[37rem]/settings:space-y-1 @max-[37rem]/settings:pt-0">
          <Button
            variant="plain"
            type="button"
            onClick={actions.closeSettings}
            className="text-muted-foreground hover:bg-foreground/6 hover:text-foreground inline-flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-[13px] font-medium transition-colors @max-[37rem]/settings:gap-1 @max-[37rem]/settings:px-1"
          >
            <ArrowLeft className="size-4 shrink-0" />
            <span className="min-w-0 truncate">返回应用</span>
          </Button>
          <label className="work-search h-8 @max-[37rem]/settings:max-h-[48px] @max-[37rem]/settings:focus-within:relative @max-[37rem]/settings:focus-within:z-30 @max-[37rem]/settings:focus-within:w-56 @max-[37rem]/settings:focus-within:max-w-[calc(100vw-6rem)]">
            <Search className="size-3.5 shrink-0" />
            <Input
              surface="embedded"
              type="text"
              ref={settingsSearch}
              autoFocus={!shell.settingsTarget}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat) return;
                if (event.key === 'Escape' && search) {
                  event.preventDefault();
                  event.stopPropagation();
                  setSearch('');
                } else if (event.key === 'ArrowDown' || (event.key === 'Enter' && q)) {
                  const first = settingsNav.current?.querySelector('button');
                  if (!first) return;
                  event.preventDefault();
                  first.focus();
                  if (event.key === 'Enter') first.click();
                }
              }}
              placeholder="搜索设置"
              aria-label="搜索设置"
              className="text-foreground placeholder:text-muted-foreground w-full min-w-0 bg-transparent py-0 text-[12.5px] outline-none md:text-[12.5px]"
            />
            {search ? (
              <Button
                variant="plain"
                type="button"
                tooltip
                aria-label="清除搜索"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setSearch('');
                  settingsSearch.current?.focus();
                }}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-3" />
              </Button>
            ) : null}
          </label>
        </div>

        <nav ref={settingsNav} className="scrollbar-sleek flex-1 space-y-3 overflow-y-auto px-2 py-1" aria-label="设置导航">
          {q && !visibleTop.length && !visibleGroups.length && !visibleProjects.length && (
            <p role="status" className="text-muted-foreground px-1 py-2 text-[13px] leading-normal wrap-anywhere">
              无匹配设置
            </p>
          )}
          {visibleTop.length > 0 ? (
            <div className="space-y-0.5">
              {visibleTop.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <Button
                    variant="plain"
                    key={item.id}
                    type="button"
                    data-settings-nav={item.id}
                    data-active={active}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => actions.setSettingsSection(item.id)}
                    className={settingsNavRow}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </Button>
                );
              })}
            </div>
          ) : null}

          {visibleGroups.map((group) => (
            <div key={group.title} className="space-y-0.5">
              <div className="text-muted-foreground px-2 pb-1 text-[11px] font-medium">{group.title}</div>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <Button
                    variant="plain"
                    key={item.id}
                    type="button"
                    data-settings-nav={item.id}
                    data-active={active}
                    aria-current={active ? 'page' : undefined}
                    onPointerEnter={item.id === 'plugins' ? preloadMarket : undefined}
                    onFocus={item.id === 'plugins' ? preloadMarket : undefined}
                    onClick={() => actions.setSettingsSection(item.id)}
                    className={settingsNavRow}
                  >
                    <Icon className="size-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </Button>
                );
              })}
            </div>
          ))}

          {visibleProjects.length > 0 ? (
            <div className="space-y-0.5">
              <div className="text-muted-foreground px-2 pb-1 text-[11px] font-medium">项目</div>
              {visibleProjects.map((project) => {
                const active = activeSection === 'project' && activeProject?.path === project.path;
                const mark = marks.get(project.path);
                return (
                  <Button
                    variant="plain"
                    key={project.path}
                    type="button"
                    data-active={active}
                    aria-current={active ? 'page' : undefined}
                    onClick={() => actions.setSettingsSection('project', project.path)}
                    className={settingsNavRow}
                  >
                    <ProjectBadge meta={catalog.projectMeta[project.path]} mark={mark} />
                    <span className="truncate">{project.name}</span>
                  </Button>
                );
              })}
            </div>
          ) : null}
        </nav>

        <div className="border-border text-muted-foreground border-t px-3 py-2.5 text-xs @max-[37rem]/settings:px-2 @max-[37rem]/settings:text-[12px]">
          <div className="flex items-center justify-between">
            <span>本地项目数</span>
            <span className="text-foreground font-medium tabular-nums">{projects.length}</span>
          </div>
        </div>
      </aside>

      <div className={pageSurface}>
        <PageHeader divided={scrolled}>
          <nav aria-label="设置面包屑" className="flex min-w-0 items-center gap-2">
            <span className="text-muted-foreground">设置</span>
            <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
            {editorPage && (
              <>
                <Button
                  variant="plain"
                  className="text-muted-foreground hover:text-foreground"
                  type="button"
                  onClick={() => actions.setSettingsSection('general')}
                >
                  通用
                </Button>
                <ChevronRight className="text-muted-foreground size-3.5 shrink-0" />
              </>
            )}
            <span aria-current="page" className="text-foreground truncate font-medium">
              {sectionTitle}
            </span>
          </nav>
          {['agents', 'orchestration', 'automations'].includes(activeSection) && (
            <span className="mr-3 ml-auto max-w-[40%] truncate text-[13px] font-medium" title={automationHost.name}>
              {automationHost.name}
            </span>
          )}
          <ClosePageButton label="关闭设置" close={actions.closeSettings} />
        </PageHeader>

        <div
          ref={scrollRef}
          onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
          className={cn('min-h-0 flex-1', skillsMcpPage || pluginsPage ? 'overflow-hidden' : 'scrollbar-sleek overflow-y-auto')}
        >
          <div
            className={cn(
              'mx-auto w-full px-6 pt-4 max-[760px]:px-4',
              activeSection === 'agents' ? 'max-w-[960px]' : 'max-w-[784px]',
              skillsMcpPage
                ? 'flex h-full min-h-0 flex-col gap-6 pb-4 @max-[37rem]/settings:gap-2 @max-[37rem]/settings:px-3 @max-[37rem]/settings:py-1 [@media(max-height:27rem)]:gap-2 [@media(max-height:27rem)]:py-1'
                : pluginsPage
                  ? 'h-full'
                  : 'space-y-6 pb-12',
            )}
          >
            {!pluginsPage && (
              <div className="space-y-1">
                <h1 className="text-foreground text-xl font-semibold tracking-tight">{sectionTitle}</h1>
                {activeSection === 'agents' && (
                  <p className="text-muted-foreground text-sm leading-5">管理智能体、默认项、命令与 Token 用量</p>
                )}
                {activeSection === 'orchestration' && (
                  <p className="text-muted-foreground text-sm leading-5">
                    在聊天中输入 /orchestration 和目标。确认分工后，协调者会跟进进度、处理提问，并将结果发回原聊天。
                  </p>
                )}
              </div>
            )}

            {pluginsPage ? (
              <PluginCenter key={shell.settingsTarget} embedded target={shell.settingsTarget} />
            ) : editorPage ? (
              <EditorSettings />
            ) : activeSection === 'remote' ? (
              <RemoteSettings />
            ) : activeSection === 'orchestration' ? (
              <Suspense fallback={null}>
                <OrchestrationSettings />
              </Suspense>
            ) : activeSection === 'automations' ? (
              <div className="space-y-6">
                <SettingsCard title="导航栏">
                  <SettingsRow
                    title="显示自动化按钮"
                    description="在应用导航栏中显示自动化入口"
                    control={
                      <SettingsToggle
                        checked={showAutomations}
                        label="显示自动化按钮"
                        onChange={(shown) => updateRail((prev) => ({ ...prev, showAutomations: shown }))}
                      />
                    }
                  />
                </SettingsCard>
                <SettingsCard title="自动化如何工作">
                  <SettingsRow title="1. 描述任务" description="填写提示词，选择智能体、项目和重复计划。" />
                  <SettingsRow
                    title="2. 按计划启动"
                    description={`由 ${automationHost.name} 存储和调度，错过的任务会按照宽限时间补跑。`}
                  />
                  <SettingsRow title="3. 查看结果" description="在运行记录里查看输出、检查失败原因，或打开对应工作区。" />
                  <SettingsRow
                    icon={<CalendarClock className="size-4" />}
                    title="打开自动化"
                    description="管理任务和运行记录"
                    control={<ChevronRight className="size-4" />}
                    onClick={() => actions.openAutomations()}
                  />
                </SettingsCard>
              </div>
            ) : activeSection === 'general' ? (
              <div className="space-y-6">
                <WindowCloseSettings />
                <SettingsCard title="工作区">
                  <SettingsRow
                    icon={<FolderGit2 className="size-4" />}
                    title="当前工作区文件夹"
                    description={shell.workspace.path || '尚未选择本地项目文件夹'}
                    control={
                      <Button
                        variant="plain"
                        type="button"
                        onClick={() => void actions.chooseProject()}
                        className="border-border bg-background text-foreground hover:bg-accent inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium"
                      >
                        <FolderOpen className="size-3.5" />
                        <span>选择文件夹</span>
                      </Button>
                    }
                  />
                  <SettingsRow
                    icon={<AgentIcon agent={shell.defaultAgent} size={16} />}
                    title="新标签页与分栏默认智能体"
                    description="新建对话或拆分窗格时默认使用的智能体"
                    control={<DefaultAgentSelect compact />}
                  />
                </SettingsCard>

                <SettingsCard id="app-navigation" title="应用导航">
                  {(
                    [
                      { setting: 'showActivity', label: '活动' },
                      ...(isMyGo()
                        ? [
                            ...railDestinations.filter((row) => row.id === 'automations' || localPlugins()),
                            { setting: 'showBoard', label: '工作区板' } as const,
                          ]
                        : []),
                    ] as const
                  ).map(({ setting, label }) => {
                    const title = '显示' + label + '按钮';
                    return (
                      <SettingsRow
                        key={setting}
                        title={title}
                        control={
                          <SettingsToggle
                            label={title}
                            checked={railPreferences[setting]}
                            onChange={(shown) => updateRail((prev) => ({ ...prev, [setting]: shown }))}
                          />
                        }
                      />
                    );
                  })}
                  <SettingsRow
                    title="自动隐藏导航栏"
                    description="将指针移至窗口左侧或用键盘聚焦时展开"
                    control={
                      <SettingsToggle
                        label="自动隐藏导航栏"
                        checked={autoHide}
                        onChange={(hidden) => updateRail((prev) => ({ ...prev, autoHide: hidden }))}
                      />
                    }
                  />
                </SettingsCard>

                <SettingsCard title="标签页">
                  <SettingsRow
                    title="标签页顺序"
                    description="使用 Ctrl+Tab 按最近使用时间或标签栏位置切换"
                    control={
                      <SelectField
                        label="标签页顺序"
                        size="xs"
                        value={shell.tabOrder}
                        options={{ mru: '最近使用', sequential: '标签栏顺序' }}
                        change={(value) => actions.setTabOrder(value === 'sequential' ? 'sequential' : 'mru')}
                        className="w-auto min-w-32"
                      />
                    }
                  />
                  <SettingsRow
                    title="预览标签页"
                    description="单击时复用预览标签页，编辑、双击或固定后保留"
                    control={<SettingsToggle label="预览标签页" checked={shell.previewTabs} onChange={actions.setPreviewTabs} />}
                  />
                </SettingsCard>

                <EditorSettingsLink />
                <SettingsCard title="操作确认">
                  <SettingsRow
                    title="关闭固定的标签页"
                    description="关闭已固定（置顶）的标签页前先弹出确认框"
                    control={
                      <SettingsToggle
                        checked={shell.confirmPinnedTabClose}
                        onChange={actions.setConfirmPinnedTabClose}
                        label="关闭固定的标签页确认"
                      />
                    }
                  />
                  <SettingsRow
                    title="关闭运行中的聊天和终端"
                    description="关闭含排队消息、正在运行的智能体或命令的标签页和窗口前先询问"
                    control={
                      <SettingsToggle
                        checked={shell.confirmRunningClose}
                        onChange={actions.setConfirmRunningClose}
                        label="关闭运行中的聊天确认"
                      />
                    }
                  />
                </SettingsCard>

                <OpenInSettings />
                <WorktreeVisibilitySettings catalog={catalog} />
                {isMyGo() && <AppUpdateSettings />}
                <SettingsCard title="快速导航">
                  <SettingsRow
                    icon={<Plug className="size-4" />}
                    title="技能与 MCP 服务器"
                    description="管理各智能体的本机 MCP 服务器与技能目录"
                    onClick={() => actions.setSettingsSection('skills-mcp')}
                    control={<ChevronRight className="text-muted-foreground size-4" />}
                  />
                  <SettingsRow
                    icon={<Palette className="size-4" />}
                    title="外观与聊天排版"
                    description={`当前主题：${shell.theme === 'dark' ? '深色' : '浅色'} · 字号 ${shell.chatAppearance.fontSize}px`}
                    onClick={() => actions.setSettingsSection('appearance')}
                    control={<ChevronRight className="text-muted-foreground size-4" />}
                  />
                </SettingsCard>
              </div>
            ) : null}

            {activeSection === 'agents' ? (
              <AgentSettingsTabs key={shell.settingsTarget} initial={agentUsage ? 'usage' : 'manage'} />
            ) : null}

            {activeSection === 'chat-voice' ? (
              <div className="flex flex-col gap-6">
                <SettingsCard title="聊天排版">
                  <SettingsRow
                    title="聊天字体大小"
                    description={`范围 ${MIN_CHAT_FONT_SIZE}px – ${MAX_CHAT_FONT_SIZE}px（默认 ${DEFAULT_CHAT_FONT_SIZE}px）`}
                    control={
                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="plain"
                          type="button"
                          tooltip
                          aria-label="减小字号"
                          onClick={() => actions.setChatFontSize('decrease')}
                          className="border-border hover:bg-accent inline-flex size-7 items-center justify-center rounded-md border"
                        >
                          <Minus className="size-3.5" />
                        </Button>
                        <span className="w-11 text-center font-mono text-xs tabular-nums">{shell.chatAppearance.fontSize}px</span>
                        <Button
                          variant="plain"
                          type="button"
                          tooltip
                          aria-label="增大字号"
                          onClick={() => actions.setChatFontSize('increase')}
                          className="border-border hover:bg-accent inline-flex size-7 items-center justify-center rounded-md border"
                        >
                          <Plus className="size-3.5" />
                        </Button>
                      </div>
                    }
                  />
                  <SettingsRow
                    title="对话内容宽度"
                    description="调整消息流与输入框的最大列宽"
                    control={
                      <div className="inline-flex rounded-md bg-(--work-field) p-0.5">
                        {widthOptions.map((opt) => (
                          <Button
                            variant="plain"
                            key={opt.value}
                            type="button"
                            onClick={() => actions.setChatWidth(opt.value)}
                            className={cn(
                              'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                              shell.chatAppearance.width === opt.value
                                ? 'bg-background text-foreground shadow-xs'
                                : 'text-muted-foreground hover:text-foreground',
                            )}
                          >
                            {opt.label}
                          </Button>
                        ))}
                      </div>
                    }
                  />
                  <SettingsRow
                    title="显示“在终端中继续”按钮"
                    description="在对话面板右上角浮动工具栏中显示“在终端中继续”快捷按钮"
                    control={
                      <SettingsToggle
                        checked={shell.showContinueInTerminalButton}
                        onChange={actions.setShowContinueInTerminalButton}
                        label="显示在终端中继续按钮"
                      />
                    }
                  />
                </SettingsCard>
                <VoiceSettings />
              </div>
            ) : null}

            {skillsMcpPage ? <SkillsAndMcpPane /> : null}

            {activeSection === 'links' ? (
              <SettingsCard title="对话中的文件链接">
                <SettingsRow
                  title="单击链接时"
                  description={
                    IS_MAC
                      ? '⌘+单击在应用中打开，⇧⌘+单击使用系统默认应用。'
                      : 'Ctrl+单击在应用中打开，Ctrl+Shift+单击使用系统默认应用。'
                  }
                  control={
                    <SelectField
                      label="单击文件链接时"
                      className="w-auto"
                      size="sm"
                      density="compact"
                      value={fileLinkBehavior}
                      options={{ actions: '显示操作菜单', open: '直接在应用中打开', none: '不执行操作' }}
                      change={(next) => {
                        const value = next as FileLinkClickBehavior;
                        setLinkBehavior(value);
                        setFileLinkClickBehavior(value);
                      }}
                    />
                  }
                />
              </SettingsCard>
            ) : null}

            {activeSection === 'workspace' ? (
              <div className="space-y-6">
                <SettingsCard title="快捷命令">
                  <QuickCommandSettings catalog={catalog} />
                </SettingsCard>
              </div>
            ) : null}

            {activeSection === 'git' ? (
              <div className="flex flex-col gap-5">
                {isMyGo() && !isRemote && (
                  <SettingsCard title="GitHub">
                    <GitHubPromptSetting />
                    {shell.workspace.path && (
                      <SettingsRow
                        title="项目拉取请求"
                        description="为当前项目设置 GitHub 入口、关联仓库和 PR 通知。"
                        control={<ChevronRight className="text-muted-foreground size-4" />}
                        onClick={() => actions.openSettings('project', shell.workspace.path, githubSettingsId)}
                      />
                    )}
                  </SettingsCard>
                )}
                <SettingsCard title="分支与工作树">
                  <BranchPrefixSetting
                    username={
                      catalog.data?.boards.find(
                        (board) =>
                          board.repositoryPath === shell.workspace.path ||
                          board.worktrees.some((tree) => tree.path === shell.workspace.path),
                      )?.gitUsername ?? ''
                    }
                  />
                  <AutoRenameBranchSetting search={q} />
                </SettingsCard>
                <SettingsCard title="源代码管理与审查">
                  <SettingsChoiceRow
                    title="源代码管理分组顺序"
                    description="选择优先显示「更改」或「已暂存更改」。"
                    value={stagedFirst ? 'staged' : 'changes'}
                    options={{ changes: '更改优先', staged: '已暂存优先' }}
                    onChange={(value) => setOrder({ stagedFirst: value === 'staged' })}
                  />
                  <SettingsChoiceRow
                    title="默认对比基准"
                    description="没有上游时使用仓库默认分支。可为各工作树单独设置，不影响 PR 和变基目标。"
                    value={compareUpstream ? 'upstream' : 'default'}
                    options={{ default: '仓库默认', upstream: '分支上游' }}
                    onChange={(value) => setComparePolicy({ compareUpstream: value === 'upstream' })}
                  />
                </SettingsCard>
                <SourceControlAISettings projects={projects} />
              </div>
            ) : null}

            {activeSection === 'appearance' ? (
              <div className="flex flex-col gap-6">
                <SettingsCard title="主题">
                  <ThemeSettings />
                  {localPlugins() && <IconThemeSetting />}
                </SettingsCard>
              </div>
            ) : null}

            {activeSection === 'shortcuts' && <ShortcutSettings search={q} />}

            {activeSection === 'project' && activeProject ? (
              <div key={activeProject.path} className="space-y-6">
                <SettingsCard title="项目信息">
                  <SettingsRow title="项目路径" description={activeProject.path} />
                  <SettingsRow title="当前分支" description={activeProject.branch || '本地文件夹'} />
                </SettingsCard>
                <GitHubSettings path={activeProject.path} />
                <ProjectIconSettings project={activeProject} marks={marks} catalog={catalog} />
                <SettingsCard title="侧边栏">
                  <SettingsRow
                    title="在侧边栏中隐藏"
                    description="隐藏后，此项目的终端和智能体会继续运行。"
                    control={
                      <Switch
                        aria-label={'在侧边栏中隐藏 ' + activeProject.name}
                        checked={!!catalog.projectMeta[activeProject.path]?.hidden}
                        onCheckedChange={(hidden) =>
                          catalog.updateProjectMeta((prev) => ({
                            ...prev,
                            [activeProject.path]: {
                              ...prev[activeProject.path],
                              hidden,
                              hiddenAt: hidden ? Date.now() : undefined,
                            },
                          }))
                        }
                      />
                    }
                  />
                </SettingsCard>
                {activeBoard && <RepositoryBaseSetting board={activeBoard} />}
                {activeProject.branch && <RepositoryAISettings path={activeProject.path} />}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
