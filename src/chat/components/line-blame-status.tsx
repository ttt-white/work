import { Button } from '@/chat/ui/button';
import { GitCommitHorizontal } from 'lucide-react';
import { blameDetails, blameLabel } from '@/chat/lib/line-blame';
import { useLineAttribution } from '@/chat/lib/use-status-items';
import { useShell } from '@/chat/store';

export function LineBlameStatus({ tabId }: { tabId: string | undefined }) {
  const state = useLineAttribution();
  const { actions, shell } = useShell();
  if (!state || state.tabId !== tabId || shell.settingsOpen) return null;
  const { commit, stale } = state;
  const summary = blameLabel(commit);
  return (
    <Button variant="plain"
      type="button"
      title={commit ? blameDetails(commit).join('\n') + (stale ? '' : '\n点击打开该提交') : summary}
      data-line-attribution=""
      disabled={!commit || stale}
      className="text-muted-foreground hover:bg-accent/70 hover:text-foreground inline-flex min-w-0 cursor-pointer items-center gap-1 rounded px-1 py-0.5 disabled:cursor-default disabled:hover:bg-transparent data-[stale=true]:opacity-50"
      data-stale={stale}
      aria-label={'Git blame：' + summary}
      onClick={() => {
        if (commit && !stale)
          actions.openGitView(
            { kind: 'commit', hash: commit.hash, subject: commit.subject },
            'permanent',
            shell.activeGroupId,
          );
      }}
    >
      <GitCommitHorizontal className="size-3 shrink-0" />
      <span className="max-w-64 truncate text-[11px] font-medium">{summary}</span>
    </Button>
  );
}
