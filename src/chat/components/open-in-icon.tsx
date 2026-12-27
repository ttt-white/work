import { applicationPresets, iconFormats, presetForCommand, readApplicationIcon } from '@/chat/lib/open-in-applications';
import { Button } from '@/chat/ui/button';
import { Input } from '@/chat/ui/input';
import { RadioGroup, RadioGroupItem } from '@/chat/ui/radio-group';
import { cn } from '@/lib/class-names';
import type { OpenInApplication } from '@/mygo';
import { AppWindow, Braces, Globe, SquareTerminal, Upload } from 'lucide-react';
import { useRef, useState } from 'react';

const symbols = [
  { id: 'terminal', label: '终端', Icon: SquareTerminal },
  { id: 'braces', label: '代码', Icon: Braces },
  { id: 'browser', label: '浏览器', Icon: Globe },
];

export function ApplicationIcon({ command, icon, size = 14 }: Pick<OpenInApplication, 'command' | 'icon'> & { size?: number }) {
  const preset = icon ? applicationPresets.find((p) => p.id === icon) : presetForCommand(command);
  const image = icon?.startsWith('data:image/png;base64,') ? icon : preset?.image;
  const Icon = symbols.find((symbol) => symbol.id === icon)?.Icon ?? AppWindow;
  return image ? (
    <img
      className={cn('shrink-0 rounded-[2px] object-contain', preset?.id === 'zed' && 'dark:invert')}
      src={image}
      width={size}
      height={size}
      alt=""
      aria-hidden
      draggable={false}
    />
  ) : (
    <Icon size={size} aria-hidden />
  );
}

export function ApplicationIconPicker({ app, onChange }: { app: OpenInApplication; onChange: (icon: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const uploaded = app.icon?.startsWith('data:image/png;base64,');
  const upload = async (file: File) => {
    setPending(true);
    setError('');
    try {
      const icon = await readApplicationIcon(file);
      if (input.current) onChange(icon);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法上传图标');
    } finally {
      setPending(false);
    }
  };
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1.5 text-xs">应用图标</legend>
      <div className="flex flex-wrap items-center gap-2">
        <RadioGroup
          aria-label="应用图标"
          layout="inline"
          className="gap-1"
          disabled={pending}
          value={uploaded ? 'uploaded' : app.icon || 'auto'}
          onValueChange={(id) => {
            setError('');
            onChange(id === 'auto' ? '' : id);
          }}
        >
          <RadioGroupItem variant="pill" className="h-8 rounded-md" value="auto">
            自动
          </RadioGroupItem>
          {[...applicationPresets, ...symbols].map(({ id, label }) => (
            <RadioGroupItem
              key={id}
              variant="pill"
              className="size-8 justify-center rounded-md px-0"
              value={id}
              aria-label={label}
              title={label}
            >
              <ApplicationIcon command="" icon={id} size={18} />
            </RadioGroupItem>
          ))}
          {uploaded && (
            <RadioGroupItem
              variant="pill"
              className="size-8 justify-center rounded-md px-0"
              aria-label="已上传的图标"
              value="uploaded"
            >
              <ApplicationIcon {...app} size={18} />
            </RadioGroupItem>
          )}
        </RadioGroup>
        <Input
          ref={input}
          surface="plain"
          type="file"
          className="hidden"
          aria-label="上传应用图标"
          accept={iconFormats.join(',')}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void upload(file);
          }}
        />
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => input.current?.click()}>
          <Upload data-icon="inline-start" />
          {uploaded ? '更换图片' : '上传图标'}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : (
        <p className="text-muted-foreground text-[11px]">支持 PNG、JPG、WebP、SVG 和 ICO，最大 2 MB。</p>
      )}
    </fieldset>
  );
}
