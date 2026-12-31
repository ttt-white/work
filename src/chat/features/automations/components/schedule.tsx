import { useCallback, useMemo } from 'react';
import { CalendarClock, CheckCircle2, CircleAlert, ChevronDown } from 'lucide-react';
import {
  fullTime,
  graceLabels,
  pickerRule,
  repeats,
  weekdays,
  type SchedulePicker,
} from '@/chat/features/automations/lib/automations';
import { useScopedRead } from '@/chat/shared/lib/use-scoped-read';
import { cn } from '@/lib/class-names';
import { AppService, type AutomationConfig } from '@/mygo';
import { SelectField } from '@/chat/ui/select';
import { SearchPicker } from '@/chat/ui/search-picker';
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/chat/ui/collapsible';
import { Input } from '@/chat/ui/input';
import { Textarea } from '@/chat/ui/textarea';
import { Field, TimeField } from './editor-fields';
import { hint, hostTimeZone } from './shared';

export type EditorProps = { c: AutomationConfig; update: (patch: Partial<AutomationConfig>) => void };
export type ScheduleProps = EditorProps & { picker: SchedulePicker; setPicker: (picker: SchedulePicker) => void };
function numericOptions(options: Record<number, string>, value: number, unit: string) {
  return options[value] ? options : { ...options, [value]: value + unit };
}
const cronFields = ['分钟', '小时', '日', '月', '星期'];
export function useSchedulePreview(picker: SchedulePicker, c: AutomationConfig) {
  const zone = c.timezone.trim(),
    rule = pickerRule(picker);
  return useScopedRead(
    !!rule,
    useCallback((signal: AbortSignal) => AppService.previewAutomationSchedule.with({ signal })(rule, zone), [rule, zone]),
    null,
  );
}
type PreviewProps = ScheduleProps & { preview: ReturnType<typeof useSchedulePreview> };
export function Schedule({ c, update, picker, setPicker, preview }: PreviewProps) {
  const { time, preset, custom, day } = picker;
  const set = (patch: Partial<SchedulePicker>) => setPicker({ ...picker, ...patch });
  const rule = pickerRule(picker),
    parts = custom.trim().split(/\s+/);
  const error = preview.error || (!rule ? '请输入有效的五段 cron 或 RRULE 表达式' : '');
  return (
    <>
      <Field label="日程">
        <div className="grid gap-3">
          <SelectField
            label="节奏"
            value={preset}
            options={repeats}
            change={(value) => {
              const next = value as SchedulePicker['preset'];
              set({ preset: next, custom: next === 'custom' && !custom ? pickerRule(picker, true) : custom });
            }}
          />
          {preset === 'custom' ? (
            <Field sub label="Cron 表达式">
              <Input
                variant="code"
                aria-label="Cron 或 RRULE 表达式"
                placeholder="0 9 * * 1-5"
                spellCheck={false}
                value={custom}
                onChange={(e) => set({ custom: e.target.value })}
                aria-invalid={!!error}
              />
              {!/^(RRULE:)?FREQ=/i.test(custom.trim()) && (
                <div className="mt-2 grid grid-cols-5 gap-1.5">
                  {cronFields.map((label, i) => (
                    <div key={label} className="border-border/70 bg-muted/25 min-w-0 rounded-md border px-1.5 py-1 text-center">
                      <div className="text-muted-foreground truncate text-[10px] font-medium">{label}</div>
                      <div className="text-foreground mt-0.5 truncate font-mono text-[11px]">{parts[i] || '...'}</div>
                    </div>
                  ))}
                </div>
              )}
              <div
                role={error ? 'alert' : 'status'}
                className={cn(
                  'mt-2 flex min-h-8 items-center gap-2 rounded-md border px-2 py-1.5 text-xs',
                  error
                    ? 'border-destructive/40 bg-destructive/10 text-destructive'
                    : 'border-border/70 bg-muted/30 text-muted-foreground',
                )}
              >
                {error ? <CircleAlert className="size-3.5 shrink-0" /> : <CheckCircle2 className="size-3.5 shrink-0" />}
                {error || (preview.loading ? '正在检查…' : '有效的自定义日程')}
              </div>
            </Field>
          ) : (
            <>
              {preset === 'weekly' && (
                <Field sub label="天">
                  <SelectField
                    label="天"
                    value={String(day)}
                    options={Object.fromEntries(weekdays.entries())}
                    change={(v) => set({ day: Number(v) })}
                  />
                </Field>
              )}
              <Field sub label={preset === 'hourly' ? '分钟' : '时间'}>
                <TimeField minuteOnly={preset === 'hourly'} time={time} change={(time) => set({ time })} />
              </Field>
            </>
          )}
        </div>
      </Field>
      <Field label="宽限期" help="如果应用或执行主机在计划时间不可用，恢复后会在宽限期内补跑最近一次任务。更早的任务将被跳过。">
        <SelectField
          label="宽限期"
          value={String(c.missedRunGraceMinutes)}
          options={numericOptions(graceLabels, c.missedRunGraceMinutes, '分钟')}
          change={(value) => update({ missedRunGraceMinutes: Number(value) })}
        />
      </Field>
    </>
  );
}
export function SchedulePreview({ c, update, preview, picker }: PreviewProps) {
  const zone = c.timezone.trim(),
    rule = pickerRule(picker);
  const zones = useMemo(
    () => [
      { id: 'auto', label: hostTimeZone },
      ...Array.from(
        new Set(['UTC', Intl.DateTimeFormat().resolvedOptions().timeZone, ...(Intl.supportedValuesOf?.('timeZone') ?? [])]),
      ).map((id) => ({ id, label: id })),
    ],
    [],
  );
  const invalid = picker.preset !== 'custom' && !!(preview.error || !rule);
  return (
    <Collapsible className={hint} key={invalid ? 'invalid' : 'ready'} defaultOpen={invalid}>
      <CollapsibleTrigger
        aria-invalid={invalid}
        className="group hover:text-foreground focus-visible:ring-ring/50 flex w-full items-center gap-1.5 rounded-md py-1 text-left outline-none focus-visible:ring-[3px]"
      >
        <CalendarClock className="size-3.5" />
        {preview.value?.[0] ? '下次 ' + fullTime(preview.value[0], zone) : '时区与运行预览'}
        <ChevronDown className="ml-auto size-3.5 group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="mt-2 grid gap-2">
        <Field label="时区">
          <SearchPicker
            label="时区"
            placeholder="搜索时区…"
            empty="未找到匹配时区"
            items={zones}
            value={c.timezone || 'auto'}
            missing={c.timezone}
            change={(id) => update({ timezone: id === 'auto' ? '' : id })}
          />
        </Field>
        <div aria-live="polite">
          {!rule || preview.error ? (
            <p role="alert" className="text-destructive">
              {preview.error || '请填写运行时间或计划表达式'}
            </p>
          ) : preview.value?.[0] ? (
            <>
              <ol className="pl-4 tabular-nums">
                {preview.value.map((ms) => (
                  <li key={ms}>{fullTime(ms, zone)}</li>
                ))}
              </ol>
              <p className="mt-1">以上为计划时间，实际启动可能错峰延后最多 3 分钟。</p>
            </>
          ) : (
            '正在计算运行时间…'
          )}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
export function Precheck({ c, update }: EditorProps) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <div className="text-muted-foreground flex items-center justify-between gap-2 text-[11px] font-semibold tracking-[0.05em]">
        <span>预检查</span>
        <span className="flex shrink-0 items-center gap-2">
          超时
          <SelectField
            label="超时"
            className="text-foreground h-7 w-auto shrink-0 px-2 font-normal"
            value={String(c.precheckTimeoutSeconds)}
            options={numericOptions(
              { 30: '30秒', 60: '1分钟', 120: '2分钟', 300: '5分钟', 600: '10分钟' },
              c.precheckTimeoutSeconds,
              '秒',
            )}
            change={(v) => update({ precheckTimeoutSeconds: Number(v) })}
          />
        </span>
      </div>
      <Textarea
        variant="code"
        aria-label="预检查"
        className="min-h-14 resize-none text-xs md:text-xs"
        rows={2}
        value={c.precheck}
        spellCheck={false}
        onChange={(e) => update({ precheck: e.target.value })}
        placeholder="gh pr list --json number -q '.[0].number'"
      />
      {c.precheck.trim() && (
        <p className={hint}>仅在定时运行前由执行主机运行此命令。退出码非零或超时会跳过任务。手动运行跳过预检查。</p>
      )}
    </div>
  );
}
