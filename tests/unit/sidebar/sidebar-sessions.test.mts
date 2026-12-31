import assert from 'node:assert/strict';
import test from 'node:test';
import { archiveEntries, archivedIds, archiveKey, changeArchive, resolveArchive } from '../../../src/chat/features/chat/lib/session-archive.ts';
import { sessionKey, sidebarSessions, visibleSessions } from '../../../src/chat/features/sidebar/lib/sidebar-sessions.ts';
import { jumpResults } from '../../../src/chat/features/workspace/lib/workspace-jump.ts';
import type { WorkspaceActivity } from '../../../src/chat/store.tsx';
import type { SessionRecord } from '../../../src/mygo.ts';

function record(id: string, updatedAt: number, projectPath = '/alpha'): SessionRecord {
  return {
    id,
    projectPath,
    agent: 'codex',
    model: 'test',
    title: '**会话** ' + id,
    preview: '最近回复 ' + id,
    previewRole: 'assistant',
    firstPrompt: '首条提问 ' + id,
    messages: [],
    messageCount: 1,
    projectName: 'alpha',
    filePath: '',
    createdAt: 1,
    updatedAt,
  };
}

function activity(): Map<string, WorkspaceActivity> {
  const agents: WorkspaceActivity['agents'] = [
    { tabId: 'open', groupId: 'a', sourceId: 'codex:a', agent: 'codex', title: '已打开', latest: 6, working: true },
    { tabId: 'draft', groupId: 'b', agent: 'codex', title: '草稿', working: false },
    { tabId: 'starter', groupId: 'c', agent: 'codex', title: '占位', working: false, untouchedStarter: true },
  ];
  return new Map([
    [
      '/alpha',
      {
        agents,
        terminalCount: 0,
        ptyIds: [],
        visited: 0,
        sleeping: false,
        tabs: agents.map(({ tabId, groupId, title }) => ({
          kind: 'chat',
          tabId,
          groupId,
          title,
          recency: 0,
          current: tabId === 'draft',
        })),
      },
    ],
  ]);
}

test('workspace previews merge an indexed source with its live tab, retain drafts, and skip automatic placeholders', () => {
  const history = [record('codex:a', 3), record('live:open', 6), record('codex:b', 4), record('codex:c', 1, '/beta')];
  const folders = sidebarSessions(history, activity(), new Set());
  const rows = folders.get('/alpha')!;
  assert.deepEqual(
    rows.map((item) => item.id),
    ['codex:a', 'codex:b', 'live:draft'],
  );
  assert.equal(rows[0]?.record, history[0]);
  assert.equal(rows[0]?.time, 6);
  assert.equal(rows[0]?.agent?.working, true);
  assert.equal(rows[1]?.title, '会话 codex:b');
  assert.equal(rows[2]?.current, true);
  assert.deepEqual(
    folders.get('/beta')?.map((item) => item.id),
    ['codex:c'],
  );
  assert.notEqual(sessionKey(rows[0]!), sessionKey({ ...rows[0]!, path: '/beta' }));
});

test('the five-row preview keeps an older current chat reachable without changing the full list', () => {
  const history = Array.from({ length: 10 }, (_, i) => record('codex:' + i, i + 10));
  const rows = sidebarSessions(history, activity(), new Set()).get('/alpha')!;
  const first = visibleSessions(rows, 5);
  assert.deepEqual(
    first.map((row) => row.id),
    ['codex:9', 'codex:8', 'codex:7', 'codex:6', 'live:draft'],
  );
  assert.equal(rows[4]?.id, 'codex:5');
  assert.deepEqual(visibleSessions(rows, 25), rows);
});

test('an archive follows the provider ID, including sibling panes, but never follows a reused tab', () => {
  const live = 'live:open';
  const local = JSON.stringify(['open', 'first']);
  const source = 'codex:a';
  const initial = new Map([[live, { local, source: null }]]);
  const original = archiveKey(live, initial);
  const saved = changeArchive({}, original, true);
  assert.ok(archivedIds(saved, initial).has(live));
  const ready = new Map([
    [live, { local, source }],
    ['live:other', { local: 'other', source }],
  ]);
  const linked = resolveArchive(saved, ready);
  assert.equal(resolveArchive(linked, ready), linked);
  assert.equal(archiveKey(live, ready), source);
  const hidden = archivedIds(linked, ready);
  for (const id of [live, 'live:other', source]) assert.ok(hidden.has(id));
  const rows = sidebarSessions([record(source, 4), record(live, 5)], activity(), hidden).get('/alpha')!;
  assert.deepEqual(
    rows.map((item) => item.id),
    ['live:draft'],
  );
  const reloaded = archiveEntries(JSON.parse(JSON.stringify(linked)));
  assert.ok(archivedIds(reloaded, new Map()).has(source));
  const nextTurn = new Map([[live, { local: 'new-message', source: null }]]);
  assert.equal(archivedIds(reloaded, nextTurn).has(live), false);
  assert.deepEqual(changeArchive(reloaded, original, false), {}, 'undo the original archive after a thread ID arrives');
  assert.deepEqual(changeArchive(reloaded, source, false), {}, 'restore using the permanent history ID');
});

test('malformed archive preferences do not hide unrelated conversations', () => {
  assert.deepEqual(archiveEntries(null), {});
  assert.deepEqual(archiveEntries([null]), {});
  assert.deepEqual(archiveEntries({ a: false, b: '', c: 42, '': 'bad', real: 'codex:a' }), { real: 'codex:a' });
});

test('jump search matches the prompt of an open tab once, and excludes archives from both search sections', () => {
  const state = activity();
  const project = { path: '/alpha', branch: 'main', name: 'alpha' };
  const search = (archived: Set<string>) =>
    jumpResults({
      activity: state,
      archived,
      current: '/alpha',
      filter: [],
      commands: [],
      query: '首条提问',
      sessions: sidebarSessions([record('codex:a', 1), record('codex:b', 2)], state, archived),
      visible: new Set(['a']),
      meta: {},
      notes: {},
      ports: new Map(),
      expanded: {},
      entries: [
        {
          row: { ...project, id: 'a', project },
          label: 'main',
          activity: 6,
          working: true,
          sleeping: false,
          unread: false,
          pinned: false,
        },
      ],
    }).flatMap((section) => section.rows.map((row) => row.id));
  assert.deepEqual(search(new Set()), ['tab:open', 'session:codex:b']);
  assert.deepEqual(search(new Set(['live:open', 'codex:a', 'codex:b'])), []);
});
