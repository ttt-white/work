import { Textarea } from '@/chat/ui/textarea';
import { useState } from 'react';
import { SettingsDisclosure, SettingsRow } from '../../settings/components/settings-layout';
import { branchSettingsKey, readBranchSettings } from '@/chat/features/workspace/lib/worktree-naming';
import { useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import { appendCommitVariable, defaultPrompt } from '@/chat/features/source-control/lib/commit-recipe';
import { Button } from '@/chat/ui/button';
import { Switch } from '@/chat/ui/switch';
import { Popover, PopoverContent, PopoverTrigger } from '@/chat/ui/popover';
import { PromptVariables } from './commit-recipe-fields';
import { ConfirmDiscard, SaveRecipe } from './source-control-ai-settings';

import branchNameTemplate from '../../../../../internal/backend/assets/prompts/branch-name-prompt.txt?raw';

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
  const [draft, setDraft] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const matchesTemplate = /分支名称命令模板|firstprompt|assistantmessage/.test(search);
  const prompt = draft ?? branchNamePrompt;
  const dirty = prompt !== branchNamePrompt;
  if (draft === branchNamePrompt) setDraft(null);
  return (
    <>
      {dirty && <ConfirmDiscard />}
      <SettingsRow
        title={<label htmlFor="git-auto-rename">自动重命名分支和工作树</label>}
        description="智能体开始工作时，根据任务重命名自动生成的分支。已推送或手动命名的分支保持不变。"
        control={
          <Switch
            id="git-auto-rename"
            checked={autoRenameBranchFromWork}
            onCheckedChange={(checked) => save((prev) => ({ ...prev, autoRenameBranchFromWork: checked }))}
          />
        }
      />
      <SettingsDisclosure
        key={String(matchesTemplate)}
        defaultOpen={matchesTemplate}
        title="分支名称命令模板"
        summary={dirty ? '未保存' : branchNamePrompt === defaultPrompt ? '内置模板' : '自定义'}
      >
        <p className="text-muted-foreground text-xs leading-relaxed wrap-anywhere">
          用 <code>{defaultPrompt}</code> 引用
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="plain"
                type="button"
                className="text-foreground inline rounded-sm font-medium underline underline-offset-2"
              >
                内置提示词
              </Button>
            </PopoverTrigger>
            <PopoverContent aria-label="内置分支名称提示词" align="start" className="w-[520px] max-w-[calc(100vw-2rem)] p-3">
              <pre className="border-border bg-background max-h-72 overflow-auto rounded-md border px-3 py-2 font-mono text-[11px] whitespace-pre-wrap">
                {example}
              </pre>
            </PopoverContent>
          </Popover>
          ，用 <code>{'{firstPrompt}'}</code> 和 <code>{'{assistantMessage}'}</code>{' '}
          引入首条请求和智能体的初始回复。生成的分支名会自动加上所选前缀。
        </p>
        <Textarea
          variant="plain"
          aria-label="分支名称命令模板"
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
      </SettingsDisclosure>
    </>
  );
}
