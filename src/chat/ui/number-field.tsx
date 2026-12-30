import { Input } from './input';
export function NumberField({
  label,
  min,
  max,
  step = 1,
  disabled = false,
  value,
  className,
  placeholder,
  onChange,
}: {
  label: string;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  value: number | null;
  className?: string;
  placeholder?: string;
  onChange: (n: number | null) => void;
}) {
  return (
    <Input
      key={value}
      disabled={disabled}
      aria-label={label}
      type="text"
      inputMode="numeric"
      role="spinbutton"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value ?? undefined}
      defaultValue={value ?? ''}
      placeholder={placeholder}
      className={className ?? 'h-8 w-24 px-2 text-right text-xs tabular-nums md:text-xs'}
      onInput={(event) => {
        const field = event.currentTarget;
        const number = Number(field.value);
        if (field.value.trim() && Number.isFinite(number)) field.setAttribute('aria-valuenow', String(number));
        else field.removeAttribute('aria-valuenow');
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        const field = e.currentTarget;
        if (e.key === 'Enter') {
          e.preventDefault();
          field.blur();
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          field.value = String(value ?? '');
          if (value === null) field.removeAttribute('aria-valuenow');
          else field.setAttribute('aria-valuenow', String(value));
          field.blur();
        }
        if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault();
          const next = e.key === 'Home' ? min : max;
          field.value = String(next);
          field.setAttribute('aria-valuenow', String(next));
        }
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const parsed = Number(field.value);
          const fallback = value ?? (Number.isFinite(Number(placeholder)) ? Number(placeholder) : min);
          const current = field.value.trim() && Number.isFinite(parsed) ? parsed : fallback;
          const next = Math.max(min, Math.min(max, current + (e.key === 'ArrowUp' ? step : -step)));
          field.value = String(next);
          field.setAttribute('aria-valuenow', String(next));
        }
      }}
      onBlur={(e) => {
        const field = e.currentTarget;
        if (!/^\d+$/.test(field.value.trim()) || !Number.isFinite(Number(field.value))) {
          if (placeholder && !field.value.trim()) onChange(null);
          else {
            field.value = String(value ?? '');
            if (value === null) field.removeAttribute('aria-valuenow');
            else field.setAttribute('aria-valuenow', String(value));
          }
          return;
        }
        const next = Math.min(max, Math.max(min, Math.round(Number(field.value))));
        field.value = String(next);
        field.setAttribute('aria-valuenow', String(next));
        onChange(next);
      }}
    />
  );
}
