import { retryableDialog } from '@/chat/shared/components/retryable-lazy';
import type { ImageEdit } from '../../composer/lib/image-draft';
import type { Attachment } from '@/chat/types';

export type ViewerImage = {
  name: string;
  dataUrl: string;
  sourcePath?: string;
  workspacePath?: string | undefined;
};

export type ViewerProps = {
  original?: Attachment | null;
  onApply?: (edit: ImageEdit) => void;
  onClose: () => void;
};

const ImageViewer = retryableDialog('图片预览', () => import('./image-viewer'));

export function MediaViewer({ image, ...props }: ViewerProps & { image: ViewerImage | null }) {
  if (!image) return null;
  return (
    <ImageViewer
      key={props.original?.id ?? image.name + '\0' + (image.sourcePath ?? '')}
      image={image}
      {...props}
      onLoadErrorClose={props.onClose}
    />
  );
}
