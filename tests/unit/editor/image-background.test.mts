import assert from 'node:assert/strict';
import test from 'node:test';
import { backgroundMask, type BackgroundInput } from '../../../src/chat/features/editor/lib/image-background.ts';

function grid(...rows: string[]): BackgroundInput {
  const colors: Record<string, number[]> = {
    '.': [255, 255, 255, 255],
    '#': [0, 64, 128, 255],
    '-': [0, 0, 0, 0],
    '+': [242, 242, 242, 255],
  };
  const pixels = new Uint8ClampedArray([...rows.join('')].flatMap((char) => colors[char]!));
  return { width: rows[0]!.length, height: rows.length, pixels, sample: null, tolerance: 0 };
}

test('边缘主色排除左上角的前景，保留与背景同色的封闭细节', () => {
  const input = grid('#....', '.###.', '.#.#.', '.###.', '.....');
  const mask = backgroundMask(input);
  assert.equal(mask[0], 0);
  assert.equal(mask[12], 0);
  assert.equal(mask.filter((alpha) => alpha === 255).length, 15);
  assert.equal(input.pixels[3], 255);
  assert.equal(input.pixels[7], 255);
});

test('手动取色仅移除点击点连通区域，边界像素可选', () => {
  const input = grid('..#', '.#.', '#..');
  assert.deepEqual([...backgroundMask({ ...input, sample: { x: 3, y: 3 } })], [0, 0, 0, 0, 0, 255, 0, 255, 255]);
  assert.deepEqual([...backgroundMask({ ...input, sample: { x: -1, y: -1 } })], [255, 255, 0, 255, 0, 0, 0, 0, 0]);
});

test('透明周边不参与识别，手动点击透明点不改变画面', () => {
  const input = grid('---', '-.-', '---');
  assert.equal(backgroundMask(input).some(Boolean), false);
  assert.equal(backgroundMask({ ...input, sample: { x: 0, y: 0 } }).some(Boolean), false);
  assert.equal(backgroundMask({ ...input, sample: { x: 1, y: 1 } })[4], 255);
});

test('容差过渡会产生部分透明像素，透明间隔阻断填充', () => {
  const input = { ...grid('.+.-.'), sample: { x: 0, y: 0 } };
  assert.deepEqual([...backgroundMask(input)], [255, 0, 0, 0, 0]);
  const mask = backgroundMask({ ...input, tolerance: 10 });
  assert.ok(mask[1]! > 0 && mask[1]! < 255);
  assert.deepEqual([...backgroundMask({ ...input, tolerance: 13 })], [255, 255, 255, 0, 0]);
});
