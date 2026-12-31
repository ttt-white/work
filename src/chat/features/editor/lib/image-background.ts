import type { Point } from './image-edits.ts';

export type BackgroundInput = {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  tolerance: number;
  sample: Point | null;
};

// Sample the perimeter instead of assuming the top-left pixel is background.
// Group close shades before averaging so JPEG noise doesn't split a color.
function edgeColor({ width, height, pixels }: BackgroundInput) {
  const bins = new Map<number, number[]>();
  let best = [0, 0, 0, 0];
  const collect = (p: number) => {
    const i = 4 * p;
    if (pixels[i + 3]! < 128) return;
    const r = pixels[i]!,
      g = pixels[i + 1]!,
      b = pixels[i + 2]!;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bin = bins.get(key) ?? [0, 0, 0, 0];
    bin[0]! += r;
    bin[1]! += g;
    bin[2]! += b;
    bin[3]!++;
    bins.set(key, bin);
    if (bin[3]! > best[3]!) best = bin;
  };
  for (let x = 0; x < width; x++) {
    collect(x);
    collect((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    collect(y * width);
    collect(y * width + width - 1);
  }
  if (!best[3]) return null;
  return [0, 1, 2].map((i) => Math.round(best[i]! / best[3]!));
}

// A scanline flood fill keeps disconnected details (e.g. a white logo on a
// colored object). The stack holds runs, not a four-byte index for every pixel.
export function backgroundMask(input: BackgroundInput): Uint8Array {
  const { width, height, pixels, sample, tolerance } = input;
  const mask = new Uint8Array(width * height);
  const seed = sample
    ? Math.max(0, Math.min(height - 1, Math.floor(sample.y))) * width + Math.max(0, Math.min(width - 1, Math.floor(sample.x)))
    : 0;
  const color = sample ? pixels.subarray(4 * seed, 4 * seed + 3) : edgeColor(input);
  if (!color || (sample && !pixels[4 * seed + 3])) return mask;
  const r = color[0]!,
    g = color[1]!,
    b = color[2]!;
  const limit = 3 * tolerance * tolerance;
  const soft = 3 * (tolerance + Math.min(14, tolerance / 2)) ** 2;
  const coverage = (p: number) => {
    const i = p * 4;
    if (mask[p] || !pixels[i + 3]) return 0;
    const d = (pixels[i]! - r) ** 2 + (pixels[i + 1]! - g) ** 2 + (pixels[i + 2]! - b) ** 2;
    if (d <= limit) return 255;
    if (d >= soft) return 0;
    return Math.round((255 * (soft - d)) / (soft - limit));
  };
  const stack: number[] = [];
  function fill(start: number) {
    if (!coverage(start)) return;
    stack.push(start);
    while (stack.length) {
      let p = stack.pop()!;
      if (!coverage(p)) continue;
      const left = p - (p % width),
        right = left + width;
      while (p > left && coverage(p - 1)) p--;
      let above = false,
        below = false;
      for (; p < right; p++) {
        const alpha = coverage(p);
        if (!alpha) break;
        mask[p] = alpha;
        const up = p >= width && !!coverage(p - width);
        const down = p + width < mask.length && !!coverage(p + width);
        if (up && !above) stack.push(p - width);
        if (down && !below) stack.push(p + width);
        above = up;
        below = down;
      }
    }
  }
  if (sample) fill(seed);
  else {
    for (let x = 0; x < width; x++) {
      fill(x);
      fill((height - 1) * width + x);
    }
    for (let y = 1; y < height - 1; y++) {
      fill(y * width);
      fill(y * width + width - 1);
    }
  }
  return mask;
}
