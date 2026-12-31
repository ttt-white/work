import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bindingError, buildBindings, defaultChords, expandedChords, formatShortcut, matchesShortcut,
  parsePreferences, shortcutAction, shortcutIds, shortcutKey, shortcutScope, type ShortcutId,
} from '../../../src/chat/shared/lib/keyboard-bindings.ts';

const event = (key: string, props: Partial<KeyboardEvent> = {}) => ({key, ...props}) as KeyboardEvent;
function fromChord(chord: string) {
  const tokens = chord.split('+');
  const key = tokens.pop()!;
  return event(key.length === 1 ? key.toLowerCase() : key, {
    metaKey: tokens.includes('Meta'), ctrlKey: tokens.includes('Control'),
    altKey: tokens.includes('Alt'), shiftKey: tokens.includes('Shift'),
  });
}
for (const mac of [true, false]) {
  const mod = mac ? 'Meta' : 'Control';
  test(mod + ' defaults are valid, unambiguous, and dispatch the keys advertised to assistive technology', () => {
    const bindings = buildBindings(parsePreferences(null, mac), mac);
    assert.deepEqual([...bindings.conflicts], []);
    for (const id of shortcutIds) {
      const keys = defaultChords(id, mac);
      for (const key of keys) assert.equal(bindingError(id, key, mac), null, id + ' ' + key);
      const expanded = expandedChords(id, keys);
      assert.equal(bindings.aria[id], expanded.join(' ') || undefined, id);
      for (const chord of expanded) {
        assert.equal(shortcutAction(fromChord(chord), mac, false, shortcutScope(id)), id, chord);
        assert.ok(matchesShortcut(id, formatShortcut(chord, mac), bindings), id + ' ' + chord);
      }
    }
    assert.equal(bindings.owners.get(mod + '+L'), 'toggle-right');
    assert.equal(bindings.owners.get(mod + '+Shift+E'), 'show-files');
    assert.equal(bindings.owners.get(mod + '+Shift+F'), 'show-search');
    assert.equal(bindings.owners.get(mod + '+Shift+H'), mac ? 'show-history' : 'fold-projects');
    assert.equal(bindings.aria['show-search-panel'], undefined);
    assert.equal(bindings.owners.get(mod + '+9'), 'workspace-index');
    assert.equal(bindings.owners.get(mod + '+0'), 'zoom-reset');
    assert.equal(bindings.owners.get(mac ? 'Control+7' : 'Alt+7'), 'tab-index');
  });
}
test('recorded keys round trip with non-Latin layouts, shifted keycaps, accents and Option symbols', () => {
  for (const [key, code, expected] of [
    ['д','KeyL','L'], ['Y','KeyZ','Y'], ['ü','KeyU','Ü'], ['!','Digit1','1'],
    ['{','BracketLeft','['], ['}','BracketRight',']'], ['|','Backslash','\\'], ['"','Quote',"'"], ['>','Period','.'],
    ['+','Equal','='], [' ','Space','Space'], ['?','Slash','/'], ['~','Backquote','\x60'],
  ]) {
    const chord = shortcutKey(event(key, { code, ctrlKey:true, shiftKey:true }));
    assert.equal(chord, 'Control+Shift+' + expected);
    assert.equal(bindingError('toggle-left', chord!, false), null);
  }
  assert.equal(shortcutKey(event('≈', { code:'KeyX',metaKey:true,altKey:true })), 'Meta+Alt+X');
  assert.equal(shortcutKey(event('“', { code:'BracketLeft',metaKey:true,altKey:true })), 'Meta+Alt+[');
  assert.equal(shortcutKey(event('Ω', { code:'KeyZ',altKey:true })), 'Alt+Z');
  assert.equal(shortcutKey(event('ß', { code:'KeyS',ctrlKey:true })), null);
  assert.equal(shortcutKey(event('🙂', {code:'KeyU',ctrlKey:true})), null);
});
test('IME, AltGraph, already consumed and repeated events never trigger an unrelated action', () => {
  const key = event('l', {code: 'KeyL', ctrlKey:true});
  for (const flags of [{isComposing:true}, {keyCode:229}, {defaultPrevented:true}, {getModifierState:(key:string)=>key==='AltGraph'}]) {
    assert.equal(shortcutKey({...key,...flags}),null);
    assert.equal(shortcutAction({...key,...flags},false),undefined);
  }
  for (const value of ['Process','Dead','Unidentified','Escape','Shift','Alt','ContextMenu']) {
    assert.equal(shortcutKey({...key,key:value}),null);
  }
  assert.equal(shortcutAction({...key,repeat:true},false),undefined);
  assert.equal(shortcutAction({...key,repeat:true},false,true),'toggle-right');
});
test('storage rejects malformed, excessive, unsafe and fixed overrides but retains disabled actions', () => {
  const preferences = parsePreferences({ terminalFirst:'false', overrides:{
    save: ['Control+I'], 'recent-tab':[], 'tab-index':['Alt+5'], 'toggle-right':[],
    'toggle-left':['Control+Shift+U','Control+Shift+U'], find:['Control+H'], 'new-tab':[null],
    create: Array(9).fill('Control+N'), previous: ['Control+X'], 'not-an-action':['Control+U'],
  }},false);
  assert.deepEqual(preferences,{terminalFirst:false,overrides:{'toggle-right':[],'toggle-left':['Control+Shift+U']}});
  const bindings=buildBindings(preferences,false);
  assert.equal(bindings.aria['toggle-right'],undefined);
  assert.equal(bindings.hints['toggle-right'],'');
  assert.equal(bindings.owners.has('Control+L'),false);
  assert.equal(bindings.owners.get('Control+Shift+U'),'toggle-left');
  assert.equal(bindings.owners.get('Control+S'),'save');
  assert.deepEqual(parsePreferences(null),{overrides:{},terminalFirst:false});
  for (const chord of ['F0','F25','Control+Ctrl+Q','Control+Control+A','Shift+Control+V','A','Shift+A','+A','Control+','Control+abc','Alt+F4','Alt+Tab','Control+C','Control+Z']) {
    assert.ok(bindingError('toggle-left',chord,false),chord);
  }
  assert.ok(bindingError('toggle-left','Alt+T',true));
  assert.equal(bindingError('toggle-left','F12',true),null);
  assert.equal(bindingError('tab-index','Control+Shift+1',true),null);
  assert.ok(bindingError('tab-index','Control+Shift+3',true));
});
test('conflict detection expands digits, respects fixed commands and advertises only working alternatives',()=>{
  const settings = parsePreferences({overrides:{'toggle-right':['Control+5','Control+S','Control+Shift+U']}},false);
  const bindings = buildBindings(settings,false);
  assert.deepEqual(bindings.conflicts, new Set(['toggle-right','workspace-index','save']));
  assert.equal(bindings.owners.get('Control+5'),'toggle-right');
  assert.equal(bindings.owners.get('Control+6'),'workspace-index');
  assert.equal(bindings.aria['workspace-index'], 'Control+1 Control+2 Control+3 Control+4 Control+6 Control+7 Control+8 Control+9');
  assert.equal(bindings.owners.get('Control+S'),'save');
  assert.equal(bindings.aria['toggle-right'],'Control+5 Control+Shift+U');
  assert.equal(bindings.hints['toggle-right'],'Ctrl+5 / Ctrl+Shift+U');
  assert.equal(bindings.labels['toggle-right'],'Ctrl+5');
});
test('settings distinguish exact chords from action names and modifier-only queries',()=>{
  const bindings = buildBindings({overrides:{'toggle-left':['Meta+Shift+L']},terminalFirst:false},true);
  const matches = (query:string) => shortcutIds.filter((id:ShortcutId) => matchesShortcut(id,query,bindings));
  for (const query of ['Cmd+L','⌘L','command l','META + L','切换右侧','toggle-right']) assert.deepEqual(matches(query),['toggle-right']);
  assert.deepEqual(matches('⇧⌘L'),['toggle-left']);
  assert.deepEqual(matches('⌘⇧↑'),['previous']);
  assert.deepEqual(matches('Ctrl + Tab'),['recent-tab']);
  assert.deepEqual(matches('⌘+7'),['workspace-index']);
  assert.ok(matches('L').includes('toggle-left'));
  assert.ok(!matches('L').includes('palette'));
  assert.ok(matches('⌘').includes('quick-open'));
  assert.deepEqual(matches('+++'),[]);
});

test('local shortcuts share keys only in disjoint scopes and cannot shadow the workbench', () => {
  const key = fromChord('Control+Shift+A');
  assert.equal(shortcutAction(key, false), undefined);
  assert.equal(shortcutAction(key, false, false, 'terminal'), 'terminal-select-all');
  assert.equal(shortcutAction(key, false, false, 'editor'), 'review-note');
  assert.equal(shortcutAction(fromChord('Delete'), false, false, 'explorer'), 'delete-file');
  assert.equal(shortcutAction(fromChord('Delete'), false), undefined);
  assert.equal(shortcutAction(fromChord('Control+C'), false, false, 'editor'), undefined);
  const bindings = buildBindings({terminalFirst: false, overrides:{
    'next-change':['F7','Control+L'], 'terminal-clear':['F7'], 'undo-file':['F7'], 'terminal-session':['Control+L'],
  }},false);
  assert.deepEqual(bindings.conflicts,new Set(['toggle-right','next-change','terminal-session']));
  assert.equal(bindings.aria['next-change'],'F7');
  assert.equal(bindings.aria['terminal-session'],undefined);
  assert.equal(bindings.aria['terminal-clear'],'F7');
  assert.equal(bindings.aria['undo-file'],'F7');
  assert.equal(bindings.aria['toggle-right'],'Control+L');
  assert.ok(bindingError('terminal-clear','Control+C',false));
  assert.ok(bindingError('toggle-right','Shift+Insert',false));
  assert.ok(bindingError('undo-file','Delete',false));
});
