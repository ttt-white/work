import { parseWorkflow, workflowText } from '../../orchestration/lib/workflows';

export function WorkflowSnapshot({ raw }: { raw: string | undefined }) {
  if (!raw) return null;
  let text: string;
  try {
    const w = parseWorkflow(raw);
    text = '只读工作流 · 并发 ' + w.concurrency + '\n' + workflowText(w);
  } catch {
    text = '无法读取工作流快照，请从编排编辑器重新创建';
  }
  return <section className="bg-muted/40 rounded-lg p-3 text-xs wrap-anywhere whitespace-pre-wrap select-text">{text}</section>;
}
