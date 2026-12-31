import assert from 'node:assert/strict';
import test from 'node:test';
import { terminalTranscript, workerTerminalReply } from '../../../src/chat/features/terminal/lib/terminal-transcript.ts';
import {
  containsCell,
  logicalLines,
  terminalLinkGesture,
  terminalReadings,
  terminalTaskLinks,
  verifiedTerminalLinks,
} from '../../../src/chat/features/terminal/lib/terminal-links/readings.ts';
import type { TerminalLinkBuffer } from '../../../src/chat/features/terminal/lib/terminal-links/terminal-link-buffer.ts';

test('Pi 分行绘制的快速回执只匹配当前派发，保留正文和终端上下文', () => {
  const dispatch = 'dispatch_example';
  const raw = [
    '提示词',
    '',
    ' {"orchestration": "worker_done", "taskId": "task_A", "dispatchId":       ',
    ' "dispatch_exa   ',
    ' mple", "outcome": "succeeded", "body": "已核对  ✅"}      ',
    '',
    '─────────────',
    '1.6%/128k (auto)',
  ].join('\n');
  const reply = workerTerminalReply(raw, dispatch, '', '提示词');
  assert.ok(reply);
  const lines = reply.split('\n');
  assert.equal(lines[0], '提示词');
  assert.equal(lines.at(-1), '1.6%/128k (auto)');
  assert.deepEqual(JSON.parse(lines[2]!), {
    orchestration: 'worker_done',
    taskId: 'task_A',
    dispatchId: dispatch,
    outcome: 'succeeded',
    body: '已核对  ✅',
  });
  assert.equal(workerTerminalReply(raw, 'dispatch_other', '', ''), undefined);
  assert.equal(workerTerminalReply(raw, dispatch, raw, ''), undefined);
  assert.equal(workerTerminalReply(raw, dispatch, '', lines[2]!), undefined);
  assert.equal(workerTerminalReply(raw.replace('已核对  ✅', '中文成果、验证证据和风险'), dispatch, '', ''), undefined);
  assert.equal(workerTerminalReply(raw.replace(' {', '示例：{'), dispatch, '', ''), undefined);
  assert.equal(workerTerminalReply(raw.replace('"}', '"'), dispatch, '', ''), undefined);
  assert.equal(workerTerminalReply(raw, 'automation_1', '', ''), undefined);
  const question = '{"orchestration":"ask","question":"依据哪个版本？"}';
  assert.equal(workerTerminalReply('● ' + question, dispatch, '', ''), question);
  assert.equal(workerTerminalReply(question, dispatch, question, ''), undefined);
});

// Width-zero cells and UTF-16 characters occupy different indexes in xterm.
function terminal(rows: string[], wraps: number[] = []): TerminalLinkBuffer {
  const lines = rows.map((row, index) => {
    const cells = Array.from(row).flatMap((c) =>
      /[\p{Script=Han}\p{Extended_Pictographic}]/u.test(c)
        ? [
            { chars: c, width: 2 },
            { chars: '', width: 0 },
          ]
        : [{ chars: c, width: 1 }],
    );
    return {
      isWrapped: wraps.includes(index + 1),
      length: cells.length,
      translateToString: () => row,
      getCell: (i: number) => {
        const cell = cells[i];
        return cell && { getChars: () => cell.chars, getWidth: () => cell.width };
      },
    };
  });
  return { getLine: (y) => lines[y] };
}
function matching(buffer: TerminalLinkBuffer, y: number, paths: string[], current = buffer) {
  const batch = terminalReadings(buffer, y, false);
  const matches = batch.candidates.flatMap(({ path }, index) =>
    paths.includes(path) ? [{ index, target: { root: '/repo', path, directory: path.endsWith('/') } }] : [],
  );
  return verifiedTerminalLinks(batch, matches, new Set(logicalLines(current, y).map((row) => row.fingerprint)));
}

test('终端路径按可见列定位，中文、表情、引号与空格不偏移', () => {
  const b = terminal(['🙂 "src/中文 demo.ts:4"']);
  const [file, ...rest] = matching(b, 1, ['src/中文', 'demo.ts', 'src/中文 demo.ts']);
  assert.deepEqual(rest, []);
  assert.equal(file?.target.path, 'src/中文 demo.ts');
  assert.deepEqual(file?.location, { line: 4, column: 1 });
  assert.deepEqual(file?.range, { start: { x: 5, y: 1 }, end: { x: 22, y: 1 } });
  assert.equal(matching(b, 1, ['demo.ts'])[0]?.target.path, 'demo.ts');
  assert.equal(terminalReadings(b, 1, false, { x: 3, y: 1 }).candidates.length, 0);
  assert.deepEqual(
    terminalReadings(b, 1, false, { x: 11, y: 1 }).candidates.map((c) => c.path),
    ['src/中文', 'src/中文 demo.ts'],
  );
});

test('文件 URI、Markdown 行列、目录、Win32 与远程目标', () => {
  const url = 'file:///tmp/%E4%B8%AD%20file.ts#L7C4';
  const uri = matching(terminal([url]), 1, ['/tmp/中 file.ts'])[0];
  assert.deepEqual(uri?.location, { line: 7, column: 4 });
  assert.equal(uri?.text, url);
  const file = matching(terminal(['[报告](./src/report.ts#L4C3)']), 1, ['./src/report.ts'])[0];
  assert.deepEqual(file?.location, { line: 4, column: 3 });
  assert.equal(matching(terminal(['目录 ./nested/']), 1, ['./nested/'])[0]?.target.directory, true);
  const windows = terminalReadings(terminal(['C:\\src\\demo.ts:2:3']), 1, true);
  assert.equal(windows.candidates[0]?.path, 'C:\\src\\demo.ts');
  assert.deepEqual(windows.readings[0]?.location, { line: 2, column: 3 });
  for (const remote of [
    'file://remote/x.txt',
    'https://host.invalid/new.ts',
    'git@example.com:src/a.ts',
    'ssh://host/path/log.txt',
  ])
    assert.deepEqual(terminalReadings(terminal([remote]), 1, false).candidates, [], remote);
});

test('软换行、TUI 硬换行、行号及过期的终端输出', () => {
  const rows = ['src/components/', 'picker.ts:31:2'];
  for (const b of [terminal(rows, [2]), terminal(rows)]) {
    for (const y of [1, 2]) {
      const [found] = matching(b, y, ['src/components/picker.ts']);
      assert.ok(found);
      assert.deepEqual(found.location, { line: 31, column: 2 });
      assert.deepEqual(found.range, { start: { x: 1, y: 1 }, end: { x: 14, y: 2 } });
      assert(containsCell(found.range, { x: 14, y: 2 }));
      assert(!containsCell(found.range, { x: 15, y: 2 }));
      assert.deepEqual(matching(b, y, ['src/components/picker.ts'], terminal([rows[0]!, 'next.ts:14:2'])), []);
    }
  }
});

test('Git 差异和改名保留仓库根目录候选，重复路径只解析一次', () => {
  const diff = terminalReadings(terminal(['diff --git a/src/x.ts b/src/x.ts']), 1, false);
  assert.deepEqual(
    diff.candidates.filter((x) => x.repoRoot),
    [{ path: 'src/x.ts', repoRoot: true }],
  );
  assert.equal(diff.readings.filter((r) => diff.candidates[r.index]!.repoRoot).length, 2);
  const rename = terminalReadings(terminal(['rename to src/dest.ts']), 1, false);
  assert(rename.candidates.some((c) => c.repoRoot && c.path === 'src/dest.ts'));
  assert.equal(terminalReadings(terminal(['src/main.ts -> src/main.ts']), 1, false).candidates.length, 1);
});

test('超长行、密集候选和极多换行受限，鼠标命中仍能独立查找', () => {
  const paths = Array.from({ length: 200 }, (_, i) => 'a' + i + '.ts').join(' ');
  assert.equal(terminalReadings(terminal([paths]), 1, false).candidates.length, 128);
  assert.deepEqual(terminalReadings(terminal([paths]), 1, false, { x: paths.length, y: 1 }).candidates, [
    { path: 'a199.ts', repoRoot: false },
  ]);
  assert.deepEqual(logicalLines(terminal(['src/' + 'a'.repeat(20_000)]), 1), []);
  assert.deepEqual(
    logicalLines(
      terminal(
        Array(201).fill('a.ts'),
        Array.from({ length: 200 }, (_, i) => i + 2),
      ),
      145,
    ),
    [],
  );
});

test('操作菜单、直接打开、忽略单击和系统打开尊重平台与修饰键', () => {
  const mouse = { button: 0, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
  for (const pref of ['open', 'actions', 'none'] as const) {
    assert.equal(terminalLinkGesture(mouse, true, pref), pref);
    assert.equal(terminalLinkGesture({ ...mouse, metaKey: true }, true, pref), 'open');
    assert.equal(terminalLinkGesture({ ...mouse, ctrlKey: true }, false, pref), 'open');
    assert.equal(terminalLinkGesture({ ...mouse, ctrlKey: true, shiftKey: true }, false, pref), 'system');
    assert.equal(terminalLinkGesture({ ...mouse, metaKey: true, shiftKey: true }, true, pref), 'system');
    assert.equal(terminalLinkGesture({ ...mouse, ctrlKey: true }, true, pref), 'none');
    assert.equal(terminalLinkGesture({ ...mouse, button: 2 }, false, pref), 'none');
    assert.equal(terminalLinkGesture({ ...mouse, button: 1 }, true, pref), 'open');
    assert.equal(terminalLinkGesture({ ...mouse, altKey: true }, true, pref), 'none');
  }
});

test('orchestration links track wrapped handles and ignore paths and large tokens', () => {
  const buf = terminal(['中文 task_ABC', '123, task_X-2 _task_wrong src/task_file.ts task_' + 'X'.repeat(124)], [2]);
  const links = terminalTaskLinks(buf, 2);
  assert.deepEqual(
    links.map((l) => l.text),
    ['task_ABC123', 'task_X-2'],
  );
  assert.deepEqual(links[0]?.range, { start: { x: 6, y: 1 }, end: { x: 3, y: 2 } });
  assert.deepEqual(terminalTaskLinks(buf, 1), links.slice(0, 1));
});

test('worker response JSON can wrap across physical rows without merging earlier prompts', () => {
  const buffer = { ...terminal(['previous prompt', '● {"body":"one ', 'two","outcome":"succeeded"}', 'Ready>'], [3]), length: 4 };
  assert.equal(terminalTranscript(buffer), 'previous prompt\n● {"body":"one two","outcome":"succeeded"}\nReady>');
  assert.equal(terminalTranscript({ ...terminal(['📝abc']), length: 1 }, 4), 'abc');
});
