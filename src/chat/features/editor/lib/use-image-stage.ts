import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { containImage, fitImage, zoomImage, type ImageSize, type ImageView } from './image-viewport';

export function useImageStage(size: ImageSize) {
  const stage = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [manual, setManual] = useState<ImageView | null>(null);
  const fit = fitImage(size, viewport, false);
  const view = containImage(manual ?? { scale: fit, x: 0, y: 0 }, size, viewport);
  const zoom = (scale: number, x = 0, y = 0) => setManual(containImage(zoomImage(view, scale, fit, x, y), size, viewport));
  const reset = () => setManual(null);
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (!event.deltaY || event.buttons) return;
      const box = el.getBoundingClientRect();
      const factor = Math.exp(-Math.max(-160, Math.min(160, event.deltaY)) * (event.deltaMode ? 0.08 : 0.003));
      zoom(view.scale * factor, event.clientX - box.left - box.width / 2, event.clientY - box.top - box.height / 2);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
  return { stage, fit, view, manual, reset, zoom, pan: setManual };
}
