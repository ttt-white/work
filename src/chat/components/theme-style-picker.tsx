import { Check } from 'lucide-react';
import { useId, type CSSProperties } from 'react';
import { isThemeStyle, THEME_STYLES, type ThemeStyle } from '../lib/theme-styles';
import { ToggleGroup, ToggleGroupItem } from '../ui/toggle-group';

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
        <p className="text-muted-foreground text-xs leading-5">选择整套界面配色，每款均支持浅色与深色，点击即生效。</p>
      </div>
      <ToggleGroup
        type="single"
        variant="outline"
        spacing={3}
        value={value ?? ''}
        disabled={disabled}
        aria-labelledby={id}
        onValueChange={(next) => {
          if (isThemeStyle(next)) onChange(next);
        }}
        className="grid w-full grid-cols-2 @min-[32rem]/settings:grid-cols-3"
      >
        {THEME_STYLES.map((theme) => {
          const colors = theme[mode];
          const preview = {
            '--preview-background': colors.background,
            '--preview-surface': colors.surface,
            '--preview-sidebar': colors.sidebar,
            '--preview-foreground': colors.foreground,
            '--preview-accent': colors.accent,
          } as CSSProperties;
          return (
            <ToggleGroupItem
              key={theme.id}
              value={theme.id}
              aria-label={theme.name}
              title={theme.description}
              data-theme-style-option={theme.id}
              className="group/style h-auto w-full flex-col items-stretch gap-0 overflow-hidden p-0 text-left whitespace-normal"
            >
              <span
                style={preview}
                aria-hidden="true"
                className="grid h-24 w-full grid-cols-[28%_1fr] overflow-hidden bg-(--preview-background)"
              >
                <span className="flex flex-col gap-2 bg-(--preview-sidebar) p-2 pt-3">
                  <span className="mb-1 h-1.5 w-4 rounded-full bg-(--preview-accent)" />
                  <span className="h-1 w-full rounded-full bg-(--preview-foreground)/20" />
                  <span className="h-1 w-4/5 rounded-full bg-(--preview-foreground)/10" />
                  <span className="h-1 w-3/5 rounded-full bg-(--preview-foreground)/10" />
                </span>
                <span className="flex min-w-0 flex-col justify-between p-3">
                  <span className="flex flex-col gap-1.5">
                    <span className="h-1.5 w-1/2 rounded-full bg-(--preview-accent)" />
                    <span className="h-1 w-full rounded-full bg-(--preview-foreground)/20" />
                    <span className="h-1 w-3/4 rounded-full bg-(--preview-foreground)/10" />
                  </span>
                  <span className="flex h-5 items-center justify-end rounded-sm border border-(--preview-accent)/25 bg-(--preview-surface) px-1">
                    <span className="size-2.5 rounded-xs bg-(--preview-accent)" />
                  </span>
                </span>
              </span>
              <span className="flex items-center justify-between gap-1 px-2.5 py-2">
                <span className="truncate text-xs font-medium">{theme.name}</span>
                <Check className="opacity-0 group-data-[state=on]/style:opacity-100" aria-hidden="true" />
              </span>
            </ToggleGroupItem>
          );
        })}
      </ToggleGroup>
    </section>
  );
}
