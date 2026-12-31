import assert from 'node:assert/strict';
import test from 'node:test';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { isLocalRasterImagePath, remarkLinkedImagePreviews } from '../../../src/chat/features/markdown/lib/markdown-linked-images.ts';

function parse(source: string) {
  return unified().use(remarkParse).parse(source);
}

function previews(tree: ReturnType<typeof parse>) {
  return tree.children.flatMap((paragraph) =>
    paragraph.type === 'paragraph' && Object.hasOwn(paragraph.data?.hProperties ?? {}, 'dataNativeChatLinkedImage')
      ? paragraph.children.flatMap((node) => (node.type === 'image' ? [[node.url, node.alt]] : []))
      : [],
  );
}

test('keeps links and adds previews in order for relative and encoded file destinations', () => {
  const source =
    '![组合](compare.png)\n\n[修改前](./before.png) · [修改后][after]\n\n[after]: <file:///example/after%20picture.png>';
  const tree = parse(source);
  const authored = structuredClone(tree.children);
  remarkLinkedImagePreviews()(tree);
  assert.deepEqual(previews(tree), [
    ['./before.png', '修改前'],
    ['file:///example/after%20picture.png', '修改后'],
  ]);
  assert.deepEqual(
    tree.children.filter((_, i) => i !== 2),
    authored,
  );
});

test('does not repeat explicit previews or duplicate one image within a paragraph', () => {
  const tree = parse('![already][a] [same](./before.png) [one](new%20image.png) [two](./new%20image.png)\n\n[a]: before.png');
  remarkLinkedImagePreviews()(tree);
  assert.deepEqual(previews(tree), [['new%20image.png', 'one']]);
});

test('external, malformed and non-raster targets never get automatic previews', () => {
  for (const url of [
    'https://example.test/a.png',
    'file://external/a.png',
    '//example.test/a.png',
    'a.svg',
    'file:///a.png?x=1',
    'file:a.png',
    '%ZZ.png',
    'x%00.png',
  ]) {
    assert.equal(isLocalRasterImagePath(url), false, url);
  }
  const tree = parse('[web](https://example.test/a.png) [svg](a.svg) [anchor](#a.png)');
  const before = structuredClone(tree);
  remarkLinkedImagePreviews()(tree);
  assert.deepEqual(tree, before);
});
