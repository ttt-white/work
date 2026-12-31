import { useSidebarPreferences } from '@/chat/shared/lib/use-sidebar-preferences';
import {
  branchSettingsKey,
  invalidBranchPrefix,
  normalizeBranchPrefix,
  prefixStrategies,
  readBranchSettings,
} from '@/chat/features/workspace/lib/worktree-naming';
import { Input } from '@/chat/ui/input';
import { useId } from 'react';
import { SettingsChoiceRow } from '../../settings/components/settings-layout';

export function BranchPrefixSetting({ username }: { username: string }) {
  const hint = useId();
  const [{ branchPrefix, branchPrefixCustom }, setSettings] = useSidebarPreferences(branchSettingsKey, readBranchSettings);
  const value = branchPrefix === 'git-username' ? username : branchPrefix === 'custom' ? branchPrefixCustom : '';
  const normalized = normalizeBranchPrefix(value);
  const invalid = invalidBranchPrefix(value, /Windows/.test(navigator.userAgent));
  return (
    <SettingsChoiceRow
      title="分支前缀"
      description={
        <span id={hint} aria-live="polite">
          {invalid ? (
            <span className="text-destructive">{'前缀不能包含空格或 ~ ^ : ? * [ \\ 等特殊字符'}</span>
          ) : normalized ? (
            <>
              新分支示例 <code>{normalized}/feature</code>
            </>
          ) : branchPrefix === 'git-username' ? (
            '未配置 Git 用户名，新分支将不使用前缀。'
          ) : (
            '新分支将不使用前缀。'
          )}
        </span>
      }
      options={prefixStrategies}
      value={branchPrefix}
      onChange={(next) => setSettings((prev) => ({ ...prev, branchPrefix: next }))}
    >
      {branchPrefix === 'custom' && (
        <Input
          surface="background"
          density="compact"
          aria-label="自定义分支前缀"
          aria-invalid={invalid}
          aria-describedby={hint}
          value={branchPrefixCustom}
          autoComplete="off"
          spellCheck={false}
          placeholder="例如 feature"
          onChange={(event) => {
            const next = event.target.value;
            setSettings((prev) => ({ ...prev, branchPrefixCustom: next }));
          }}
        />
      )}
    </SettingsChoiceRow>
  );
}
