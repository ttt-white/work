import { useEffect, useState } from 'react';
import { Maximize2, ScanQrCode } from 'lucide-react';
import { Button } from '../../../ui/button';
import { mobilePairURL } from '../lib/mobile-link';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '../../../ui/dialog';

// A QR rendering request must never expose an invitation to another site, a
// log, or a desktop navigation/open-URL handler. Stick to whole module sizes
// so dense, signed invitations remain scannable on non-Retina displays too.
export function RemoteMobileQR({ entry, link, fingerprint }: { entry: string; link: string; fingerprint: string }) {
  const [qr, setQR] = useState<{ url: string; image: string; modules: number }>();
  const url = mobilePairURL(entry, link);
  useEffect(() => {
    if (!url) return;
    let active = true;
    void import('qrcode')
      .then(async ({ default: encoder }) => {
        const margin = 4;
        const modules = encoder.create(url, { errorCorrectionLevel: 'M' }).modules.size + margin * 2;
        const image = await encoder.toDataURL(url, { errorCorrectionLevel: 'M', scale: 8, margin });
        if (active) setQR({ url, image, modules });
      })
      .catch(() => {
        if (active) setQR({ url, image: '', modules: 0 });
      });
    return () => {
      active = false;
    };
  }, [url]);
  if (!url) return null;
  return (
    <div className="flex shrink-0 flex-col items-center gap-1.5 text-center text-xs">
      <div className="flex items-center gap-1.5 font-medium">
        <ScanQrCode size={15} />
        用手机相机扫码连接
      </div>
      {qr?.url === url ? (
        qr.image ? (
          <Dialog>
            <DialogTrigger asChild>
              <Button
                variant="plain"
                type="button"
                aria-label="放大二维码"
                tooltip
                className="group border-border relative max-w-full cursor-zoom-in rounded-lg border bg-white"
              >
                <img
                  width={qr.modules * Math.max(2, Math.floor(320 / qr.modules))}
                  className="aspect-square max-w-full rounded-lg [image-rendering:pixelated]"
                  src={qr.image}
                  alt="手机配对二维码"
                  draggable={false}
                />
                <Maximize2 className="absolute -top-1.5 -right-1.5 size-5 rounded bg-white p-1 text-black/60 shadow" />
              </Button>
            </DialogTrigger>
            <DialogContent className="items-center gap-2 sm:max-w-2xl">
              <DialogHeader className="w-full">
                <DialogTitle>扫描配对二维码</DialogTitle>
              </DialogHeader>
              <img
                width={qr.modules * Math.floor(600 / qr.modules)}
                className="aspect-square max-h-[calc(100dvh-11rem)] max-w-full rounded-lg bg-white object-contain [image-rendering:pixelated]"
                src={qr.image}
                alt="放大的手机配对二维码"
                draggable={false}
              />
              <DialogDescription className="text-muted-foreground text-center text-xs leading-5 break-all">
                {entry}
                <br />
                主机指纹 · {fingerprint}
              </DialogDescription>
            </DialogContent>
          </Dialog>
        ) : (
          <p className="text-muted-foreground">二维码无法生成，请打开下方地址后粘贴配对链接。</p>
        )
      ) : (
        <div role="status" className="text-muted-foreground py-6">
          正在生成二维码…
        </div>
      )}
      <span className="text-muted-foreground max-w-full font-mono break-all select-text">{entry}</span>
      <span className="text-muted-foreground font-mono select-text">主机指纹 · {fingerprint}</span>
      <span className="text-muted-foreground">仅在自己的手机上打开，扫码后核对设备指纹。</span>
    </div>
  );
}
