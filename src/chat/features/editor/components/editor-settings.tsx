import { Input } from '@/chat/ui/input';
import { NumberField } from '@/chat/ui/number-field';
import { ChevronRight } from 'lucide-react';
import * as Radio from 'radix-ui/radio-group';
import { useShellActions } from '@/chat/store';
import { useEditorPreferences, updateEditorPreferences as update } from '@/chat/features/editor/lib/editor-preferences';
import { useDiffPreferences } from '@/chat/features/source-control/lib/use-diff-preferences';
import { SettingsCard, SettingsRow, SettingsToggle } from '../../settings/components/settings-layout';

const inputClass =
  'border-input bg-background text-foreground h-8 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring/40';
function Choices<T extends string>({
  title,
  description,
  options,
  value,
  onChange,
}: {
  title: string;
  description: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <SettingsRow
      title={title}
      description={description}
      control={
        <Radio.Root
          aria-label={title}
          value={value}
          onValueChange={(next) => {
            const item = options.find(([key]) => key === next);
            if (item) onChange(item[0]);
          }}
          className="border-border bg-background/50 inline-flex max-w-full flex-wrap items-center rounded-md border p-0.5"
          data-slot="segmented-control"
        >
          {options.map(([id, name]) => (
            <Radio.Item
              data-slot="radio-group-item"
              data-variant="pill"
              key={id}
              value={id}
              className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 data-[state=checked]:bg-accent data-[state=checked]:text-accent-foreground min-h-7 grow rounded-sm px-3 py-1 text-center text-sm transition-colors outline-none focus-visible:ring-[3px] data-[state=checked]:font-medium"
            >
              {name}
            </Radio.Item>
          ))}
        </Radio.Root>
      }
    />
  );
}
function OnOff({
  title,
  description,
  checked,
  onChange,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <Choices
      title={title}
      description={description}
      options={[
        ['off', '关闭'],
        ['on', '开启'],
      ]}
      value={checked ? 'on' : 'off'}
      onChange={(v) => onChange(v === 'on')}
    />
  );
}
export function EditorSettingsLink() {
  const actions = useShellActions();
  const prefs = useEditorPreferences();
  const [diff] = useDiffPreferences();
  return (
    <SettingsCard title="编辑">
      <SettingsRow
        title="自动保存"
        description="停止编辑片刻后自动保存"
        control={<SettingsToggle label="自动保存" checked={prefs.autoSave} onChange={(autoSave) => update({ autoSave })} />}
      />
      <SettingsRow
        title="编辑器与差异"
        description="保存、编辑器、差异与 Markdown 选项"
        onClick={() => actions.openSettings('general', null, 'general-editor-settings')}
        control={
          <>
            <span className="text-muted-foreground text-xs">{diff.split ? '并排差异' : '内联差异'}</span>
            <ChevronRight className="text-muted-foreground size-4" />
          </>
        }
      />
    </SettingsCard>
  );
}
export function EditorSettings() {
  const prefs = useEditorPreferences();
  const [diff, setDiff] = useDiffPreferences();
  return (
    <div className="space-y-6">
      <SettingsCard title="保存">
        <SettingsRow
          title="插入末尾换行符"
          description="保存时为非空代码文件添加末尾换行符。默认关闭。"
          control={
            <SettingsToggle
              label="插入末尾换行符"
              checked={prefs.finalNewline}
              onChange={(finalNewline) => update({ finalNewline })}
            />
          }
        />
        <Choices
          title="换行符"
          description="自动使用主机默认值，已有换行符保持不变。"
          value={prefs.endOfLine}
          options={
            [
              ['auto', '自动'],
              ['lf', 'LF'],
              ['crlf', 'CRLF'],
            ] as const
          }
          onChange={(endOfLine) => update({ endOfLine })}
        />
        <SettingsRow
          title="自动保存延迟"
          description="上次编辑后等待多久再自动保存，首次启动默认为 1000 ms。"
          control={
            <>
              <NumberField
                label="自动保存延迟"
                min={250}
                max={10000}
                step={250}
                value={prefs.delay}
                onChange={(delay) => {
                  if (delay !== null) update({ delay });
                }}
              />
              <span className="text-muted-foreground text-xs">ms</span>
            </>
          }
        />
      </SettingsCard>
      <SettingsCard title="编辑器">
        <SettingsRow
          title="编辑器字体"
          description="适用于编辑器和差异视图。留空以使用终端字体。"
          control={
            <Input
              surface="plain"
              aria-label="编辑器字体"
              autoComplete="off"
              spellCheck={false}
              placeholder="终端字体"
              maxLength={200}
              value={prefs.family}
              onChange={(e) => update({ family: e.currentTarget.value })}
              className={inputClass + ' w-44'}
            />
          }
        />
        <SettingsRow
          title="编辑器字体大小"
          description="适用于编辑器和差异视图。留空以匹配终端。"
          control={
            <>
              <NumberField
                label="编辑器字体大小"
                min={10}
                max={24}
                value={prefs.fontSize}
                placeholder="14"
                onChange={(fontSize) => update({ fontSize })}
              />
              <span className="text-muted-foreground text-xs">px</span>
            </>
          }
        />
        <SettingsRow
          title="高亮显示易混淆字符"
          description="用方框标出外观类似常见 ASCII 字符的字母。Markdown 不会被加框。"
          control={
            <SettingsToggle
              label="高亮显示易混淆字符"
              checked={prefs.ambiguous}
              onChange={(ambiguous) => update({ ambiguous })}
            />
          }
        />
        <OnOff
          title="编辑器自动换行"
          description="在文件编辑器中自动换行长行，无需水平滚动。"
          checked={prefs.wordWrap}
          onChange={(wordWrap) => update({ wordWrap })}
        />
        <SettingsRow
          title="行内 Git blame"
          description="在光标所在行的末尾显示最后修改该行的作者和时间。"
          control={
            <SettingsToggle
              label="行内 Git blame"
              checked={prefs.inlineBlame}
              onChange={(inlineBlame) => update({ inlineBlame })}
            />
          }
        />
        <SettingsRow
          title="小地图"
          description="编辑文件时显示小地图概述"
          control={<SettingsToggle label="小地图" checked={prefs.minimap} onChange={(minimap) => update({ minimap })} />}
        />
      </SettingsCard>
      <SettingsCard title="差异">
        <Choices
          title="默认差异视图"
          description="默认情况下显示 Git 差异的首选形式。"
          options={[
            ['inline', '内联'],
            ['side-by-side', '并排'],
          ]}
          value={diff.split ? 'side-by-side' : 'inline'}
          onChange={(v) => setDiff('split', v === 'side-by-side')}
        />
        <Choices
          title="默认差异文件树"
          description="打开组合差异视图时显示或隐藏文件树。"
          options={[
            ['shown', '显示'],
            ['hidden', '隐藏'],
          ]}
          value={diff.tree ? 'shown' : 'hidden'}
          onChange={(v) => setDiff('tree', v === 'shown')}
        />
        <OnOff
          title="在差异中显示空白字符"
          description="显示差异中行首和行尾空白字符的区别"
          checked={diff.whitespace}
          onChange={(v) => setDiff('whitespace', v)}
        />
        <OnOff
          title="差异自动换行"
          description="在差异编辑器中换行显示长行，无需水平滚动。"
          checked={diff.wrap}
          onChange={(v) => setDiff('wrap', v)}
        />
      </SettingsCard>
      <SettingsCard title="Markdown">
        <Choices
          title="默认 Markdown 视图"
          description="右键点击 Markdown 标签页的视图切换器，可更改默认打开视图。"
          options={
            [
              ['source', '源码'],
              ['rich', '富文本编辑器'],
            ] as const
          }
          value={prefs.markdown}
          onChange={(markdown) => update({ markdown })}
        />
        <SettingsRow
          title="Markdown 拼写检查（富文本）"
          description="在富文本编辑器中显示拼写错误和建议。"
          control={
            <SettingsToggle
              label="Markdown 拼写检查（富文本）"
              checked={prefs.spellcheck}
              onChange={(spellcheck) => update({ spellcheck })}
            />
          }
        />
        <SettingsRow
          title="Markdown 评审笔记"
          description="在 Markdown 文件中显示本地 Markdown 评审笔记控件。"
          control={
            <SettingsToggle
              label="Markdown 评审笔记"
              checked={prefs.reviewNotes}
              onChange={(reviewNotes) => update({ reviewNotes })}
            />
          }
        />
      </SettingsCard>
    </div>
  );
}
