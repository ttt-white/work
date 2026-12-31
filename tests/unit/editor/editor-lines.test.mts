import assert from 'node:assert/strict';
import test from 'node:test';
import {
  editorLineAt,
  editorLineTarget,
  editorLinkedLocation,
  indexEditorLines,
  visibleEditorLines,
} from '../../../src/chat/features/editor/lib/editor-lines.ts';

test('line targets support empty lines, trailing newline and UTF-16 caret offsets', () => {
  const text = 'a\n\n🙂b\n';
  const lines = indexEditorLines(text);
  assert.deepEqual(lines, [0, 2, 3, 7]);
  assert.equal(editorLineAt(lines, 2), 2);
  assert.equal(editorLineAt(lines, text.length), 4);
  assert.deepEqual(editorLineTarget(text, lines, '2'), { line: 2, offset: 2 });
  assert.deepEqual(editorLineTarget(text, lines, '3:2'), { line: 3, offset: 3 });
  assert.deepEqual(editorLineTarget(text, lines, '3:4'), { line: 3, offset: 6 });
  assert.deepEqual(editorLineTarget(text, lines, '4:1'), { line: 4, offset: 7 });
  for (const bad of ['0', '5', '3:0', '-1', '+1', '3:5', '2:2', '3:', '1:9999999999999999999999']) {
    assert.equal(editorLineTarget(text, lines, bad), null, bad);
  }
  assert.deepEqual(editorLineTarget('', indexEditorLines(''), '1'), { line: 1, offset: 0 });
});

test('authored file links clamp stale positions against the current draft', () => {
  const text = 'first\n🙂b\nlast';
  const lines = indexEditorLines(text);
  assert.deepEqual(editorLinkedLocation(text, lines, 2, 2), { line: 2, offset: 6 });
  assert.deepEqual(editorLinkedLocation(text, lines, 2, 99), { line: 2, offset: 9 });
  assert.deepEqual(editorLinkedLocation(text, lines, 99, 99), { line: 3, offset: text.length });
  assert.deepEqual(editorLinkedLocation('', [0], 99, 99), { line: 1, offset: 0 });
});

test('gutter only renders near the viewport and keeps partially visible rows aligned', () => {
  assert.deepEqual(visibleEditorLines(0, 100, 1, 24, 12), { start: 0, end: 1, offset: 12 });
  const visible = visibleEditorLines(24_025, 600, 50_000, 24, 12);
  assert.equal(visible.start, 999);
  assert.equal(visible.offset, -37);
  assert(visible.end - visible.start <= 29);
});
