import { ProjectBadge, projectIcons as icons, iconFor } from './project-icon';
import { Input } from '@/chat/ui/input';
import { ColorPicker } from '@/chat/ui/color-picker';
import { lazy, Suspense, useState, useRef } from 'react';
import * as Tabs from 'radix-ui/tabs';
import { Image as ImageIcon, Pipette, RotateCcw, Sparkles } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import {
  DEFAULT_REPO_BADGE_COLOR,
  REPO_COLORS,
  sanitizeRepoMonogramText,
  suggestRepoMonogram,
  type ProjectMark,
} from '@/chat/shared/lib/repo-mark';
import type { SidebarProjectMeta } from '@/chat/features/sidebar/lib/sidebar-projects';
import type { BoardProject } from '@/chat/features/workspace/lib/workspace-board';
import type { WorktreeCatalog } from '@/chat/features/workspace/lib/use-worktree-catalog';
import { cn } from '@/lib/class-names';

const cleared = { monogram: undefined, icon: undefined, emoji: undefined, image: undefined };
const EmojiPicker = lazy(() => import('@/chat/ui/emoji-picker'));
const tabLabels = { letters: '字母', avatar: '头像', icon: '图标', emoji: '表情符号' };
export function ProjectIconSettings({
  project,
  marks,
  catalog,
}: {
  project: BoardProject;
  marks: Map<string, ProjectMark>;
  catalog: WorktreeCatalog;
}) {
  const { path } = project;
  const meta = catalog.projectMeta[path];
  const mark = marks.get(path);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const reader = useRef<FileReader | null>(null);
  const color = meta?.color || DEFAULT_REPO_BADGE_COLOR;
  const kind = meta?.image ? 'avatar' : meta?.emoji ? 'emoji' : meta?.icon ? 'icon' : 'letters';
  const text = kind === 'letters' ? (meta?.monogram ?? mark?.monogram ?? '') : '';
  const taken = Array.from(marks).flatMap(([key, mark]) =>
    key === path ? [] : [catalog.projectMeta[key]?.monogram || mark.monogram],
  );
  const suggestions: string[] = [];
  for (let i = 0; i < 4; i++) {
    const next = suggestRepoMonogram(project.name, [...taken, ...suggestions]);
    if (!sanitizeRepoMonogramText(next) || suggestions.includes(next)) break;
    suggestions.push(next);
  }
  const patch = (update: SidebarProjectMeta) =>
    catalog.updateProjectMeta((prev) => ({ ...prev, [path]: { ...prev[path], ...update } }));
  function setIcon(update: SidebarProjectMeta) {
    reader.current?.abort();
    reader.current = null;
    setError('');
    patch({ ...cleared, ...update });
  }
  function letters(value: string) {
    const next = sanitizeRepoMonogramText(value.toLocaleUpperCase());
    setDraft(next ?? '');
    if (next) setIcon({ monogram: next });
  }
  const upload = (image: File) => {
    reader.current?.abort();
    if (image.size > 256 * 1024 || image.type !== 'image/png') {
      setError('请选择不超过 256 KB 的 PNG 图片');
      return;
    }
    const next = new FileReader();
    reader.current = next;
    next.onerror = () => setError('无法导入项目图标');
    next.onload = () => {
      const src = next.result;
      if (typeof src !== 'string') return;
      const probe = new Image();
      probe.onload = () => {
        if (next === reader.current && file.current?.isConnected) setIcon({ image: src });
      };
      probe.onerror = () => {
        if (next === reader.current) setError('无法导入项目图标');
      };
      probe.src = src;
    };
    next.readAsDataURL(image);
  };
  return (
    <section id="project-icon" tabIndex={-1} className="border-border bg-background scroll-m-4 space-y-3 rounded-xl border p-4">
      <div className="flex items-center gap-3">
        <ProjectBadge size={40} mark={mark} meta={meta} />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">项目图标</h3>
          <div className="text-muted-foreground mt-1 truncate text-xs">
            {kind === 'avatar'
              ? '自定义图片'
              : kind === 'emoji'
                ? meta?.emoji + ' 表情符号'
                : kind === 'icon'
                  ? (iconFor(meta?.icon)?.[1] ?? '文件夹') + ' 图标'
                  : text + ' · 字母'}
          </div>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setIcon({});
            setDraft(null);
          }}
        >
          <RotateCcw className="size-3.5" />
          重置
        </Button>
      </div>
      <div className="space-y-2">
        <h4 className="text-sm font-semibold">颜色</h4>
        <div className="flex flex-wrap items-center gap-2">
          {REPO_COLORS.map((value) => {
            const auto = value === DEFAULT_REPO_BADGE_COLOR;
            const label = auto ? '自动颜色（与其他项目保持区分）' : '使用 ' + value + ' 项目颜色';
            return (
              <Button
                variant="plain"
                type="button"
                key={value}
                aria-label={label}
                title={label}
                aria-pressed={color === value}
                onClick={() => patch({ color: auto ? undefined : value })}
                className={cn(
                  'ring-foreground ring-offset-background inline-flex size-6 cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-105',
                  color === value && 'ring-2 ring-offset-2',
                  auto && 'border-border bg-muted border',
                )}
                style={auto ? undefined : { backgroundColor: value }}
              >
                {auto ? <Sparkles className="size-3.5" /> : null}
              </Button>
            );
          })}
          <ColorPicker
            value={color}
            label="选择自定义项目颜色"
            onChange={(color) => patch({ color })}
            trigger={
              <Button type="button" size="xs" variant="outline" tooltip aria-label="选择自定义项目颜色" className="h-7">
                <Pipette />
                自定义
              </Button>
            }
          />
        </div>
      </div>
      <Tabs.Root defaultValue={kind} className="flex flex-col gap-3">
        <Tabs.List className="border-border flex min-h-8 flex-wrap items-center gap-2 border-b" aria-label="图标类型">
          {Object.entries(tabLabels).map(([key, label]) => (
            <Tabs.Trigger
              data-slot="tabs-trigger"
              value={key}
              key={key}
              className="text-muted-foreground data-[state=active]:text-action-text data-[state=active]:border-primary focus-visible:ring-ring min-h-8 cursor-pointer rounded-t-md border-b-2 border-transparent px-2 py-1 text-xs font-medium outline-none focus-visible:ring-2"
            >
              {label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        <Tabs.Content value="letters" className="flex items-center gap-2">
          <Input
            surface="plain"
            value={draft ?? text}
            onFocus={() => setDraft(text)}
            onChange={(event) => letters(event.target.value)}
            onBlur={() => setDraft(null)}
            maxLength={4}
            aria-label="最多 2 个字母"
            placeholder="1–2 个字母"
            className="border-input bg-background focus-visible:ring-ring text-form h-8 min-w-0 flex-1 rounded-md border px-2 outline-none focus-visible:ring-1"
          />
          <div className="flex shrink-0 gap-1">
            {suggestions
              .filter((item) => item !== text)
              .slice(0, 3)
              .map((value) => (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  key={value}
                  aria-label={'使用“' + value + '”'}
                  onClick={() => {
                    setDraft(null);
                    setIcon({ monogram: value });
                  }}
                >
                  <ProjectBadge mark={mark} meta={{ monogram: value, color }} size={20} />
                </Button>
              ))}
          </div>
        </Tabs.Content>
        <Tabs.Content value="avatar" className="space-y-3">
          <Input
            surface="plain"
            type="file"
            className="hidden"
            ref={file}
            accept="image/png"
            onChange={(event) => {
              const image = event.target.files?.[0];
              event.target.value = '';
              if (image) upload(image);
            }}
          />
          <Button type="button" variant="outline" size="sm" onClick={() => file.current?.click()}>
            <ImageIcon className="size-3.5" />
            上传图片
          </Button>
          <p className="text-muted-foreground text-xs">上传的 PNG 图片不能超过 256 KB。</p>
        </Tabs.Content>
        <Tabs.Content value="icon" className="grid grid-cols-10 gap-1.5">
          {Object.entries(icons).map(([key, [Icon, label]]) => (
            <Button
              type="button"
              key={key}
              size="icon-sm"
              variant={meta?.icon === key ? 'secondary' : 'ghost'}
              aria-label={label}
              aria-pressed={meta?.icon === key}
              onClick={() => setIcon({ icon: key })}
            >
              <Icon className="size-4" />
            </Button>
          ))}
        </Tabs.Content>
        <Tabs.Content value="emoji">
          <div className="border-border overflow-hidden rounded-md border">
            <Suspense fallback={null}>
              <EmojiPicker
                height={340}
                selectedEmoji={meta?.emoji ?? ''}
                showPreview
                searchPlaceholder="搜索表情符号"
                onSelect={(emoji) => {
                  if (emoji.length > 16) setError('此表情符号不能用作项目图标');
                  else setIcon({ emoji });
                }}
              />
            </Suspense>
          </div>
          {meta?.emoji ? <p className="text-muted-foreground mt-2 text-[11px]">当前选择为 {meta.emoji}</p> : null}
        </Tabs.Content>
      </Tabs.Root>
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </section>
  );
}
