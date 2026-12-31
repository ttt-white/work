import assert from 'node:assert/strict';
import test from 'node:test';
import { containImage, fitImage, zoomImage } from '../../../src/chat/features/editor/lib/image-viewport.ts';

test('fit retains 16px padding, tiny viewports, and natural raster size', () => {
  const view = { width: 832, height: 632 };
  assert.equal(fitImage({ width: 1600, height: 900 }, view, false), 0.5);
  assert.equal(fitImage({ width: 80, height: 40 }, view, false), 1);
  assert.equal(fitImage({ width: 80, height: 40 }, view, true), 10);
  assert.equal(fitImage({ width: 80, height: 40 }, { width: 32, height: 50 }, false), 0.2);
});
test('zoom anchors to the pointer and always permits actual size', () => {
  const fit = { scale: 0.5, x: 0, y: 0 };
  const zoomed = zoomImage(fit, 1, 0.5, 110, 85);
  assert.deepEqual(zoomed, { scale: 1, x: -110, y: -85 });
  assert.deepEqual(zoomImage(zoomed, 0.5, 0.5, 110, 85), fit);
  assert.equal(zoomImage(fit, 100, 0.5).scale, 4);
  assert.equal(zoomImage(fit, 1, 0.01).scale, 1);
  assert.equal(zoomImage(fit, 1, 18).scale, 1);
});
test('drag and resize never leave an empty area behind an oversized image', () => {
  const image = { width: 900, height: 500 };
  const view = containImage({ scale: 1, x: 550, y: -90 }, image, { width: 800, height: 400 });
  assert.deepEqual(view, { scale: 1, x: 50, y: -50 });
  assert.equal(Math.abs(containImage(view, image, image).y), 0);
});
