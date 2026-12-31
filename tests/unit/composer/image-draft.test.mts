import assert from 'node:assert/strict';
import test from 'node:test';
import { applyImageEdit } from '../../../src/chat/features/composer/lib/image-draft.ts';
import type { Attachment } from '../../../src/chat/types.ts';

const image: Attachment = { id: 'id', name: 'raw.jpg', dataUrl: 'data:image/jpeg;base64,YQ==', kind: 'image' };
const file: Attachment = { id: 'doc', name: 'text.txt', dataUrl: '', kind: 'file', text: 'text' };
const edit = { name: 'raw-编辑.png', dataUrl: 'data:image/png;base64,YWI=', note: '保留边框' };

test('更新附件保留原顺序、身份和其他文件，不修改原图或重复插入换行', () => {
  const attachments = [file, image];
  const next = applyImageEdit(attachments, '草稿\n', { ...edit, original: image });
  assert.equal(next.attachments[0], file);
  assert.deepEqual(next.attachments[1], { ...image, name: edit.name, dataUrl: edit.dataUrl });
  assert.equal(attachments[1], image);
  assert.equal(image.name, 'raw.jpg');
  assert.equal(next.draft, '草稿\n保留边框');
  assert.throws(() => applyImageEdit(next.attachments, '', { ...edit, original: image }), /已移除或已更改/);
});

test('历史图生成新附件，草稿已满时仍可原位更新', () => {
  const next = applyImageEdit([image], '草稿', { ...edit, note: '' });
  assert.equal(next.draft, '草稿');
  assert.equal(next.attachments[0], image);
  assert.notEqual(next.attachments[1]!.id, image.id);
  const full = Array.from({ length: 6 }, (_, id) => ({ ...image, id: String(id) }));
  assert.throws(() => applyImageEdit(full, '', edit), /最多添加 6 个附件/);
  assert.equal(applyImageEdit(full, '', { ...edit, original: full[2]! }).attachments.length, 6);
});

test('按解码字节数校验 8 MiB 上限，排除空图片和其他资源', () => {
  const data = 'data:image/png;base64,' + Buffer.alloc(8 * 1024 * 1024).toString('base64');
  assert.equal(applyImageEdit([], '', { ...edit, dataUrl: data }).attachments.length, 1);
  assert.throws(() => applyImageEdit([], '', { ...edit, dataUrl: data.replace(/=$/, 'A') }), /8 MB/);
  for (const dataUrl of [
    'data:image/png;base64,',
    'data:image/svg+xml;base64,YQ==',
    'blob:local',
    'https://example.test/a.png',
  ]) {
    assert.throws(() => applyImageEdit([], '', { ...edit, dataUrl }), /格式/);
  }
});
