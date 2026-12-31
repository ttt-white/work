import { Textarea } from '@/chat/ui/textarea';
import {
  recoveryActions,
  readRecoveryRecipe,
  recoveryKey,
  recoveryLabels,
  recoveryPromptPreview,
  type RecoveryAction,
  type RecoveryRecipe,
} from '@/chat/features/source-control/lib/git-recovery';
import type { AgentId, AgentSelection } from '@/chat/types';
import { AGENT_NAMES } from '@/chat/data';
import { AgentIcon } from '../../agents/components/agent-icon';
import { SettingsCard, SettingsDisclosure, SettingsRow } from '../../settings/components/settings-layout';
import { SourceControlModelPicker } from '../../agents/components/model-picker';
import * as AlertDialog from '@/chat/ui/alert-dialog-base';
import { Info } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useShell } from '@/chat/store';
import { Button } from '@/chat/ui/button';
import { Switch } from '@/chat/ui/switch';
import { readSidebarPreference, useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import {
  appendCommitVariable,
  defaultPrompt,
  globalAIKey,
  isCommitAgent,
  readCommitRecipe,
  readCommitSettings,
  readRepositoryAI,
  repositoryAIKey,
  resolveCommitRecipe,
} from '@/chat/features/source-control/lib/commit-recipe';
import { AgentPicker, CommitRecipeFields, PromptVariables, useCommitValidation } from './commit-recipe-fields';
import { SourceControlSelect } from './source-control-select';
import type { CommitMessageRecipe } from '@/mygo';

type Project = { path: string; name: string; branch: string };
const target = 'repository-source-control-ai-commit-message';

export function ConfirmDiscard() {
  const { actions } = useShell();
  const [open, setOpen] = useState(false);
  const pending = useRef<((allow: boolean) => void) | null>(null);
  const settle = (allow: boolean) => {
    const resolve = pending.current;
    pending.current = null;
    setOpen(false);
    resolve?.(allow);
  };
  useLayoutEffect(() => {
    const unregister = actions.guardSettingsLeave(
      () =>
        new Promise<boolean>((resolve) => {
          if (pending.current) {
            resolve(false);
            return;
          }
          pending.current = resolve;
          setOpen(true);
        }),
    );
    return () => {
      unregister();
      pending.current?.(false);
      pending.current = null;
    };
  }, [actions]);
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) settle(false);
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-[115] bg-black/35" />
        <AlertDialog.Content
          onKeyDown={(e) => e.stopPropagation()}
          className="work-dialog fixed top-1/2 left-1/2 z-[116] grid w-[calc(100%-2rem)] max-w-md -translate-1/2 gap-4 p-4 outline-none"
        >
          <div className="space-y-2">
            <AlertDialog.Title className="text-sm font-semibold">放弃未保存的 AI 设置？</AlertDialog.Title>
            <AlertDialog.Description className="text-muted-foreground text-xs">
              你有未保存的 AI 设置，离开后这些设置将被放弃
            </AlertDialog.Description>
          </div>
          <div className="flex justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button size="sm" variant="outline">
                取消
              </Button>
            </AlertDialog.Cancel>
            <AlertDialog.Action asChild>
              <Button size="sm" variant="destructive" onClick={() => settle(true)}>
                放弃
              </Button>
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function RepoOverrides({ projects, action }: { projects: Project[]; action?: RecoveryAction }) {
  const { actions } = useShell();
  const [, refresh] = useState(0);
  const prefix = action ? recoveryKey(action) + ':' : repositoryAIKey('');
  const section = action ? 'repository-source-control-ai-' + recoveryLabels[action].id : target;
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(prefix)) refresh((previous) => previous + 1);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [prefix]);
  const overrides = projects.filter(
    (project) =>
      project.branch &&
      (action
        ? readSidebarPreference(recoveryKey(action, project.path), readRecoveryRecipe).configured
        : readSidebarPreference(repositoryAIKey(project.path), readRepositoryAI).override),
  );
  const first = overrides[0];
  if (!first) return null;
  const details = [
    '仓库覆盖',
    ...overrides.slice(0, 5).map((project) => `${project.name}：智能体, ${action ? '模型' : 'CLI 参数'}, 命令模板`),
    ...(overrides.length > 5 ? [`+${overrides.length - 5} 更多`] : []),
  ].join('\n');
  return (
    <div className="bg-muted/40 text-muted-foreground flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md px-2 py-1.5 text-[11px] leading-4">
      <span tabIndex={0} title={details} className="inline-flex min-w-0 items-start gap-1.5">
        <Info className="mt-px size-3 shrink-0" />
        全局保存不会更改 {overrides.length} 个拥有自己配置的仓库
      </span>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="h-auto p-0 text-[11px]"
        onClick={() => actions.openSettings('project', first.path, section)}
      >
        {overrides.length === 1 ? '评审' : '先审查'}
      </Button>
    </div>
  );
}

function RecipeLayout({
  id,
  title,
  description,
  agent,
  picker,
  dirty,
  mode,
  inherited,
  recipe,
  children,
}: {
  id: string;
  title: string;
  description: string;
  agent: AgentId | null;
  picker: ReactNode;
  dirty: boolean;
  mode: ReactNode;
  inherited: boolean;
  recipe: { prompt: string; agentArgs?: string };
  children: ReactNode;
}) {
  if (!mode) {
    return (
      <div id={id} tabIndex={-1} className="scroll-mt-8 outline-none">
        <SettingsDisclosure
          title={title}
          description={description}
          defaultOpen={dirty}
          summary={
            dirty ? (
              '未保存'
            ) : agent ? (
              <>
                <AgentIcon agent={agent} />
                {AGENT_NAMES[agent]}
              </>
            ) : (
              '选择智能体'
            )
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium">智能体</span>
            <div className="w-[220px] max-w-full">{picker}</div>
          </div>
          {children}
        </SettingsDisclosure>
      </div>
    );
  }
  return (
    <div
      id={id}
      tabIndex={-1}
      className="border-border @container/recipe flex scroll-mt-8 flex-col gap-3 rounded-md border p-3 outline-none"
    >
      <div className="flex flex-col gap-3 @min-[480px]/recipe:flex-row @min-[480px]/recipe:items-start @min-[480px]/recipe:justify-between">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-foreground text-xs font-medium">{title}</p>
          <p className="text-muted-foreground text-[11px]">{description}</p>
          <div className="text-muted-foreground flex flex-wrap gap-x-2 gap-y-1 text-[11px]">
            <span>{inherited ? '使用全局设置' : '已为此仓库自定义'}</span>
            <span>{!inherited ? '仓库自定义提示词' : recipe.prompt === defaultPrompt ? '默认提示词' : '全局自定义提示词'}</span>
            {recipe.agentArgs !== undefined && (
              <span>{!recipe.agentArgs.trim() ? '无参数' : inherited ? '全局自定义参数' : '仓库自定义参数'}</span>
            )}
          </div>
        </div>
        {mode}
      </div>
      <div className="flex flex-col gap-2">
        <p className="text-muted-foreground text-[11px]">智能体</p>
        {picker}
      </div>
      {children}
    </div>
  );
}

type TextFields = Pick<CommitMessageRecipe, 'agentArgs' | 'prompt'>;
function RecipeEditor({
  recipe,
  inherited,
  onAgent,
  save,
  note,
  mode,
  visible = true,
}: {
  recipe: CommitMessageRecipe;
  inherited?: CommitMessageRecipe | undefined;
  onAgent: (agent: string) => boolean;
  save: (draft: Partial<TextFields>) => boolean;
  note?: ReactNode;
  mode?: ReactNode;
  visible?: boolean;
}) {
  const { shell } = useShell();
  const [draft, setDraft] = useState<Partial<TextFields>>({});
  const [unsaved, setUnsaved] = useState(false);
  const { current } = resolveCommitRecipe(recipe, readCommitRecipe(null), shell.defaultAgent, shell.available);
  const value = { ...current, ...draft };
  const { valid, error } = useCommitValidation(value);
  const dirty = value.agentArgs !== recipe.agentArgs || value.prompt !== recipe.prompt;
  // A save from another window can satisfy one edited field. Retire that
  // field so a later update cannot resurrect the old draft.
  if (draft.prompt === recipe.prompt || draft.agentArgs === recipe.agentArgs) {
    const next = { ...draft };
    if (next.prompt === recipe.prompt) delete next.prompt;
    if (next.agentArgs === recipe.agentArgs) delete next.agentArgs;
    setDraft(next);
  }
  const change = (next: CommitMessageRecipe) => {
    const patch: Partial<TextFields> = {};
    if (next.agentArgs !== recipe.agentArgs) patch.agentArgs = next.agentArgs;
    if (next.prompt !== recipe.prompt) patch.prompt = next.prompt;
    setDraft(patch);
  };
  const picker = (
    <AgentPicker
      agent={value.agent}
      disabled={!!inherited}
      pick={(agent) => setUnsaved(!onAgent(agent))}
      onDefault={() => setUnsaved(!onAgent(''))}
    />
  );
  return (
    <>
      {dirty && <ConfirmDiscard />}
      {visible && (
        <RecipeLayout
          id={mode ? target : 'source-control-ai-commit-message'}
          title="提交信息"
          description="根据已暂存的更改生成提交信息"
          agent={isCommitAgent(value.agent) ? value.agent : null}
          picker={picker}
          dirty={dirty}
          mode={mode}
          inherited={!!inherited}
          recipe={recipe}
        >
          <CommitRecipeFields settings value={value} inherited={inherited} setValue={change} />
          {!inherited && (
            <>
              {error && (
                <p role="alert" className="text-destructive text-xs">
                  {error}
                </p>
              )}
              {note}
              <SaveRecipe
                dirty={dirty}
                unsaved={unsaved}
                valid={valid}
                discard={() => setDraft({})}
                save={() => {
                  setUnsaved(!save(draft));
                  setDraft({});
                }}
              />
            </>
          )}
        </RecipeLayout>
      )}
    </>
  );
}

export function SourceControlAISettings({ projects }: { projects: Project[] }) {
  const [global, setGlobal] = useSidebarPreferences(globalAIKey, readCommitSettings);
  return (
    <SettingsCard id="source-control-ai" title="AI 操作">
      <SettingsRow
        title={<label htmlFor="source-control-ai-enabled">显示源代码控制 AI 操作</label>}
        description="默认使用首选智能体。可在项目设置中单独指定智能体和提示词模板。"
        control={
          <Switch
            id="source-control-ai-enabled"
            checked={global.enabled}
            onCheckedChange={(enabled) => setGlobal((prev) => ({ ...prev, enabled }))}
          />
        }
      />
      <RecipeEditor
        visible={global.enabled}
        recipe={global.recipe}
        onAgent={(agent) => setGlobal((prev) => ({ ...prev, recipe: { ...prev.recipe, agent }, followDefault: !agent }))}
        save={(draft) => setGlobal((prev) => ({ ...prev, recipe: { ...prev.recipe, ...draft } }))}
        note={<RepoOverrides projects={projects} />}
      />
      {recoveryActions.map((action) => (
        <RecoverySettings key={action} action={action} projects={projects} visible={global.enabled} />
      ))}
    </SettingsCard>
  );
}

export function RepositoryAISettings({ path }: { path: string }) {
  const [global] = useSidebarPreferences(globalAIKey, readCommitSettings);
  const [local, setLocal] = useSidebarPreferences(repositoryAIKey(path), readRepositoryAI);
  const changeMode = (mode: string) =>
    setLocal((prev) => ({
      ...prev,
      ...(mode === 'override' ? global.recipe : readCommitRecipe(null)),
      override: mode === 'override',
    }));
  return (
    <section id="repository-source-control-ai" className="space-y-3">
      <h3 className="text-sm font-medium">源代码控制 AI</h3>
      <div className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div className="min-w-44 flex-1 space-y-1">
          <p className="text-sm">显示源代码控制 AI 操作</p>
          <p className="text-muted-foreground text-xs">
            为此仓库显示 AI 按钮。其他功能使用各自的设置。全局默认值为{global.enabled ? '显示' : '隐藏'}。
          </p>
        </div>
        <div className="w-[150px]">
          <SourceControlSelect
            label="显示源代码控制 AI 操作"
            value={local.enabled === undefined ? 'inherit' : local.enabled ? 'on' : 'off'}
            options={{ inherit: '使用全局', on: '显示', off: '隐藏' }}
            onChange={(mode) => setLocal((prev) => ({ ...prev, enabled: mode === 'inherit' ? undefined : mode === 'on' }))}
          />
        </div>
      </div>
      <p className="text-xs font-medium">操作方案</p>
      <RecipeEditor
        key={String(local.override)}
        recipe={local.override ? readCommitRecipe(local) : global.recipe}
        inherited={local.override ? undefined : global.recipe}
        onAgent={(agent) => setLocal((prev) => ({ ...prev, agent }))}
        save={(draft) => setLocal((prev) => ({ ...prev, ...draft }))}
        mode={
          <div className="w-full shrink-0 @min-[480px]/recipe:w-[150px]">
            <SourceControlSelect
              label="提交信息"
              value={local.override ? 'override' : 'inherit'}
              options={{ inherit: '使用全局', override: '定制' }}
              onChange={changeMode}
            />
          </div>
        }
      />
      {recoveryActions.map((action) => (
        <RecoverySettings key={action} action={action} path={path} />
      ))}
    </section>
  );
}

export function SaveRecipe({
  dirty,
  unsaved,
  valid,
  discard,
  save,
}: {
  dirty: boolean;
  unsaved: boolean;
  valid: boolean;
  discard: () => void;
  save: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <p role="status" className="text-muted-foreground text-[11px]">
        {dirty ? '未保存的更改' : unsaved ? '存储不可用，预设仅在本次运行中生效' : '已保存'}
      </p>
      <div className="flex items-center gap-2">
        {dirty && (
          <Button type="button" size="xs" variant="ghost" onClick={discard}>
            放弃
          </Button>
        )}
        <Button type="button" size="xs" variant="secondary" disabled={!dirty || !valid} onClick={save}>
          保存
        </Button>
      </div>
    </div>
  );
}
function RecoverySettings({
  action,
  projects,
  path,
  visible = true,
}: {
  action: RecoveryAction;
  projects?: Project[];
  path?: string;
  visible?: boolean;
}) {
  const [global] = useSidebarPreferences(recoveryKey(action), readRecoveryRecipe);
  const [saved, write] = useSidebarPreferences(recoveryKey(action, path), readRecoveryRecipe);
  const inherited = !!path && !saved.configured;
  return (
    <RecoverySettingsCard
      key={String(inherited)}
      action={action}
      recipe={inherited ? global : saved}
      inherited={inherited}
      update={(patch) => write((previous) => ({ ...previous, ...patch, configured: true }))}
      visible={visible}
      mode={
        path && (
          <div className="w-full shrink-0 @min-[480px]/recipe:w-[150px]">
            <SourceControlSelect
              label={recoveryLabels[action].title}
              value={inherited ? 'inherit' : 'override'}
              options={{ inherit: '使用全局', override: '定制' }}
              onChange={(value) => write(value === 'override' ? { ...global, configured: true } : readRecoveryRecipe(null))}
            />
          </div>
        )
      }
      note={projects && <RepoOverrides projects={projects} action={action} />}
    />
  );
}
function RecoverySettingsCard({
  action,
  recipe,
  inherited,
  update,
  mode,
  note,
  visible,
}: {
  action: RecoveryAction;
  recipe: RecoveryRecipe;
  inherited: boolean;
  update: (patch: Partial<RecoveryRecipe>) => boolean;
  mode: ReactNode;
  note: ReactNode;
  visible: boolean;
}) {
  const { shell, actions } = useShell();
  const [draft, setDraft] = useState<{ prompt?: string; selection?: AgentSelection }>({});
  const [unsaved, setUnsaved] = useState(false);
  const meta = recoveryLabels[action];
  const id = (mode ? 'repository-' : '') + 'source-control-ai-' + meta.id;
  const agent =
    recipe.agent ||
    (shell.available.includes(shell.defaultAgent) ? shell.defaultAgent : (shell.available[0] ?? shell.defaultAgent));
  const selection = draft.selection ?? recipe.selection;
  const prompt = draft.prompt ?? recipe.prompt;
  const fields: typeof draft = {};
  if (prompt !== recipe.prompt) fields.prompt = prompt;
  if (draft.selection && JSON.stringify(draft.selection) !== JSON.stringify(recipe.selection)) fields.selection = draft.selection;
  const dirty = !!fields.selection || fields.prompt !== undefined;
  if (Object.keys(fields).length !== Object.keys(draft).length) setDraft(fields);
  function pick(next: RecoveryRecipe['agent']) {
    if (recipe.agent === next && next) return;
    setUnsaved(!update({ agent: next, selection: null }));
    setDraft((prev) => (prev.prompt === undefined ? {} : { prompt: prev.prompt }));
  }
  const picker = (
    <SourceControlModelPicker
      available={shell.available}
      catalog={shell.catalog}
      catalogBusy={shell.catalogBusy}
      catalogWarning={shell.catalogWarning}
      refreshModels={actions.refreshModels}
      disabled={inherited}
      agent={agent}
      selections={selection ? { [agent]: selection } : {}}
      onAgentChange={pick}
      onDefault={() => pick('')}
      onSelectionChange={(id, choice) => {
        if (recipe.agent !== id) pick(id);
        setDraft((prev) => ({ ...prev, selection: choice }));
      }}
    />
  );
  return (
    <>
      {dirty && <ConfirmDiscard />}
      {visible && (
        <RecipeLayout
          id={id}
          title={meta.title}
          description={meta.description}
          agent={agent}
          picker={picker}
          dirty={dirty}
          mode={mode}
          inherited={inherited}
          recipe={recipe}
        >
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={id + '-template'} className="block text-xs font-medium">
              提示词模板
            </label>
            <Textarea
              variant="plain"
              id={id + '-template'}
              rows={3}
              disabled={inherited}
              spellCheck={false}
              value={inherited ? '' : prompt}
              placeholder={inherited ? recipe.prompt : undefined}
              onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
              className="disabled:bg-muted/40 placeholder:text-muted-foreground border-border bg-background text-foreground focus-visible:ring-ring box-border w-full max-w-full min-w-0 resize-y rounded-md border px-2.5 py-2 font-mono text-xs outline-none focus-visible:ring-1 disabled:cursor-not-allowed"
            />
            <PromptVariables
              defaultPreview={recoveryPromptPreview(action)}
              disabled={inherited}
              onInsert={(name) => setDraft({ ...draft, prompt: appendCommitVariable(prompt, name) })}
            />
          </div>
          {!inherited && (
            <>
              {note}
              <SaveRecipe
                dirty={dirty}
                unsaved={unsaved}
                valid={!!prompt.trim()}
                discard={() => setDraft({})}
                save={() => {
                  setUnsaved(!update(fields));
                  setDraft({});
                }}
              />
            </>
          )}
        </RecipeLayout>
      )}
    </>
  );
}
