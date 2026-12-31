import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeRuns, csvRows } from '../../../src/chat/shared/lib/metrics.ts';
test('hourly runs count once across the full 7-day window', () => {
  const now = 1800000000000;
  const rows = Array.from({ length: 169 }, (_, i) => ({
    at: now - 500 - i * 3600000,
    id: 'r' + i,
    automationId: 'a',
    number: i,
    duration: 3000,
    status: i < 3 ? 'dispatch_failed' : i === 4 ? 'skipped_precheck' : 'completed',
    reason: 'timeout',
    tokens: 4,
  }));
  const r = analyzeRuns([...rows, ...rows], now, 7);
  assert.equal(r.rows.length, 168);
  assert.equal(r.streak, 3);
  assert.equal(r.skipped, 1);
  assert.equal(r.average, 3000);
  assert.equal(r.reasons.get('timeout'), 3);
  assert.equal(csvRows([['=1', 'a"b']]), '"\'=1","a""b"');
});
