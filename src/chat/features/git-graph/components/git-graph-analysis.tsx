import { useShell } from '@/chat/store';
import { analysisNames, analysisPrompt, type GraphAnalysis } from '@/chat/features/git-graph/lib/git-graph-analysis';
import { Button } from '@/chat/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/chat/ui/dialog';

export function GraphAnalysisPreview({
  root,
  groupId,
  analysis,
  close,
}: {
  root: string;
  groupId: string;
  analysis: GraphAnalysis;
  close: () => void;
}) {
  const { actions, shell } = useShell();
  const prompt = analysisPrompt(analysis);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">{analysisNames[analysis.kind]} · 发送前预览</DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs leading-5">
            将以下内容发送到新的智能体对话。输入不附带代码，智能体可按请求读取仓库内容。
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1 text-xs">
          <span className="truncate" title={root}>
            {root}
          </span>
          <code className="break-all">
            {analysis.base && analysis.base.slice(0, 8) + ' → '}
            {analysis.hash.slice(0, 8)} {analysis.path}
          </code>
        </div>
        <pre className="bg-muted scrollbar-sleek max-h-[45vh] overflow-auto rounded-md p-3 text-xs leading-5 break-words whitespace-pre-wrap">
          {prompt}
        </pre>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={close}>
            取消
          </Button>
          <Button
            size="sm"
            disabled={!prompt || shell.workspace.path !== root || shell.workspaceBusy}
            onClick={() => {
              close();
              actions.runGraphAnalysis(root, groupId, prompt);
            }}
          >
            确认发送
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
