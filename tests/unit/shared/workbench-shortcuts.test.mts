import assert from 'node:assert/strict';
import test from 'node:test';
import {
  pluginMarketShortcut,
  workbenchShortcut,
  workbenchShortcutTargetAllows,
  workspaceShortcut,
} from '../../../src/chat/shared/lib/workbench-shortcuts.ts';

function keyboardEvent(
  key: string,
  options: Partial<
    Pick<
      KeyboardEvent,
      'code' | 'altKey' | 'ctrlKey' | 'defaultPrevented' | 'isComposing' | 'metaKey' | 'repeat' | 'shiftKey' | 'keyCode'
    >
  > = {},
): KeyboardEvent {
  return { key, ...options } as KeyboardEvent;
}

test('插件市场快捷键遵循平台键位，兼容 Option 字符，不接管输入法或修饰键组合', () => {
  const mac = keyboardEvent('≈', { code: 'KeyX', altKey: true, metaKey: true });
  const other = keyboardEvent('Y', { ctrlKey: true, shiftKey: true });
  assert.ok(pluginMarketShortcut(mac, true));
  assert.ok(pluginMarketShortcut(other, false));
  assert.ok(!pluginMarketShortcut(mac, false));
  assert.ok(!pluginMarketShortcut(other, true));
  assert.ok(!pluginMarketShortcut({ ...mac, shiftKey: true }, true));
  assert.ok(!pluginMarketShortcut({ ...other, altKey: true }, false));
  for (const excluded of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { defaultPrevented: true }]) {
    assert.ok(!pluginMarketShortcut({ ...mac, ...excluded }, true));
    assert.ok(!pluginMarketShortcut({ ...other, ...excluded }, false));
  }
});

test('workbench shortcuts recognize platform modifier and reject modified variants', () => {
  assert.equal(workbenchShortcut(keyboardEvent('t', { metaKey: true }), true), 'new-tab');
  assert.equal(workbenchShortcut(keyboardEvent('w', { metaKey: true }), true), 'close-tab');
  assert.equal(workbenchShortcut(keyboardEvent(',', { metaKey: true }), true), 'open-settings');
  assert.equal(workbenchShortcut(keyboardEvent('t', { metaKey: true, shiftKey: true }), true), 'reopen-tab');
  assert.equal(workbenchShortcut(keyboardEvent('w', { metaKey: true, shiftKey: true }), true), null);
  assert.equal(workbenchShortcut(keyboardEvent(',', { metaKey: true, altKey: true }), true), null);
  assert.equal(workbenchShortcut(keyboardEvent('t', { ctrlKey: true }), false), 'new-tab');
  assert.equal(workbenchShortcut(keyboardEvent('w', { ctrlKey: true }), false), 'close-tab');
  assert.equal(workbenchShortcut(keyboardEvent(',', { ctrlKey: true }), false), 'open-settings');
  assert.equal(workbenchShortcut(keyboardEvent('t', { ctrlKey: true, shiftKey: true }), false), 'reopen-tab');
  assert.equal(workbenchShortcut(keyboardEvent('w', { ctrlKey: true, shiftKey: true }), false), null);
  assert.equal(workbenchShortcut(keyboardEvent(',', { ctrlKey: true, altKey: true }), false), null);
});

test('workbench shortcuts ignore repeated, composing, IME and already handled events', () => {
  for (const options of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
    assert.equal(workbenchShortcut(keyboardEvent('t', { metaKey: true, ...options }), true), null);
    assert.equal(workbenchShortcut(keyboardEvent('t', { ctrlKey: true, ...options }), false), null);
  }
});

test('app shortcuts leave editable, overlay and terminal targets to their owners', () => {
  const target = (...selectors: string[]) => ({
    closest: (selector: string) => (selectors.includes(selector) ? {} : null),
  });
  const event = (selectors: string[]) => ({ target: target(...selectors) }) as unknown as KeyboardEvent;
  assert.equal(workbenchShortcutTargetAllows(event([])), true);
  const input = event(['input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]']);
  assert.equal(workbenchShortcutTargetAllows(input), false);
  assert.equal(workbenchShortcutTargetAllows(input, 'open-settings'), true);
  assert.equal(
    workbenchShortcutTargetAllows(
      event(['dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-tab-rename-input]']),
    ),
    false,
  );
  assert.equal(
    workbenchShortcutTargetAllows(event(['.xterm-helper-textarea, [data-workbench-shortcut-scope="terminal"]'])),
    false,
  );
  assert.equal(workbenchShortcutTargetAllows({ target: null } as KeyboardEvent), true);
});

test('workspace shortcuts match Orca default chords without intercepting plain arrows or IME', () => {
  for (const mac of [true, false]) {
    const mod = mac ? { metaKey: true } : { ctrlKey: true };
    assert.equal(workspaceShortcut(keyboardEvent('n', mod), mac), 'create');
    assert.equal(workspaceShortcut(keyboardEvent('N', { ...mod, shiftKey: true }), mac), 'create');
    assert.equal(workspaceShortcut(keyboardEvent('ArrowUp', { ...mod, shiftKey: true }), mac), 'previous');
    assert.equal(workspaceShortcut(keyboardEvent('ArrowDown', { ...mod, shiftKey: true }), mac), 'next');
    assert.equal(workspaceShortcut(keyboardEvent('ArrowDown', mod), mac), null);
    assert.equal(workspaceShortcut(keyboardEvent('ArrowDown', { shiftKey: true }), mac), null);
    for (const excluded of [
      { isComposing: true },
      { keyCode: 229 },
      { repeat: true },
      { defaultPrevented: true },
      { altKey: true },
    ]) {
      assert.equal(workspaceShortcut(keyboardEvent('n', { ...mod, ...excluded }), mac), null);
    }
  }
});

test('shortcut mappings cover macOS and other desktop hosts independently', () => {
  assert.equal(workbenchShortcut(keyboardEvent('w', { metaKey: true }), true), 'close-tab');
  assert.equal(workbenchShortcut(keyboardEvent('w', { metaKey: true, altKey: true }), true), 'close-editors');
  assert.equal(workbenchShortcut(keyboardEvent('r', { metaKey: true }), true), 'rename-tab');
  assert.equal(workbenchShortcut(keyboardEvent('d', { metaKey: true }), true), 'split-right');
  assert.equal(workbenchShortcut(keyboardEvent('d', { metaKey: true, shiftKey: true }), true), 'split-down');
  assert.equal(workbenchShortcut(keyboardEvent('d', { metaKey: true, altKey: true }), true), null);

  assert.equal(workbenchShortcut(keyboardEvent('w', { ctrlKey: true }), false), 'close-tab');
  assert.equal(workbenchShortcut(keyboardEvent('w', { ctrlKey: true, altKey: true }), false), 'close-editors');
  assert.equal(workbenchShortcut(keyboardEvent('r', { ctrlKey: true }), false), null);
  assert.equal(workbenchShortcut(keyboardEvent('d', { ctrlKey: true, shiftKey: true }), false), 'split-right');
  assert.equal(workbenchShortcut(keyboardEvent('d', { altKey: true, shiftKey: true }), false), 'split-down');
  assert.equal(workbenchShortcut(keyboardEvent('d', { ctrlKey: true, altKey: true, shiftKey: true }), false), null);
});
