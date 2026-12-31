import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { PluginService } from '../../../mygo';
import { cn } from '@/lib/class-names';
import type { HostImage } from './market';
import { releaseKey } from '../model';

// Repeated chart, grid and detail appearances share one verified transfer. No remote
// URLs are ever assigned to an img in the trusted WebView.
const pending = new Map<string, { request: Promise<string>; abort: AbortController; users: number }>();
const recent = new Map<string, string>();
let size = 0;
function acquire(id: string, image: HostImage) {
  const cached = recent.get(id);
  if (cached) return { request: Promise.resolve(cached), release: () => {} };
  let item = pending.get(id);
  if (!item) {
    const abort = new AbortController();
    const { manifest, source } = image.release;
    const request = PluginService.screenshot
      .with({ signal: abort.signal })(manifest.key, manifest.hash, source, image.index)
      .then(async (url) => {
        if (abort.signal.aborted || !/^data:image\/(png|jpeg|webp);base64,/.test(url)) throw new Error('图片不可用');
        // Leave the palette or type illustration in place until the cover can be painted.
        const bitmap = new Image();
        bitmap.src = url;
        await bitmap.decode();
        abort.signal.throwIfAborted();
        size += url.length;
        recent.set(id, url);
        for (const [key, value] of recent) {
          if (size <= 16 * 1024 * 1024) break;
          size -= value.length;
          recent.delete(key);
        }
        return url;
      })
      .finally(() => {
        if (pending.get(id)?.abort === abort) pending.delete(id);
      });
    item = { request, abort, users: 0 };
    pending.set(id, item);
  }
  item.users++;
  return {
    request: item.request,
    release: () => {
      if (--item.users === 0 && pending.get(id) === item) {
        item.abort.abort();
        pending.delete(id);
      }
    },
  };
}
type ImageProps = { alt?: string | undefined; lazy?: boolean; className?: string; fallback: ReactNode; cover?: boolean };
export function PluginImage({ image, ...props }: ImageProps & { image: HostImage | undefined }) {
  if (!image) return <>{props.fallback}</>;
  const id = releaseKey(image.release) + ':' + image.url;
  return <VerifiedImage key={id} image={image} id={id} {...props} />;
}
function VerifiedImage({
  image,
  id,
  alt = '',
  lazy = false,
  className,
  fallback,
  cover = false,
}: ImageProps & { image: HostImage; id: string }) {
  const root = useRef<HTMLSpanElement>(null);
  const [url, setURL] = useState(() => recent.get(id));
  // Snapshot refreshes re-create objects. Keep the in-flight request for the same
  // verified bytes, and retry a previous miss only after a successful catalog check.
  const begin = useEffectEvent(() => acquire(id, image));
  const [failedAt, fail] = useState<number>();
  const failed = failedAt === image.checked;
  const finish = useEffectEvent((value: string) => {
    if (value) setURL(value);
    else fail(image.checked);
  });
  useEffect(() => {
    if (url || failed) return;
    let active = true;
    let transfer: ReturnType<typeof acquire> | undefined;
    function start() {
      if (transfer || !active) return;
      transfer = begin();
      void transfer.request
        .catch(() => '')
        .then((value) => {
          if (active) finish(value);
        });
    }
    let observer: IntersectionObserver | undefined;
    if (lazy && root.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            observer?.disconnect();
            start();
          }
        },
        { rootMargin: '400px 0px' },
      );
      observer.observe(root.current);
    } else start();
    return () => {
      active = false;
      observer?.disconnect();
      transfer?.release();
    };
  }, [lazy, url, failed]);
  if (url)
    return (
      <img
        alt={alt}
        src={url}
        decoding="async"
        className={cn('object-cover', className)}
        onError={() => {
          if (recent.delete(id)) size -= url.length;
          fail(image.checked);
          setURL(undefined);
        }}
      />
    );
  if (failed) return <>{fallback}</>;
  if (cover)
    return (
      <>
        {fallback}
        <span ref={root} data-plugin-cover-pending="" aria-hidden className="pointer-events-none absolute inset-0" />
      </>
    );
  return (
    <span ref={root} aria-hidden className={cn('relative block aspect-[16/10]', className)}>
      <span className="plugin-skeleton-bar block size-full" />
    </span>
  );
}
