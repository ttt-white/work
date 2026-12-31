import { Check } from 'lucide-react';
import { useId } from 'react';
import { isThemeStyle, THEME_STYLES, type ThemeStyle } from '../lib/theme-styles';
import { ToggleGroup, ToggleGroupItem } from '../../../ui/toggle-group';

export function ThemeStylePicker({
  value,
  mode,
  disabled,
  onChange,
}: {
  value: ThemeStyle | null;
  mode: 'light' | 'dark';
  disabled: boolean;
  onChange: (style: ThemeStyle) => void;
}) {
  const id = useId();
  return (
    <section className="flex flex-col gap-3 px-3 py-3" aria-labelledby={id}>
      <div className="flex flex-col gap-1">
        <h4 id={id} className="work-section-title">
          风格主题
        </h4>
        <p className="text-muted-foreground text-xs leading-5">选择主题，支持浅色与深色，点击即生效。</p>
      </div>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={2}
        value={value ?? ''}
        disabled={disabled}
        aria-labelledby={id}
        onValueChange={(next) => {
          if (isThemeStyle(next)) onChange(next);
        }}
        className="grid w-full grid-cols-2 @min-[32rem]/settings:grid-cols-3"
      >
        {THEME_STYLES.map((theme) => (
          <ToggleGroupItem
            key={theme.id}
            value={theme.id}
            aria-label={theme.name}
            title={theme.description}
            data-theme-style-option={theme.id}
            className="group/style h-auto min-h-9 w-full justify-start gap-2 px-2.5 py-2 text-left whitespace-normal"
          >
            <span
              aria-hidden="true"
              className="size-3 shrink-0 rounded-full border border-current/15 forced-colors:bg-current"
              style={{ backgroundColor: theme[mode].accent }}
            />
            <span className="min-w-0 flex-1 text-xs leading-snug font-medium wrap-anywhere">{theme.name}</span>
            <Check className="size-3.5 shrink-0 opacity-0 group-data-[state=on]/style:opacity-100" aria-hidden="true" />
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </section>
  );
}
