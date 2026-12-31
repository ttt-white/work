import { Camera, ImagePlus, X } from 'lucide-react';
import type { TurnImage } from '../../../mygo';

// Re-encode a local bitmap to discard camera metadata and cap memory and wire
// size. No object URL survives the conversion or leaves this browser.
async function encode(file: File): Promise<TurnImage> {
  if (file.size > 24 * 1024 * 1024 || !/^image\/(png|jpe?g|webp|gif|heic|heif|avif)$/i.test(file.type))
    throw new Error('请选择 24 MiB 以内的照片或截图');
  const source = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = source;
    await image.decode();
    const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('此浏览器无法读取图片');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const data = canvas.toDataURL('image/jpeg', 0.86).split(',')[1];
    canvas.width = canvas.height = 0;
    if (!data || data.length > 4 * 1024 * 1024) throw new Error('图片过大，请裁剪后重试');
    return { mime: 'image/jpeg', data };
  } finally {
    URL.revokeObjectURL(source);
  }
}

type Props = {
  images: TurnImage[];
  setImages: (images: TurnImage[]) => void;
  disabled: boolean;
  run: (action: () => Promise<unknown>) => Promise<void>;
};
export function ImageInputs({ images, setImages, disabled, run }: Props) {
  function choose(files: File[]) {
    void run(async () => {
      if (files.length + images.length > 6) throw new Error('每轮最多添加 6 张图片');
      const next = images.slice();
      for (const file of files) next.push(await encode(file));
      setImages(next);
    });
  }
  return (
    <>
      {(['选择图片', '拍照'] as const).map((label, i) => (
        <label className={'icon relative ' + (disabled ? 'opacity-45' : '')} key={label}>
          {i ? <Camera size={18} /> : <ImagePlus size={18} />}
          <input
            type="file"
            className="absolute inset-0 size-full opacity-0"
            aria-label={label}
            accept="image/*"
            multiple={!i}
            {...(i ? { capture: 'environment' as const } : {})}
            disabled={disabled || images.length >= 6}
            onChange={(e) => {
              const files = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = '';
              if (files.length) choose(files);
            }}
          />
        </label>
      ))}
    </>
  );
}
export function Attachments({ images, setImages, disabled }: Omit<Props, 'run'>) {
  if (!images.length) return null;
  return (
    <div className="mx-3 flex shrink-0 gap-1 overflow-x-auto">
      {images.map((image, index) => (
        <button
          key={index}
          className="relative shrink-0"
          aria-label={'移除图片 ' + (index + 1)}
          disabled={disabled}
          onClick={() => setImages(images.filter((_, i) => i !== index))}
        >
          <img
            className="size-14 rounded-lg object-cover"
            alt={'图片 ' + (index + 1)}
            src={'data:' + image.mime + ';base64,' + image.data}
          />
          <X className="absolute top-0 right-0 rounded-full bg-black/70 text-white" size={20} />
        </button>
      ))}
    </div>
  );
}
