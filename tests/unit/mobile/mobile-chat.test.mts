import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatContent, historyModel, recentMessages } from '../../../src/chat/mobile/chat/chat-context.ts';
import type { Model } from '../../../src/mygo.ts';

const messages = [
  { role: 'user', text: '电脑上的原始问题' },
  { role: 'assistant', text: '第一段' },
  { role: 'assistant', text: '第二段 /check' },
];

test('手机接管 Codex 只恢复原线程，显示历史不再作为模型输入', () => {
  const resume = { threadId: 'test', filePath: '/host/record.jsonl' };
  assert.deepEqual(chatContent('codex', '接着说', messages, resume), {
    resume,
    prompt: '接着说',
    displayHistory: messages,
  });
  assert.deepEqual(chatContent('codex', '接着说', messages), { history: messages, prompt: '接着说' });
  const other = chatContent('claude', '继续', messages, resume);
  assert.equal(other.resume, undefined);
  assert.equal(other.history, undefined);
  assert.equal(other.displayHistory, messages);
  assert.match(other.prompt, /用户：电脑上的原始问题.*助手：第一段.*助手：第二段.*当前请求：继续/s);
  assert.equal(other.prompt.match(/电脑上的原始问题/g)?.length, 1);
  assert.ok(!chatContent('antigravity', '继续', messages).prompt.includes('第二段 /check'));
  assert.equal(chatContent('pi', '/run first', messages).prompt, '/run first');
});

test('手机续聊保留最新的 24 条可见文本，限制总长度且不自行补全问答', () => {
  assert.deepEqual(recentMessages([...messages, { role: 'tool', text: '不应写入模型' }, { role: 'user', text: ' ' }]), messages);
  const rows = Array.from({ length: 40 }, (_, i) => ({ role: 'user', text: String(i) }));
  assert.deepEqual(recentMessages(rows), rows.slice(-24));
  const tail = recentMessages([...rows, { role: 'assistant', text: '头' + '文'.repeat(48000) }]);
  assert.deepEqual(tail, [{ role: 'assistant', text: '文'.repeat(48000) }]);
  const emoji = recentMessages([{ role: 'assistant', text: '🌍' + '文'.repeat(47999) }]);
  assert.deepEqual(emoji, [{ role: 'assistant', text: '文'.repeat(47999) }]);
  const result = chatContent('claude', '追问', [{ role: 'user', text: '🙂' + '文'.repeat(47999) }]);
  assert.ok(result.prompt.isWellFormed());
});

test('手机优先选择电脑的智能体和模型，缺少该智能体时等待用户选择', () => {
  const models = [
    { agent: 'claude', value: 'default', default: true },
    { agent: 'pi', value: 'provider/model', default: false },
    { agent: 'pi', value: 'provider/other', default: true },
  ] as Model[];
  assert.equal(historyModel(models, 'pi', 'model'), models[1]);
  assert.equal(historyModel(models, 'pi', 'gone'), models[2]);
  assert.equal(historyModel(models, 'codex', 'gone'), undefined);
});
