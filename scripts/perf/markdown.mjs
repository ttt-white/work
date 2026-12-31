// node --experimental-strip-types --expose-gc scripts/perf/markdown.mjs
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { getSchema } from '@tiptap/core';
import { markdownWriter, parseMarkdownSource, richExtensions } from '../../src/chat/features/markdown/lib/markdown-document.ts';

const schema = getSchema(richExtensions);
const median = (samples) => samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)];
function measure(input, count) {
  const times = [], heap = [], edits = [];
  for (let i = -2; i < 5; i++) {
    global.gc?.();
    const before = process.memoryUsage().heapUsed;
    const start = performance.now();
    const source = parseMarkdownSource(input);
    const elapsed = performance.now() - start;
    const used = process.memoryUsage().heapUsed - before;
    assert.equal(source.blocks.length, count);
    const doc = schema.nodeFromJSON(source.document).toJSON();
    const write = markdownWriter(source, doc);
    assert.equal(write(doc).text, input);
    doc.content.at(-1).content[0].text = 'edited';
    const edit = performance.now();
    const output = write(doc).text;
    const editMs = performance.now() - edit;
    assert.equal(output, input.slice(0, input.trimEnd().lastIndexOf('\n') + 1) + 'edited\n\n');
    if (i >= 0) {
      times.push(elapsed);
      heap.push(used / (1024 * 1024));
      edits.push(editMs);
    }
  }
  return { parseMs: median(times), minMs: Math.min(...times), maxMs: Math.max(...times), heapDeltaMiB: median(heap), editMs: median(edits) };
}
for (const count of [100, 1000, 5000]) {
  const paragraph = 'x'.repeat(100000 / count - 2) + '\n\n';
  const input = paragraph.repeat(count);
  console.log('plain', count, Buffer.byteLength(input), measure(input, count));
}
const mixed = ('## Title\n\nA **bold** word with [a link](doc.md).\n\n一段中文说明\n\n* task\n  * child\n\nplain text\n\n').repeat(100);
console.log('mixed', 500, Buffer.byteLength(mixed), measure(mixed, 500));
