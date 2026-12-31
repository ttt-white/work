import assert from 'node:assert/strict';
import test from 'node:test';
import {
  editedName,
  editHistory,
  imageNote,
  previewSize,
  resizeDimensions,
  sourcePoint,
  validSize,
  type EditHistory,
  type ImageFrame,
} from '../../../src/chat/features/editor/lib/image-edits.ts';

const base: ImageFrame = { width: 600, height: 360, marks: [], comments: [] };

test('调整尺寸使用原始比例并限制单边和总像素', () => {
  assert.deepEqual(resizeDimensions(base, 'width', 300, true), { width: 300, height: 180 });
  assert.deepEqual(resizeDimensions(base, 'height', 200, true), { width: 333, height: 200 });
  assert.deepEqual(resizeDimensions({ width: 300, height: 1 }, 'width', 1, true), { width: 1, height: 1 });
  assert.deepEqual(resizeDimensions({ width: 600, height: 360 }, 'height', 100, false), { width: 600, height: 100 });
  for (const width of [0, -1, 0.5, 16385, NaN, Infinity]) assert.equal(validSize({ width, height: 1 }), false);
  assert.ok(validSize({ width: 16384, height: 1 }));
  assert.ok(validSize({ width: 8000, height: 4000 }));
  assert.equal(validSize({ width: 8000, height: 4001 }), false);
});

test('预览缩小大图和长图，保持输出尺寸不变', () => {
  assert.deepEqual(previewSize(base), { width: 600, height: 360 });
  assert.deepEqual(previewSize({ width: 16384, height: 1 }), { width: 4096, height: 1 });
  const output = { width: 4000, height: 8000 };
  const { width, height } = previewSize(output);
  assert.ok(width * height <= 4194304 && height <= 4096);
  assert.ok(Math.abs(height - width * 2) <= 1);
  assert.deepEqual(output, { width: 4000, height: 8000 });
});

test('使用变换后画面的位置换算原图像素，拖出图外时停在边缘', () => {
  const box = { left: -200, top: 10, width: 800, height: 160 };
  assert.deepEqual(sourcePoint({ x: 0, y: 90 }, box, base), { x: 150, y: 180 });
  assert.deepEqual(sourcePoint({ x: 610, y: -10 }, box, base), { x: 600, y: 0 });
});

test('撤销和重做保留图层，编辑新分支后清空重做记录', () => {
  const removed = { ...base, mask: new Uint8Array([255]) };
  const resized = { ...removed, width: 300, height: 180 };
  let history: EditHistory = { past: [], current: base, future: [] };
  history = editHistory(editHistory(history, removed), resized);
  history = editHistory(history, 'undo');
  assert.equal(history.current, removed);
  assert.equal(editHistory(history, 'redo').current, resized);
  const branch = editHistory(history, {
    ...removed,
    comments: [{ size: base, point: { x: 0, y: 0 }, radius: 10, text: '调整' }],
  });
  assert.deepEqual(branch.future, []);
  assert.equal(editHistory(branch, 'redo').current, branch.current);
  assert.equal(branch.current.mask, removed.mask);
  assert.deepEqual(base.comments, []);
});

test('历史最多保留 60 步，同一张背景掩码只占一次内存', () => {
  const first = { ...base, mask: new Uint8Array(16_000_001) };
  let history: EditHistory = { past: [], current: first, future: [] };
  for (let width = 1; width < 100; width++) history = editHistory(history, { ...first, width });
  assert.equal(history.past.length, 60);
  const second = { ...base, mask: new Uint8Array(16_000_001) };
  history = editHistory(history, second);
  assert.equal(history.past.length, 60);
  history = editHistory(history, base);
  assert.deepEqual(history.past, [second]);
});

test('导出名称去掉目录、查询参数和重复后缀，评论序号随当前顺序生成', () => {
  assert.equal(editedName('C:\\images\\示意图-编辑.PNG'), '示意图-编辑.png');
  assert.equal(editedName('/test/my.photo.jpeg?version=2'), 'my.photo-编辑.png');
  assert.equal(editedName(''), '图片-编辑.png');
  const comments = ['改色', '缩小'].map((text) => ({ text, point: { x: 0, y: 0 }, radius: 8 }));
  assert.equal(imageNote(comments, '  看这里 '), '看这里\n图中标记 1：改色\n图中标记 2：缩小');
  assert.equal(imageNote(comments.slice(1), ''), '图中标记 1：缩小');
});
