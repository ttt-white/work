import type { Attachment } from '../../../types.ts';

export type ImageEdit = {
  name: string;
  dataUrl: string;
  note: string;
  original?: Attachment | undefined;
};

export function applyImageEdit(attachments: Attachment[], draft: string, edit: ImageEdit) {
  const { name, dataUrl, note, original } = edit;
  if (original && !attachments.includes(original)) throw new Error('原附件已移除或已更改，请重新打开图片');
  if (!original && attachments.length >= 6) throw new Error('每条消息最多添加 6 个附件，请先移除一个附件');
  const start = dataUrl.indexOf(',') + 1;
  if (!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(dataUrl) || start === dataUrl.length)
    throw new Error('无法添加此格式的图片');
  const size = ((dataUrl.length - start) * 3) / 4 - (dataUrl.endsWith('==') ? 2 : dataUrl.endsWith('=') ? 1 : 0);
  if (size > 8 * 1024 * 1024) throw new Error('图片超过 8 MB，请缩小尺寸后再添加');
  const next: Attachment = { id: original?.id ?? crypto.randomUUID(), name, dataUrl, kind: 'image' };
  return {
    attachments: original ? attachments.map((item) => (item === original ? next : item)) : [...attachments, next],
    draft: note ? draft + (draft && !draft.endsWith('\n') ? '\n' : '') + note : draft,
  };
}
