import { useEffect, useState } from 'react';
import { backgroundMask, type BackgroundInput } from './image-background';
import type { Point } from './image-edits';
import { imageCanvas } from './image-render';

type Selection = { tolerance: number; sample: Point | null };
type Result = { selection: Selection; mask?: Uint8Array; error?: string };

export function useImageBackground(image: HTMLImageElement, previous: Uint8Array | undefined) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [result, setResult] = useState<Result>();
  function setBackground(next: Selection | null) {
    setResult(undefined);
    setSelection(next);
  }
  useEffect(() => {
    if (!selection) return;
    let worker: Worker | undefined;
    let stopped = false;
    const read = (): BackgroundInput => {
      const ctx = imageCanvas(image);
      const { width, height } = ctx.canvas;
      try {
        return { ...selection, width, height, pixels: ctx.getImageData(0, 0, width, height).data };
      } finally {
        ctx.canvas.width = ctx.canvas.height = 0;
      }
    };
    const finish = (mask: Uint8Array) => {
      if (stopped) return;
      worker?.terminate();
      let changed = false;
      let clearsImage = !selection.sample;
      for (let i = 0; i < mask.length; i++) {
        const before = previous?.[i] ?? 0;
        if (mask[i]! > before) changed = true;
        else mask[i] = before;
        if (mask[i] !== 255) clearsImage = false;
      }
      if (clearsImage) {
        setResult({ selection, error: '自动移除会清空整张图片，请降低容差或点图取色' });
        return;
      }
      setResult(changed ? { selection, mask } : { selection, error: '未找到背景，请在图中点选其他颜色' });
    };
    const fallback = () => {
      worker?.terminate();
      if (stopped) return;
      try {
        finish(backgroundMask(read()));
      } catch {
        setResult({ selection, error: '无法读取图片像素，请先调整图片大小' });
      }
    };
    // Release the worker and its transferred buffer on a new sample or close.
    const timer = window.setTimeout(() => {
      try {
        worker = new Worker(new URL('./image-background.worker.ts', import.meta.url), { type: 'module', name: 'Work image' });
        worker.onmessage = ({ data }: MessageEvent<Uint8Array>) => finish(data);
        worker.onerror = (event) => {
          event.preventDefault();
          fallback();
        };
        worker.onmessageerror = fallback;
        const input = read();
        worker.postMessage(input, [input.pixels.buffer]);
      } catch {
        fallback();
      }
    }, 100);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      worker?.terminate();
    };
  }, [image, selection, previous]);
  return { background: selection, setBackground, result: result?.selection === selection ? result : undefined };
}
