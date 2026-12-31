import { recovery, recoveryError } from '../../features/chat/lib/recovery-drafts';
import { useId, useState } from 'react';
import { PluginService, type Contribution, type Manifest } from '../../../mygo';
import { Button } from '../../ui/button';
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from '../../ui/field';
import { Input } from '../../ui/input';
import { SelectField } from '../../ui/select';
import { Switch } from '../../ui/switch';
import { Textarea } from '../../ui/textarea';
import type { CatalogCardHandlers } from './cards';

type Scalar = string | number | boolean;
type Spec = {
  type: 'integer' | 'number' | 'boolean' | 'string';
  title: string;
  description?: string;
  enum?: Scalar[];
  enumLabels?: string[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  multiline?: boolean;
  default?: Scalar;
};

function validValue(value: unknown, spec: Spec): value is Scalar {
  return typeof value === (spec.type === 'integer' ? 'number' : spec.type) && !inputError(String(value), spec);
}

// If installed files become unreadable, the host still exposes the cached
// manifest so the user can roll back or uninstall the plugin.
function readSpec(raw: string) {
  try {
    const spec = JSON.parse(raw) as Spec | null;
    if (
      !spec ||
      typeof spec.title !== 'string' ||
      !spec.title.trim() ||
      !['string', 'boolean', 'integer', 'number'].includes(spec.type)
    )
      return undefined;
    if (spec.minimum != null && !Number.isFinite(spec.minimum)) return undefined;
    if (spec.maximum != null && !Number.isFinite(spec.maximum)) return undefined;
    if (spec.maxLength != null && (!Number.isInteger(spec.maxLength) || spec.maxLength < 0 || spec.maxLength > 10000))
      return undefined;
    if (spec.enum != null && (!Array.isArray(spec.enum) || spec.enum.length > 64 || !spec.enum.every((v) => validValue(v, spec))))
      return undefined;
    if (spec.default != null && (!validValue(spec.default, spec) || (spec.enum?.length && !spec.enum.includes(spec.default))))
      return undefined;
    return spec;
  } catch {
    // An invalid declaration should affect only this field.
  }
  return undefined;
}

function readValue(raw: string, spec: Spec) {
  try {
    const value: unknown = JSON.parse(raw);
    if (validValue(value, spec) && (!spec.enum?.length || spec.enum.includes(value))) return value;
  } catch {
    // Keep the original data until the user explicitly resets or replaces this field.
  }
  return undefined;
}

function inputError(value: string, spec: Spec) {
  if (spec.type === 'integer' || spec.type === 'number') {
    const number = Number(value);
    if (!value.trim() || !Number.isFinite(number)) return '请输入数字';
    if (spec.type === 'integer' && !Number.isInteger(number)) return '请输入整数';
    if (spec.minimum != null && number < spec.minimum) return '最小值为 ' + spec.minimum;
    if (spec.maximum != null && number > spec.maximum) return '最大值为 ' + spec.maximum;
  } else if (spec.type === 'string') {
    // Match setting.accepts in internal/plugins/data.go, including non-BMP characters.
    if (spec.maxLength && Array.from(value).length > spec.maxLength) return '最多输入 ' + spec.maxLength + ' 个字符';
    if (value.length > 10000 && new TextEncoder().encode(value).length > 40000) return '文本最多 40,000 字节（UTF-8）';
  }
  return '';
}

let selectedSetting = '';
export function selectSettingDraft(revision: string) {
  selectedSetting = revision;
}
export function PluginSetting({
  scope,
  entry,
  manifest,
  raw,
  handlers: { busy, run },
}: {
  scope: string;
  entry: Contribution;
  manifest: Manifest;
  raw: string | undefined;
  handlers: Pick<CatalogCardHandlers, 'busy' | 'run'>;
}) {
  const spec = readSpec(entry.setting);
  const stored = spec && raw !== undefined ? readValue(raw, spec) : undefined;
  const initial = stored ?? spec?.default;
  const object = JSON.stringify([manifest.key, entry.key]);
  const identity = manifest.hash;
  const [warning, warn] = useState('');
  const [draft, change] = useState<{ text: string; base: string; revision: string } | undefined>(() => {
    try {
      const saved = recovery
        .list()
        .filter((r) => r.kind === 'plugin' && r.scope === scope && r.object === object && r.identity === identity);
      return saved.find((r) => r.revision === selectedSetting) ?? saved[0];
    } catch {
      return undefined;
    }
  });
  const value = draft?.text ?? String(initial ?? '');
  const conflict = !!draft && draft.base !== (raw ?? '');
  function discard() {
    try {
      if (draft) recovery.remove(draft.revision);
      change(undefined);
      warn('');
    } catch (e) {
      warn(recoveryError(e));
    }
  }
  function setValue(text: string) {
    if (text === String(initial ?? '')) return discard();
    const base = draft?.base ?? raw ?? '';
    let revision = draft?.revision ?? '';
    try {
      revision = recovery.save({ scope, object, identity, kind: 'plugin', base, text }, revision);
      warn('');
    } catch (e) {
      warn(recoveryError(e));
    }
    change({ text, base, revision });
  }
  const controlId = useId();
  if (!spec)
    return (
      <p role="alert" className="text-status-warning-text px-3 py-2 text-xs">
        无法读取设置“{entry.key}”的声明。
      </p>
    );
  const numeric = spec.type === 'integer' || spec.type === 'number';
  const changed = String(initial ?? '') !== value;
  const error = changed ? inputError(value, spec) : '';
  const save = (next?: Scalar) =>
    run(async () => {
      await PluginService.setSetting(
        manifest.key,
        manifest.hash,
        entry.key,
        next === undefined ? '' : JSON.stringify(next),
        raw ?? '',
      );
      discard();
    });
  const field = {
    id: controlId,
    value,
    disabled: busy,
    'aria-label': spec.title,
    'aria-invalid': !!error,
  };
  return (
    <Field
      orientation="horizontal"
      className="flex-wrap items-center gap-3 border-t border-(--work-divider) py-2.5 first:border-t-0"
    >
      <FieldContent className="basis-32">
        <FieldLabel htmlFor={controlId}>{spec.title}</FieldLabel>
        {typeof spec.description === 'string' && <FieldDescription className="text-xs">{spec.description}</FieldDescription>}
        {raw !== undefined && stored === undefined && (
          <p role="alert" className="text-status-warning-text text-xs">
            已保存的值无法读取，可重置或重新填写。
          </p>
        )}
      </FieldContent>
      {spec.enum?.length ? (
        <SelectField
          id={controlId}
          className="w-auto max-w-full"
          value={initial == null ? '' : JSON.stringify(initial)}
          placeholder="请选择"
          label={spec.title}
          disabled={busy}
          options={spec.enum.map((v, i) => {
            const label = spec.enumLabels?.[i];
            return { value: JSON.stringify(v), label: (typeof label === 'string' && label) || String(v) || '空字符串' };
          })}
          change={(v) => save(JSON.parse(v) as Scalar)}
        />
      ) : spec.type === 'boolean' ? (
        <Switch id={controlId} disabled={busy} checked={initial === true} aria-label={spec.title} onCheckedChange={save} />
      ) : (
        <div className="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 basis-32">
            {spec.multiline && !numeric ? (
              <Textarea {...field} onChange={(e) => setValue(e.target.value)} />
            ) : (
              <Input
                {...field}
                type={numeric ? 'number' : 'text'}
                min={spec.minimum}
                max={spec.maximum}
                step={spec.type === 'number' ? 'any' : undefined}
                onChange={(e) => setValue(e.target.value)}
              />
            )}
            {error && <FieldError className="mt-1 text-xs">{error}</FieldError>}
          </div>
          {warning && (
            <p role="alert" className="text-destructive basis-full text-xs">
              {warning}
            </p>
          )}
          {conflict && (
            <div role="alert" className="text-status-warning-text basis-full text-xs break-all">
              其他窗口已修改此设置。最新值为 {String(initial ?? '空')}
              <Button size="xs" variant="outline" disabled={busy} onClick={discard}>
                使用最新值
              </Button>
            </div>
          )}
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !changed || !!error}
            onClick={() => save(numeric ? Number(value) : value)}
          >
            {conflict ? '确认覆盖' : '保存'}
          </Button>
        </div>
      )}
      {raw !== undefined && (
        <Button size="sm" variant="ghost-muted" disabled={busy} aria-label={'重置 ' + spec.title} onClick={() => save()}>
          重置
        </Button>
      )}
    </Field>
  );
}
