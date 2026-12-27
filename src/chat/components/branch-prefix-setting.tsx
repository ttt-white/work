import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { useId } from 'react';
import { useSidebarPreferences } from '@/chat/lib/use-sidebar-preferences';
import {
  branchSettingsKey,
  readBranchSettings,
  prefixStrategies,
  normalizeBranchPrefix,
  invalidBranchPrefix,
  type BranchPrefix,
} from '@/chat/lib/worktree-naming';

export function BranchPrefixSetting({ username }: { username: string }) {
  const id = useId();
  const [{ branchPrefix, branchPrefixCustom }, setSettings] = useSidebarPreferences(branchSettingsKey, readBranchSettings);
  const inferred = branchPrefix === 'git-username';
  const value = inferred ? username : branchPrefixCustom;
  const normalized = normalizeBranchPrefix(value);
  const invalid = invalidBranchPrefix(value, /Windows/.test(navigator.userAgent));
  return (
    <section className="space-y-3 px-5 py-3">
      <div className="space-y-0.5">
        <label className="text-sm font-medium" htmlFor={branchPrefix === 'none' ? undefined : id}>
          分支前缀
        </label>
        <p className="text-muted-foreground text-xs">使用你的 Git 用户名、自定义前缀或不使用前缀。</p>
      </div>
      <div
        className="border-border/50 flex w-fit max-w-full flex-wrap gap-1 rounded-md border p-1"
        role="group"
        aria-label="分支前缀"
      >
        {(Object.keys(prefixStrategies) as BranchPrefix[]).map((key) => (
          <Button variant="plain"
            key={key}
            type="button"
            className="text-muted-foreground hover:text-foreground aria-pressed:bg-accent aria-pressed:text-accent-foreground grow rounded-sm px-3 py-1 text-sm transition-colors aria-pressed:font-medium"
            aria-pressed={branchPrefix === key}
            onClick={() => setSettings((prev) => ({ ...prev, branchPrefix: key }))}
          >
            {prefixStrategies[key]}
          </Button>
        ))}
      </div>
      {branchPrefix !== 'none' && (
        <>
          <Input surface="plain"
            id={id}
            className="border-input bg-background focus-visible:ring-ring/50 h-9 w-full max-w-xs rounded-md border px-3 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
            value={value}
            readOnly={inferred}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              const next = event.target.value;
              setSettings((prev) => ({ ...prev, branchPrefixCustom: next }));
            }}
            placeholder={inferred ? '未配置 Git 用户名' : '例如 feature'}
            aria-invalid={invalid}
            aria-describedby={id + '-hint'}
          />
          <p id={id + '-hint'} className="text-muted-foreground min-h-4 text-xs break-all" aria-live="polite">
            {invalid ? (
              <span className="text-destructive">{'前缀不能包含空格或 ~ ^ : ? * [ \\ 等特殊字符'}</span>
            ) : normalized ? (
              '分支将命名为 ' + normalized + '/feature'
            ) : value.trim() ? (
              '将不使用前缀'
            ) : null}
          </p>
        </>
      )}
    </section>
  );
}
