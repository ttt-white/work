import { test } from 'node:test';
import assert from 'node:assert/strict';
import { subscribeDebug, tracePlugin, diagnosticReport, type DebugEntry } from '../../../src/chat/plugins/panels/debug-events.ts';
test('调试不记录事件内容、跨项目事件或任意名称', () => {
  const rows: DebugEntry[] = [];
  const off = subscribeDebug('a', (e) => rows.push(e));
  tracePlugin('b', '加载', 'frame');
  tracePlugin('a', '事件', 'PRIVATE_DATA');
  off();
  tracePlugin('a', '调用', 'settings.get');
  assert.equal(rows.length, 1);
  const report = diagnosticReport(Array(150).fill(rows[0]), 1, 2, false);
  assert.ok(!report.includes('PRIVATE_DATA'));
  assert.equal(JSON.parse(report).events.length, 100);
});
