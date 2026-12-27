import { forwardRef } from 'react';
import type { LucideProps } from 'lucide-react';
import dingTalk from '../icons/dingtalk.png';
import tapd from '../icons/tapd.png';

// Only local, bundled images are eligible. A panel can name a brand but
// cannot supply a URL or markup to the trusted WebView.
function brandIcon(name: string, source: string) {
  return forwardRef<SVGSVGElement, LucideProps>(function BrandIcon({ size = 16, className, 'aria-label': label }, ref) {
    return (
      <svg
        ref={ref}
        data-brand={name}
        aria-label={label}
        aria-hidden={!label}
        className={className}
        width={size}
        height={size}
        viewBox="0 0 24 24"
      >
        <image href={source} width="24" height="24" />
      </svg>
    );
  });
}

export const DingTalkIcon = brandIcon('dingtalk', dingTalk);
export const brandIcons: Readonly<Record<string, typeof DingTalkIcon>> = {
  dingtalk: DingTalkIcon,
  // Unmodified site icon from https://www.tapd.cn/favicon_new.png
  tapd: brandIcon('tapd', tapd),
};
