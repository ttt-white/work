import test from 'node:test';
import assert from 'node:assert/strict';
import { getSchema } from '@tiptap/core';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { parseMarkdownSource, markdownWriter, richExtensions, previewBlocks } from '../../../src/chat/features/markdown/lib/markdown-document.ts';
import { markdownParts, richMarkdownSize, documentLink } from '../../../src/chat/features/markdown/lib/markdown-source.ts';
import { diskText, modelText, withFinalNewline } from '../../../src/chat/features/editor/lib/editor-text.ts';
import { editorSource } from '../../../src/chat/features/editor/lib/editor-view.ts';
import type { FileTabState, WorkbenchNode } from '../../../src/chat/store.tsx';
const schema = getSchema(richExtensions);
function editor(text: string) {
  const source = parseMarkdownSource(text);
  const doc = schema.nodeFromJSON(source.document);
  doc.check();
  const json = doc.toJSON();
  const write = markdownWriter(source, json);
  return { json, source, write };
}
test('Markdown body offsets keep a BOM and YAML or TOML preamble out of the editable content', () => {
  for (const head of ['', '\ufeff', '---\ntitle: 标题\n---\n\n', '\ufeff+++\nlabel = "test"\n+++\n', '---\n---\n']) {
    const original = head + '# 标题\n\n相同的内容\n\n相同的内容\n';
    const { json, write } = editor(original);
    const first = head.split('\n').length;
    assert.equal(json.content[0].type, 'heading');
    assert.equal(json.content[0].content[0].text, '标题');
    assert.deepEqual(write(json), {
      text: original,
      ranges: [{ lineNumber: first }, { lineNumber: first + 2 }, { lineNumber: first + 4 }],
    });
    json.content[1].content[0].text = '编辑';
    assert.equal(write(json).text, original.replace('相同的内容', '编辑'));
  }
  assert.equal(markdownParts('---\r\nk: v\r\n---\r\nbody').frontMatter, 'k: v');
  assert.equal(markdownParts('---\ntxt\n+++').frontMatter, null);
  const { json, write } = editor('---\n---');
  assert.equal(write(json).text, '---\n---');
  json.content[0].content = [{ type: 'text', text: 'new' }];
  assert.equal(write(json).text, '---\n---\nnew');
});
test('editing a paragraph preserves untouched delimiters, image blocks, definitions and unsafe raw HTML', () => {
  const original =
    '## Title ##\n\n<iframe src="local.html"></iframe>\n\n![image](a%20b.png)\n\n| A | B |\n| :---- | ---: |\n| e | 1 |\n\n[ref]: docs/file.md\n\nlast';
  const { json, write } = editor(original);
  assert.deepEqual(
    json.content.map((n: { type: string }) => n.type),
    ['heading', 'markdownLiteral', 'paragraph', 'table', 'markdownLiteral', 'paragraph'],
  );
  assert.equal(json.content[2].content[0].type, 'image');
  assert.equal(write(json).text, original);
  json.content.at(-1).content[0].text = 'next';
  assert.equal(write(json).text, original.replace('last', 'next'));
});
test('collapsible sections preserve their class and open state without executing HTML attributes', () => {
  const text = '<details open>\n<summary>Title &amp; more</summary>\n\n**First**\n\n</details>\n';
  const { json, write } = editor(text);
  assert.equal(json.content[0].type, 'details');
  assert.equal(json.content[0].attrs.open, true);
  assert.equal(write(json).text, text);
  json.content[0].attrs.open = false;
  assert.equal(write(json).text, text.replace(' open', ''));
  assert.equal(editor(text.replace(' open', ' onclick="bad()"')).json.content[0].type, 'markdownLiteral');
  const fenced = '```md\n' + text + '```\n';
  assert.equal(editor(fenced).json.content[0].type, 'codeBlock');
  const tree = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .parse(text + '\n# next');
  previewBlocks(text + '\n# next', 3)(tree);
  assert.equal(tree.children[0]?.data?.hName, 'details');
  assert.equal(tree.children[1]?.data?.hProperties?.['data-markdown-start'], 11);
});
test('source positions and saved text survive unchanged edits, mixed endings and explicit new-file choices', () => {
  const original = '\ufeffone\r\ntwo\nthree\r\n';
  assert.equal(diskText(original, modelText(original), 'lf', false), original);
  assert.equal(diskText(original, 'new\nline', 'lf', false), '\ufeffnew\r\nline');
  assert.equal(diskText('one\ntwo', 'new\nline', 'crlf', true), 'new\nline');
  assert.equal(diskText('', 'one\ntwo', 'auto', true), 'one\r\ntwo');
  assert.equal(diskText('', 'one\ntwo', 'lf', true), 'one\ntwo');
  assert.equal(diskText('empty', 'one\ntwo', 'crlf', false), 'one\r\ntwo');
  assert.equal(withFinalNewline('', 'crlf', false), '');
  assert.equal(withFinalNewline('\ufeff', 'crlf', false), '\ufeff');
  assert.equal(withFinalNewline('one\r\ntwo', 'lf', false), 'one\r\ntwo\r\n');
  assert.equal(withFinalNewline('ok\n', 'crlf', true), 'ok\n');
});
test('rich editor byte thresholds count multibyte text and preserve a hard upper limit', () => {
  const at = '字'.repeat(200 * 1024);
  assert.equal(richMarkdownSize(at), 'rich');
  assert.equal(richMarkdownSize(at + 'x'), 'confirm');
  assert.equal(richMarkdownSize('X'.repeat(1024 * 1024)), 'confirm');
  assert.equal(richMarkdownSize('😀'.repeat(262145)), 'source');
});
test('nested Markdown media, encoded paths and links resolve relative to the document', () => {
  const doc = 'one/two #/doc.md';
  assert.equal(documentLink(doc, './pic%20a.png'), 'one/two%20%23/pic%20a.png');
  assert.equal(documentLink(doc, '../note.md#L12'), 'one/note.md#L12');
  assert.equal(documentLink(doc, '../../../other.png'), '');
  assert.equal(documentLink(doc, '#section'), '#section');
  assert.equal(documentLink(doc, 'https://example.invalid/a'), 'https://example.invalid/a');
});
test('an earlier preview finds the matching editable tab, preferring an explicit split pairing', () => {
  const preview = {
    id: 'preview',
    kind: 'file',
    projectPath: '/a',
    path: 'doc.md',
    readOnly: true,
    status: 'ready',
    markdownMode: 'preview',
  } as FileTabState;
  const first = { ...preview, readOnly: false, markdownMode: 'rich' as const, id: 'source' };
  const other = { ...first, id: 'split' };
  const group = (...tabs: FileTabState[]) => ({ kind: 'group', group: { tabs } }) as WorkbenchNode;
  assert.equal(editorSource(group(preview, { ...first, projectPath: '/b' }), preview), preview);
  assert.equal(editorSource(group(preview, first), preview), first);
  assert.equal(
    editorSource({ kind: 'split', first: group(first), second: group(other) } as WorkbenchNode, {
      ...preview,
      markdownSource: 'split',
    }),
    other,
  );
});

test('editing adjacent Markdown lists preserves markers, list boundaries and note ranges', () => {
  for (const [a,b] of [['*','-'],['+','*'],['-','+'],['1.','2)'],['001)','5.']]) {
    for (const i of [0,1]) {
      const input = a+'  same\n'+b+' same\n';
      const {json,write}=editor(input);
      const change = (value:string) => { json.content[i].content[0].content[0].content[0].text=value; };
      change('edited');
      const edited = input.split('\n').map((s,j)=>i===j ? s.replace('same','edited'):s).join('\n');
      assert.deepEqual(write(json), {text:edited,ranges:[{lineNumber:1},{lineNumber:2}]});
      assert.deepEqual(editor(edited).json, json);
      assert.equal(diskText(input.replaceAll('\n','\r\n'),write(json).text,'lf',false), edited.replaceAll('\n','\r\n'));
      change('edited ');
      assert.equal(editor(write(json).text).json.content.length,2);
      change('same');
      assert.equal(write(json).text,input);
    }
  }
});

test('duplicate items, leading indentation, nested lists and nonconsecutive numbering survive editing',()=>{
  const input='  *  first\n     + child\n     + child2\n  * second\n- next\n';
  const {json,write}=editor(input);
  json.content[0].content[0].content[1].content[1].content[0].content[0].text='edited';
  assert.equal(write(json).text,input.replace('child2','edited'));
  assert.deepEqual(editor(write(json).text).json,json);
  const numbered=editor('   003) item\n   009) other\n1. last');
  assert.equal(numbered.json.content[0].content.length,2);
  numbered.json.content[0].content[0].content[0].content[0].text='other';
  assert.equal(numbered.write(numbered.json).text,'   003) other\n   009) other\n1. last');
  const repeated=editor('* one\n- two\n+ two');
  repeated.json.content[0].content[0].content[0].content[0].text='two';
  assert.equal(repeated.write(repeated.json).text,'* two\n- two\n+ two');
});

test('inserted and removed Markdown items inherit their list delimiter and preserve adjacent source',()=>{
  for (const [input, inserted] of [['* a\n* b\n- c','* a\n* new\n* b\n- c'],['003) a\n009) b\n1. c','003) a\n004) new\n009) b\n1. c']]) {
    const {json,write}=editor(input!);
    const items=json.content[0].content;
    const extra=structuredClone(items[0]);extra.content[0].content[0].text='new';
    items.splice(1,0,extra);
    assert.equal(write(json).text,inserted);
    assert.deepEqual(editor(write(json).text).json,json);
    items.splice(0,1);
    assert.deepEqual(editor(write(json).text).json,json);
    items.splice(0,1);
    assert.deepEqual(editor(write(json).text).json,json);
  }
  const {json,write}=editor('* first\n\nremove\n\n* second\n');
  json.content.splice(1,1);
  assert.deepEqual(editor(write(json).text).json,json);
});

test('task checkboxes, loose items and a changed sibling keep untouched Markdown verbatim',()=>{
  const checkbox=editor('+ [X] one\n+ [ ] two\n- next');
  checkbox.json.content[0].content[1].attrs.checked=true;
  assert.equal(checkbox.write(checkbox.json).text,'+ [X] one\n+ [x] two\n- next');
  const input='* __one__\n\n  untouched text\n\n*  two\n- c\n';
  const {json,write}=editor(input);
  json.content[0].content[1].content[0].content[0].text='edited';
  assert.equal(write(json).text,input.replace('two','edited'));
});

test('plain Markdown fast path preserves whitespace and never bypasses Markdown syntax',()=>{
  for(const text of ['\n\n标题\n\n\nText 123\n\n','a\nb','    code\n','\tcode','* bold','<tag>','www.example.com','abc@example.org','a  \nb','a &amp; b','# heading','---','ab\n===','**strong**','- [x] done','a  \n','1. text','a\n\nb\n']){
    const {json,write}=editor(text);
    assert.equal(write(json).text,text);
    assert.deepEqual(editor(write(json).text).json,json);
  }
  assert.equal(editor('    code').json.content[0].type,'codeBlock');
  assert.equal(editor('# heading').json.content[0].type,'heading');
  assert.equal(editor('**strong**').json.content[0].content[0].marks[0].type,'bold');
  assert.equal(editor('a\nb').json.content.length,1);
  assert.equal(richMarkdownSize('text\n\n'.repeat(2000)), 'rich');
  assert.equal(richMarkdownSize('text\r\n\r\n'.repeat(2001)), 'dense');
  assert.equal(richMarkdownSize('text\r\n'.repeat(5000)), 'rich');
  assert.equal(richMarkdownSize('text\n\n'.repeat(200000)), 'source');
});
