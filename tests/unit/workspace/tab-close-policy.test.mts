import assert from 'node:assert/strict';
import test from 'node:test';
import { bulkCloseDecision, tabCloseBlock } from '../../../src/chat/features/workspace/lib/tab-close-policy.ts';

test('single close blocks running or queued chats and preserves pinned confirmation', () => {
  assert.equal(tabCloseBlock({ kind: 'chat', pinned: false, running: true }, { confirmPinned: true }), 'running-chat');
  assert.equal(tabCloseBlock({ kind: 'chat', pinned: false, queued: true }, { confirmPinned: true }), 'running-chat');
  assert.equal(tabCloseBlock({ kind: 'terminal', pinned: true }, { confirmPinned: true }), 'pinned-confirm');
  assert.equal(tabCloseBlock({ kind: 'terminal', pinned: true }, { confirmPinned: true, bypassPinnedConfirm: true }), null);
});

test('single file close prioritizes save, then dirty confirmation, then pin confirmation', () => {
  assert.equal(tabCloseBlock({ kind: 'file', pinned: true, saving: true, dirty: true }, { confirmPinned: true }), 'saving-file');
  assert.equal(tabCloseBlock({ kind: 'file', pinned: true, dirty: true }, { confirmPinned: true }), 'dirty-file');
  assert.equal(
    tabCloseBlock({ kind: 'file', pinned: true, dirty: true }, { confirmPinned: true, discardFile: true }),
    'pinned-confirm',
  );
  assert.equal(
    tabCloseBlock(
      { kind: 'file', pinned: true, dirty: true },
      { confirmPinned: true, discardFile: true, bypassPinnedConfirm: true },
    ),
    null,
  );
});

test('bulk close keeps pinned, saving and active chat tabs, confirms dirty files', () => {
  assert.equal(bulkCloseDecision({ kind: 'terminal', pinned: true }), 'keep');
  assert.equal(bulkCloseDecision({ kind: 'file', pinned: false, saving: true }), 'keep');
  assert.equal(bulkCloseDecision({ kind: 'chat', pinned: false, queued: true }), 'keep');
  assert.equal(bulkCloseDecision({ kind: 'file', pinned: false, dirty: true }), 'confirm-dirty');
  assert.equal(bulkCloseDecision({ kind: 'terminal', pinned: false }), 'close');
});
