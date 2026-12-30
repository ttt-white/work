import { Input } from '@/chat/ui/input';
import { Textarea } from '@/chat/ui/textarea';
import { useEffect, useId, useState } from 'react';
import { Braces, ChevronDown } from 'lucide-react';
import { isMyGo } from 'mygo-runtime';
import { AppService, type CommitMessageRecipe } from '@/mygo';
import { useShell } from '@/chat/store';
import { AGENT_NAMES } from '@/chat/data';
import { AgentIcon } from './AgentIcon';
import { Button } from '@/chat/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { Command, CommandInput, CommandItem, CommandList, CommandEmpty } from '@/chat/ui/command';
import { appendCommitVariable, commitAgents, isCommitAgent, type CommitAgent } from '@/chat/lib/commit-recipe';
import commitMessageTemplate from '../../../internal/backend/prompts/commit-message-prompt.txt?raw';

const preview = commitMessageTemplate
  .trim()
  .replace('{branch}', 'feature/预览提交信息')
  .replace('{stagedFiles}', 'M src/example.ts')
  .replace('{stagedPatch}', 'diff --git a/src/example.ts b/src/example.ts\n+addSourceControlAiPreview()');
const variables = [
  { name: 'basePrompt', description: '', example: preview },
  { name: 'branch', description: '当前源代码管理分支的名称。', example: 'feature/预览提交信息' },
  {
    name: 'stagedFiles',
    description: '用于生成提交信息的已暂存文件列表，每行一个文件。',
    example: 'M src/shared/source-control-ai.ts\nA src/shared/source-control-ai-actions.ts',
  },
  {
    name: 'stagedPatch',
    description: '用于生成提交信息的已暂存 Git 补丁。',
    example: 'diff --git a/src/app.ts b/src/app.ts\n+addActionRecipeDefaults()',
  },
  {
    name: 'linkedIssue',
    description: '与工作区关联的 GitHub 议题编号。未关联时为空，单独写入 Fixes #{linkedIssue} 会变成 Fixes #。',
    example: '123',
  },
];

export function AgentPicker({
  agent,
  pick,
  disabled,
  onDefault,
}: {
  agent: string;
  pick: (value: CommitAgent) => void;
  disabled?: boolean;
  onDefault?: () => void;
}) {
  const { shell } = useShell();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [navigating, setNavigating] = useState(false);
  const options = commitAgents.filter((id) => shell.available.includes(id));
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setQuery('');
      setNavigating(false);
    }
  };
  const selected = isCommitAgent(agent) ? agent : null;
  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          disabled={disabled}
          aria-label={selected ? '选择智能体，' + AGENT_NAMES[selected] : '选择智能体'}
          className="w-full min-w-0"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
            if (e.key === 'ArrowDown' || (e.key.length === 1 && e.key.trim())) {
              e.preventDefault();
              setQuery(e.key === 'ArrowDown' ? '' : e.key);
              changeOpen(true);
            }
          }}
        >
          {selected && <AgentIcon agent={selected} size={14} className="size-3.5 shrink-0" />}
          <span className="min-w-0 flex-1 truncate text-left">{selected ? AGENT_NAMES[selected] : '选择智能体'}</span>
          <ChevronDown className="text-muted-foreground size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        aria-label="选择智能体"
        align="start"
        tone="menu"
        collisionPadding={8}
        className="z-[110] w-64 max-w-[calc(100vw-1rem)]"
      >
        <Command
          loop
          surface="menu"
          shouldFilter={false}
          onKeyDown={(e) => {
            if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) setNavigating(true);
          }}
          onPointerMove={() => setNavigating(true)}
          className="h-auto max-h-[calc(var(--radix-popover-content-available-height)-14px)]"
        >
          <CommandInput
            variant="menu"
            placeholder="搜索智能体…"
            aria-label="搜索智能体"
            spellCheck={false}
            value={query}
            onValueChange={setQuery}
            wrapperClassName="mx-1 mt-0.5 mb-1.5 h-8 shrink-0 rounded-md border border-input bg-background px-3 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50"
            className="text-form"
          />
          <CommandList>
            {onDefault && (!query.trim() || '使用默认智能体 default'.includes(query.trim().toLowerCase())) && (
              <CommandItem
                value="default"
                onSelect={() => {
                  onDefault();
                  changeOpen(false);
                }}
                className="h-9 cursor-pointer rounded-md px-2.5 text-[13px]"
              >
                使用默认智能体
              </CommandItem>
            )}
            <CommandEmpty className="py-2 text-xs">
              {shell.catalogBusy ? '正在查找智能体…' : options.length ? '没有匹配的智能体' : '没有可用的智能体'}
            </CommandEmpty>
            {options
              .filter((id) => id.includes(query.trim().toLowerCase()))
              .map((id) => (
                <CommandItem
                  key={id}
                  value={id}
                  onSelect={() => {
                    pick(id);
                    changeOpen(false);
                  }}
                  className={
                    'h-9 cursor-pointer gap-2 rounded-md px-2.5 text-[13px] ' +
                    (!navigating && !query.trim()
                      ? 'data-[selected=true]:text-foreground data-[selected=true]:bg-transparent'
                      : '')
                  }
                >
                  <AgentIcon agent={id} size={15} className="size-[15px] shrink-0" />
                  {AGENT_NAMES[id]}
                </CommandItem>
              ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

// Keep validation and execution on the same Go parser. Ignore obsolete results
// when the user edits the arguments, reopens a dialog or changes agents.
export function useCommitValidation({ agent, agentArgs, prompt }: CommitMessageRecipe) {
  const { shell } = useShell();
  const ready = isCommitAgent(agent) && shell.available.includes(agent);
  const [result, setResult] = useState<{ key: string; error: string }>();
  const key = JSON.stringify([agent, agentArgs, prompt]);
  const simple = !agentArgs.trim() && prompt === '{basePrompt}';
  useEffect(() => {
    if (!ready || simple || !prompt.trim() || !isMyGo()) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void AppService.validateCommitMessageRecipe
        .with({ signal: ctrl.signal })({ agent, agentArgs, prompt })
        .then(
          () => {
            if (!ctrl.signal.aborted) setResult({ key, error: '' });
          },
          (e: unknown) => {
            if (!ctrl.signal.aborted) setResult({ key, error: e instanceof Error ? e.message : '请检查 CLI 参数和提示词模板' });
          },
        );
    }, 90);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [ready, agent, agentArgs, prompt, key, simple]);
  if (!ready) return { valid: false, error: shell.catalogBusy ? '' : '当前智能体不可用，请选择可用的智能体' };
  if (!prompt.trim()) return { valid: false, error: '请输入提示词模板' };
  if (simple || !isMyGo()) return { valid: true, error: '' };
  return { valid: result?.key === key && !result.error, error: result?.key === key ? result.error : '' };
}

export function CommitRecipeFields({
  value,
  setValue,
  settings = false,
  inherited,
}: {
  value: CommitMessageRecipe;
  setValue: (value: CommitMessageRecipe) => void;
  settings?: boolean;
  inherited?: CommitMessageRecipe | undefined;
}) {
  const id = useId();
  return (
    <div className={settings ? 'grid min-w-0 gap-3' : 'min-w-0 space-y-4'}>
      {!settings && (
        <div className="space-y-2">
          <span className="block text-xs font-medium">智能体</span>
          <AgentPicker agent={value.agent} pick={(agent) => setValue({ ...value, agent })} />
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor={id + '-args'} className="block text-xs font-medium">
          {settings ? '参数' : 'CLI 参数'}
        </label>
        <Input
          surface="plain"
          id={id + '-args'}
          disabled={!!inherited}
          value={inherited ? '' : value.agentArgs}
          spellCheck={false}
          placeholder={inherited?.agentArgs || (settings ? '--flag value' : '--model sonnet')}
          onChange={(e) => setValue({ ...value, agentArgs: e.target.value })}
          className="disabled:bg-muted/40 border-input dark:bg-input/30 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full min-w-0 rounded-md border bg-transparent px-3 py-1 font-mono text-xs shadow-xs outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed md:text-xs"
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={id + '-prompt'} className="block text-xs font-medium">
          提示词模板
        </label>
        <Textarea
          variant="plain"
          id={id + '-prompt'}
          rows={settings ? 3 : 8}
          disabled={!!inherited}
          placeholder={inherited?.prompt}
          spellCheck={false}
          value={inherited ? '' : value.prompt}
          onChange={(e) => setValue({ ...value, prompt: e.target.value })}
          className="disabled:bg-muted/40 placeholder:text-muted-foreground border-border bg-background text-foreground focus-visible:ring-ring box-border w-full max-w-full min-w-0 resize-y rounded-md border px-2.5 py-2 font-mono text-xs outline-none focus-visible:ring-1 disabled:cursor-not-allowed"
        />
        <PromptVariables
          disabled={!!inherited}
          onInsert={(name) => setValue({ ...value, prompt: appendCommitVariable(value.prompt, name) })}
        />
      </div>
    </div>
  );
}

export function PromptVariables({
  customVariables,
  defaultPreview,
  disabled = false,
  onInsert,
}: {
  customVariables?: typeof variables;
  defaultPreview?: string;
  disabled?: boolean;
  onInsert: (name: string) => void;
}) {
  const items =
    customVariables ??
    (defaultPreview === undefined
      ? variables
      : [
          {
            name: 'basePrompt',
            description: '',
            example: defaultPreview,
          },
        ]);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-muted-foreground inline-flex items-center gap-1 text-[11px]">
        <Braces className="size-3" />
        变量
      </span>
      {items.map(({ name, description, example }) => (
        <Button
          key={name}
          title={[description && `{${name}} ${description}\n示例`, example, name === 'linkedIssue' && '此工作区：（空）']
            .filter(Boolean)
            .join('\n')}
          type="button"
          variant="ghost"
          disabled={disabled}
          size="xs"
          className="h-5 rounded px-1.5 font-mono text-[10px]"
          onClick={() => onInsert(name)}
        >
          {'{' + name + '}'}
        </Button>
      ))}
    </div>
  );
}
