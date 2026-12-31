import { CameraOff, ImagePlus, LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { State } from '../shared/ui';

// Decode locally. A screenshot, video frame or invitation must not go to a
// third-party QR service. Only one camera or album result can claim this view.
export function Scanner({ onCode }: { onCode: (text: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const reading = useRef(false);
  const complete = useRef(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pictureError, setPictureError] = useState('');
  useEffect(() => {
    complete.current = false;
    let stream: MediaStream | undefined;
    let timer = 0;
    let epoch = 0;
    const target = video.current;
    if (!target) return;
    const inactive = (key: number) => key !== epoch || complete.current || document.hidden;
    const stop = () => {
      epoch++;
      stream?.getTracks().forEach((track) => track.stop());
      stream = undefined;
      target.srcObject = null;
      window.clearTimeout(timer);
    };
    async function start(target: HTMLVideoElement) {
      if (inactive(epoch)) return;
      const key = ++epoch;
      try {
        const source = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1440 } },
          audio: false,
        });
        if (inactive(key)) {
          source.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = source;
        target.srcObject = source;
        await target.play();
        const canvas = document.createElement('canvas');
        const decode = (await import('jsqr')).default;
        let capture = 0;
        function scan() {
          if (inactive(key)) return;
          if (!reading.current && target.readyState >= 2 && target.videoWidth && target.videoHeight) {
            // Match the visible square crop. Vary resolution to avoid sampling
            // every dense QR at the same fractional pixel pitch.
            const data = frame(canvas, target, target.videoWidth, target.videoHeight, capture++ % 2 ? 768 : 1152, true);
            const code = decode(data.data, data.width, data.height, { inversionAttempts: 'dontInvert' });
            if (code?.data) {
              complete.current = true;
              stop();
              onCode(code.data);
              return;
            }
          }
          timer = window.setTimeout(scan, 230);
        }
        scan();
      } catch {
        if (!inactive(key)) {
          stop();
          setError('请开启相机权限，或从相册选择二维码截图。');
        }
      }
    }
    const visibility = () => {
      if (document.hidden) stop();
      else if (!stream && target.isConnected) void start(target);
    };
    const dispose = () => {
      complete.current = true;
      stop();
      document.removeEventListener('visibilitychange', visibility);
    };
    document.addEventListener('visibilitychange', visibility);
    void start(target);
    return dispose;
  }, [onCode]);
  async function fromFile(file: File) {
    const finished = () => complete.current;
    if (finished() || reading.current) return;
    reading.current = true;
    setBusy(true);
    setPictureError('');
    const url = URL.createObjectURL(file);
    try {
      if (file.size > 16 * 1024 * 1024) throw new Error();
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement('canvas');
      const decode = (await import('jsqr')).default;
      for (const limit of [1800, 1024, 768, 640, 512, 400]) {
        if (complete.current) return;
        const data = frame(canvas, image, image.naturalWidth, image.naturalHeight, limit);
        const code = decode(data.data, data.width, data.height);
        if (code?.data) {
          complete.current = true;
          onCode(code.data);
          return;
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
      throw new Error();
    } catch {
      if (!complete.current) setPictureError('未识别到二维码，请选择清晰、完整且不超过 16 MB 的截图。');
    } finally {
      URL.revokeObjectURL(url);
      reading.current = false;
      if (!complete.current) setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-3">
      {error ? (
        <State icon={CameraOff} title="无法打开相机">
          {error}
        </State>
      ) : (
        <>
          <div className="relative mx-auto aspect-square w-full max-w-[min(48dvh,24rem)] overflow-hidden rounded-2xl bg-black">
            <video className="size-full object-cover" ref={video} playsInline muted autoPlay />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-[8%] rounded-xl border-2 border-white/70 shadow-[0_0_0_30rem_#0003]"
            />
          </div>
          <p className="hint text-center">将电脑上的配对二维码完整放入框中</p>
        </>
      )}
      <label className="action secondary cursor-pointer">
        {busy ? <LoaderCircle size={19} className="animate-spin" /> : <ImagePlus size={19} />}
        {busy ? '正在识别…' : '从相册选择'}
        <input
          className="sr-only"
          disabled={busy}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void fromFile(file);
            e.target.value = '';
          }}
        />
      </label>
      {pictureError && (
        <p role="alert" className="text-bad text-sm">
          {pictureError}
        </p>
      )}
    </div>
  );
}
function frame(canvas: HTMLCanvasElement, image: CanvasImageSource, w: number, h: number, limit: number, square = false) {
  const width = square ? Math.min(w, h) : w;
  const height = square ? width : h;
  const scale = Math.min(1, limit / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(image, (w - width) / 2, (h - height) / 2, width, height, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}
