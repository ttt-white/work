import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from '@tiptap/pm/model';
import { promptDocument, promptLeafText, promptSkills, promptTextPosition, SKILL_NODE } from '../../../src/chat/features/composer/lib/prompt-document.ts';
import { retainedPicks, turnSkills, type PickedSkill } from '../../../src/chat/features/composer/lib/slash-picker.ts';

const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: { content: 'inline*' },
    text: { group: 'inline' },
    hardBreak: { group: 'inline', inline: true },
    [SKILL_NODE]: { group: 'inline', inline: true, atom: true, attrs: { skill: { default: null } } },
  },
});
const skill: PickedSkill = { agent: 'codex', name: 'audit', token: '$audit', path: '/repo/audit/SKILL.md' };

test('多段文本、空行和表情经过编辑器往返后，只还原选定的同名技能', () => {
  const text = '🔍 $audit\n\n请用 $audit 检查\n';
  const offset = text.lastIndexOf(skill.token);
  const picks = [{ ...skill, offset }];
  const doc = schema.nodeFromJSON(promptDocument(text, picks));
  assert.deepEqual(promptSkills(doc), picks);
  for (let at = 0; at <= text.length; at++) {
    const pos = promptTextPosition(doc, at);
    const expected = at > offset && at < offset + skill.token.length ? offset : at;
    assert.equal(doc.textBetween(0, pos, '\n', promptLeafText), text.slice(0, expected));
  }
  assert.deepEqual(promptSkills(schema.nodeFromJSON(promptDocument(text.slice(1), picks))), []);
});

test('硬换行后技能的偏移随去除首尾空白和合并队列而变化，重复路径只发送一次', () => {
  const doc = schema.node('doc', null, [
    schema.node('paragraph', null, [
      schema.text('  任务'),
      schema.node('hardBreak'),
      schema.node(SKILL_NODE, { skill }),
      schema.text('  '),
    ]),
  ]);
  const text = doc.textBetween(0, doc.content.size, '\n', promptLeafText);
  assert.equal(text, '  任务\n$audit  ');
  const trimmed = retainedPicks(text.trim(), promptSkills(doc), -2);
  assert.deepEqual(trimmed, [{ ...skill, offset: 3 }]);
  const header = '排队消息 #2\n\n';
  const merged = header + text.trim();
  const shifted = retainedPicks(merged, trimmed, header.length);
  assert.deepEqual(shifted, [{ ...skill, offset: merged.indexOf(skill.token) }]);
  assert.deepEqual(turnSkills(merged, [...shifted, ...shifted]), [{ name: skill.name, path: skill.path }]);
  assert.deepEqual(turnSkills('$audit', shifted), []);
});
