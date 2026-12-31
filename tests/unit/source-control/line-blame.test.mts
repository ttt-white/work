import assert from 'node:assert/strict';
import test from 'node:test';
import { blameDetails, blameLabel, lineAttribution } from '../../../src/chat/features/source-control/lib/line-blame.ts';

const original = {
  hash: '1'.repeat(40),
  time: 1_700_000_000,
  author: '作者',
  email: 'author@example.invalid',
  subject: '原始提交',
};
const edit = { ...original, hash: '2'.repeat(40), subject: '修改第二行' };
const base = { text: '\ufeff一\r\n二\r\n三\r\n', commits: [original, edit], lines: [0, 1, 0] };
test('line blame follows committed lines across local inserts, deletes, and mixed line endings', () => {
  assert.deepEqual(lineAttribution(base, ['一', '二', '三', '']), [original, edit, original, undefined]);
  assert.deepEqual(lineAttribution(base, ['新', '一', '二', '修改', '']), [null, original, edit, null, undefined]);
  assert.deepEqual(lineAttribution(base, ['二', '三', '']), [edit, original, undefined]);
  assert.equal(lineAttribution({ ...base, text: '' }, ['未跟踪']), undefined);
  assert.equal(lineAttribution(base, Array<string>(120001).fill('a')), undefined);
});
test('blame summary distinguishes draft lines and preserves commit information', () => {
  assert.equal(blameLabel(null), '未提交的更改');
  assert.equal(blameLabel(original, original.time * 1000 + 60_000), '作者，1分钟前');
  const details = blameDetails(edit);
  assert.equal(details[0], '作者 <author@example.invalid>');
  assert.match(details[1]!, /22222222$/);
  assert.equal(details[2], edit.subject);
});
