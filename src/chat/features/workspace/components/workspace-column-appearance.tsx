import {
  Ban,
  Circle,
  CircleAlert,
  CircleDashed,
  CircleDot,
  CircleEllipsis,
  CirclePause,
  CirclePlay,
  Flag,
  Timer,
} from 'lucide-react';
import type { WorkspaceColumn } from '@/mygo';

function WorkflowIcon({ className, kind }: { className?: string | undefined; kind: 'progress' | 'review' | 'done' }) {
  const done = kind === 'done';
  return (
    <svg className={className} viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <circle
        cx="6"
        cy="6"
        r={done ? 5.1 : 4.9}
        fill={done ? 'currentColor' : 'var(--background)'}
        stroke={done ? 'none' : 'currentColor'}
        strokeWidth="1.45"
      />
      <path
        d={kind === 'progress' ? 'M6 3.75v2.7' : done ? 'M4 6.05 5.25 7.25 8.05 4.7' : 'M4.15 6.05 5.25 7.05 7.7 4.75'}
        stroke={done ? 'white' : 'currentColor'}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.25"
      />
    </svg>
  );
}
const Progress = ({ className }: { className?: string }) => <WorkflowIcon kind="progress" className={className} />;
const Review = ({ className }: { className?: string }) => <WorkflowIcon kind="review" className={className} />;
const Done = ({ className }: { className?: string }) => <WorkflowIcon kind="done" className={className} />;
export const columnIcons = [
  ['circle', '圆形', Circle],
  ['circle-dot', '圆点', CircleDot],
  ['circle-progress', '进度', Progress],
  ['circle-dashed', '虚线', CircleDashed],
  ['circle-ellipsis', '等待', CircleEllipsis],
  ['git-pull-request', '审核', Review],
  ['timer', '计时器', Timer],
  ['flag', '旗帜', Flag],
  ['circle-alert', '提醒', CircleAlert],
  ['circle-pause', '暂停', CirclePause],
  ['circle-play', '播放', CirclePlay],
  ['circle-check', '勾选', Done],
  ['ban', '阻塞', Ban],
  ['conductor-done', '完成', Done],
  ['conductor-review', '评审中', Review],
  ['conductor-progress', '进行中', Progress],
] as const;
export const columnColors = [
  ['neutral', '中性', 'var(--muted-foreground)'],
  ['blue', '蓝色', 'var(--color-blue-500)'],
  ['sky', '天蓝', 'var(--color-sky-500)'],
  ['violet', '紫色', 'var(--color-violet-500)'],
  ['amber', '琥珀', 'var(--color-amber-500)'],
  ['emerald', '翠绿', 'var(--color-emerald-500)'],
  ['rose', '玫红', 'var(--color-rose-500)'],
  ['zinc', '灰色', 'var(--color-zinc-500)'],
  ['conductor-done', '完成色', '#c7a594'],
  ['conductor-review', '评审色', '#16a34a'],
  ['conductor-progress', '进行色', '#d4a300'],
] as const;

export function columnVisual(column: WorkspaceColumn) {
  const color = columnColors.find(([id]) => id === column.color)?.[2] ?? columnColors[0][2];
  const icon = columnIcons.find(([id]) => id === column.icon)?.[2] ?? CircleDot;
  return { icon, color };
}
