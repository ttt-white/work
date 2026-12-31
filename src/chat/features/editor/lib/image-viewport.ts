export type ImageSize = { width: number; height: number };
export type ImageView = { scale: number; x: number; y: number };

export function fitImage(image: ImageSize, viewport: ImageSize, vector: boolean) {
  const available = (length: number) => length - Math.min(length / 2, 32);
  if (Math.min(viewport.width, viewport.height, image.width, image.height) <= 0) return 1;
  return Math.min(vector ? Infinity : 1, available(viewport.width) / image.width, available(viewport.height) / image.height);
}

// Keep small images centered and stop a pan when it reaches the far edge.
export function containImage(view: ImageView, image: ImageSize, viewport: ImageSize): ImageView {
  const bound = (offset: number, extra: number) => Math.sign(offset) * Math.min(Math.abs(offset), Math.max(0, extra / 2));
  return {
    scale: view.scale,
    x: bound(view.x, image.width * view.scale - viewport.width),
    y: bound(view.y, image.height * view.scale - viewport.height),
  };
}

export function zoomImage(view: ImageView, scale: number, fit: number, x = 0, y = 0): ImageView {
  const next = Math.max(Math.min(1, fit * 0.25), Math.min(Math.max(1, fit * 8), scale));
  const ratio = next / view.scale;
  return { scale: next, x: x + (view.x - x) * ratio, y: y + (view.y - y) * ratio };
}
