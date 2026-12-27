import { Textarea } from '@/chat/ui/textarea';
import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { branchSettingsKey, readBranchSettings } from '@/chat/lib/worktree-naming';
import { useSidebarPreferences } from '@/chat/lib/use-sidebar-preferences';
import { appendCommitVariable, defaultPrompt } from '@/chat/lib/commit-recipe';
import { Button } from '@/chat/ui/button';
import { Switch } from '@/chat/ui/switch';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { PromptVariables } from './commit-recipe-fields';
import { ConfirmDiscard, SaveRecipe } from './source-control-ai-settings';

import branchNameTemplate from '../../../internal/backend/prompts/branch-name-prompt.txt?raw';

const firstPrompt = '修复登录请求超时后无法重试的问题。';
const assistantMessage = '我会检查超时后的按钮状态，修复后补充重试测试。';
const example = branchNameTemplate.trim().replace('{firstPrompt}', firstPrompt).replace('{assistantMessage}', assistantMessage);
const variables = [
  { name: 'basePrompt', description: '', example },
  { name: 'firstPrompt', description: '此工作区或对话的首条用户请求。', example: firstPrompt },
  { name: 'assistantMessage', description: '智能体的初始回复（如有）。', example: assistantMessage },
];

export function AutoRenameBranchSetting({ search }: { search: string }) {
  const [{ autoRenameBranchFromWork, branchNamePrompt }, save] = useSidebarPreferences(branchSettingsKey, readBranchSettings);
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const advanced = expanded || /分支名称命令模板|firstprompt|assistantmessage/.test(search);
  const prompt = draft ?? branchNamePrompt;
  const dirty = prompt !== branchNamePrompt;
  if (draft === branchNamePrompt) setDraft(null);
  return (
    <section className="space-y-3 px-5 py-3">
      {dirty && <ConfirmDiscard />}
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-0.5">
          <label className="text-sm font-medium" htmlFor="git-auto-rename">
            自动重命名分支和工作树
          </label>
          <p className="text-muted-foreground text-xs">
            智能体开始工作时，根据任务重命名自动生成的分支（例如 <code>Nautilus</code>）。已推送和手动命名的分支保持不变。
          </p>
        </div>
        <Switch
          id="git-auto-rename"
          aria-label="自动重命名分支和工作树"
          checked={autoRenameBranchFromWork}
          onCheckedChange={(checked) => save((prev) => ({ ...prev, autoRenameBranchFromWork: checked }))}
        />
      </div>
      <Button
        type="button"
        className="text-muted-foreground -ml-2 h-7 px-2 text-xs"
        size="sm"
        variant="ghost"
        aria-expanded={advanced}
        aria-controls="git-auto-rename-advanced"
        onClick={() => setExpanded(!advanced)}
      >
        高级 <ChevronDown className={advanced ? 'size-3.5 rotate-180 transition-transform' : 'size-3.5 transition-transform'} />
      </Button>
      <div hidden={!advanced} id="git-auto-rename-advanced" className="space-y-2">
        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor="git-auto-rename-branch-name-template">
            分支名称命令模板
          </label>
          <p className="text-muted-foreground text-xs leading-relaxed">
            用 <code>{defaultPrompt}</code> 包含
            <Popover>
              <PopoverTrigger asChild>
                <Button variant="plain" type="button" className="text-foreground inline rounded-sm font-medium underline underline-offset-2">
                  内置提示词
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-[520px] max-w-[calc(100vw-2rem)] p-3">
                <pre className="border-border bg-background max-h-72 overflow-auto rounded-md border px-3 py-2 font-mono text-[11px] whitespace-pre-wrap">
                  {example}
                </pre>
              </PopoverContent>
            </Popover>
            。使用 <code>{'{firstPrompt}'}</code> 和 <code>{'{assistantMessage}'}</code> 提供上下文。生成的中文分支名（例如{' '}
            <code>修复登录超时</code>）将自动添加设置的前缀。
          </p>
        </div>
        <Textarea variant="plain"
          id="git-auto-rename-branch-name-template"
          rows={4}
          value={prompt}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={defaultPrompt}
          className="border-border bg-background text-foreground focus-visible:ring-ring w-full resize-y rounded-md border px-2 py-1.5 font-mono text-xs outline-none focus-visible:ring-1"
        />
        <PromptVariables customVariables={variables} onInsert={(variable) => setDraft(appendCommitVariable(prompt, variable))} />
        <SaveRecipe
          dirty={dirty}
          valid={!!prompt.trim()}
          unsaved={unsaved}
          discard={() => setDraft(null)}
          save={() => {
            setUnsaved(!save((prev) => ({ ...prev, branchNamePrompt: prompt })));
            setDraft(null);
          }}
        />
      </div>
    </section>
  );
}
