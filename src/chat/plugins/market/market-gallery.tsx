import { ChevronLeft, ChevronRight, ImageOff } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../ui/dialog';
import { PluginImage } from './art';
import type { PluginListEntry } from './market';
import { CoverPreview } from './market-artwork';

export function MarketGallery({ entry }: { entry: PluginListEntry }) {
  const { cover, screenshots } = entry.images;
  const [selected, select] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const index = screenshots.findIndex((image) => image.url === selected);
  const current = screenshots[index];
  const count = screenshots.length;
  function step(delta: number) {
    if (count < 2) return;
    select(screenshots[(index + delta + count) % count]!.url);
  }
  if (!cover && !entry.palettes.length && !count) return null;
  const missing = (
    <span className="bg-muted text-muted-foreground flex aspect-[16/10] items-center justify-center gap-2 text-xs">
      <ImageOff className="size-4" />
      图片不可用
    </span>
  );
  return (
    <section aria-label="插件预览" className="flex min-w-0 flex-col gap-3">
      {(cover || !!entry.palettes.length) && (
        <div className="bg-muted relative aspect-[16/10] max-h-[42dvh] w-full overflow-hidden rounded-lg border border-(--work-divider)">
          <PluginImage
            cover
            image={cover}
            alt={cover?.alt}
            className="absolute inset-0 size-full object-contain"
            fallback={<CoverPreview entry={entry} detail />}
          />
        </div>
      )}
      {count > 0 && (
        <>
          <h3 className="text-[13px] font-semibold">
            截图<span className="text-muted-foreground ml-2 font-normal tabular-nums">{count}</span>
          </h3>
          <div className="scrollbar-sleek flex snap-x snap-mandatory gap-2 overflow-x-auto pb-1">
            {screenshots.map((image, i) => (
              <Button
                type="button"
                variant="plain"
                key={image.url}
                aria-label={'打开截图：' + (image.alt || '第 ' + (i + 1) + ' 张')}
                className="border-border hover:border-foreground/40 relative aspect-[16/10] w-[min(48%,14rem)] shrink-0 snap-start overflow-hidden rounded-lg border focus-visible:ring-inset"
                onClick={(event) => {
                  opener.current = event.currentTarget;
                  select(image.url);
                }}
              >
                <PluginImage image={image} className="block aspect-[16/10] w-full" lazy fallback={missing} />
              </Button>
            ))}
          </div>
          <Dialog
            open={!!current}
            onOpenChange={(open) => {
              if (!open) select(null);
            }}
          >
            <DialogContent
              className="max-w-5xl gap-3"
              onCloseAutoFocus={(event) => {
                if (opener.current?.isConnected) {
                  event.preventDefault();
                  opener.current.focus({ preventScroll: true });
                }
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                  event.preventDefault();
                  step(event.key === 'ArrowLeft' ? -1 : 1);
                }
              }}
            >
              <DialogTitle className="pr-7 text-sm font-semibold wrap-anywhere">{entry.name} · 截图</DialogTitle>
              {current && (
                <>
                  <div className="bg-muted relative flex min-h-0 justify-center overflow-hidden rounded-md">
                    <PluginImage
                      image={current}
                      alt={current.alt}
                      className="block max-h-[max(6rem,calc(100dvh-13rem))] w-full object-contain"
                      fallback={missing}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <DialogDescription className="text-muted-foreground min-w-0 flex-1 basis-36 text-[13px] wrap-anywhere">
                      {current.caption || current.alt}
                    </DialogDescription>
                    <div className="ml-auto flex items-center gap-1">
                      <span className="text-muted-foreground mr-2 text-xs tabular-nums" aria-live="polite">
                        第 {index + 1} 张，共 {count} 张
                      </span>
                      {count > 1 && (
                        <>
                          <Button variant="outline" size="icon-sm" aria-label="上一张截图" onClick={() => step(-1)}>
                            <ChevronLeft />
                          </Button>
                          <Button variant="outline" size="icon-sm" aria-label="下一张截图" onClick={() => step(1)}>
                            <ChevronRight />
                          </Button>
                        </>
                      )}
                    </div>
                  </div>
                </>
              )}
            </DialogContent>
          </Dialog>
        </>
      )}
    </section>
  );
}
