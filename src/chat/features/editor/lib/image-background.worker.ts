import { backgroundMask, type BackgroundInput } from './image-background';

self.onmessage = ({ data }: MessageEvent<BackgroundInput>) => {
  const mask = backgroundMask(data);
  self.postMessage(mask, { transfer: [mask.buffer] });
};
