import assert from 'node:assert/strict';
import test from 'node:test';
import {
  completeSlash,
  draftSlashCommand,
  preferredIndex,
  slashItems,
  slashTrigger,
  turnSkills,
} from '../../../src/chat/features/composer/lib/slash-picker.ts';
import type { SlashCatalog } from '../../../src/mygo.ts';

test('/mcp 始终优先打开宿主面板，即使智能体也注册了同名命令和技能', () => {
  for (const agent of ['pi', 'claude', 'codex', 'antigravity'] as const) {
    const catalog: SlashCatalog = {
      agent,
      commands: ['mcp', 'MCP', 'mcp-adapter'].map((name) => ({ name, description: 'MCP Server Status' })),
      skills: [{ name: 'mcp', scope: 'repo', description: '同名技能', reported: true }],
    };
    const trigger = slashTrigger('/mcp', agent)!;
    for (const rows of [
      slashItems(agent, trigger),
      slashItems(agent, trigger, catalog),
      slashItems(agent, trigger, undefined, catalog),
    ]) {
      const selected = rows[preferredIndex(rows)];
      assert.equal(selected?.id, 'command:mcp');
      assert.ok(selected?.kind === 'command' && selected.host);
      assert.equal(selected.description, '管理 MCP 服务器');
      assert.equal(rows.filter((row) => row.kind === 'command' && row.name.toLowerCase() === 'mcp').length, 1);
    }
    const rows = slashItems(agent, trigger, catalog);
    const token = agent === 'pi' ? '/skill:mcp' : agent === 'codex' ? '$mcp' : '/mcp';
    assert.ok(rows.some((row) => row.kind === 'skill' && row.token === token));
    assert.ok(rows.some((row) => row.kind === 'command' && row.token === '/mcp-adapter' && !row.host));
  }
});

test('/mcp 判断覆盖粘贴和中断快捷键，保留后续草稿、普通文字、显式技能和其他命令语义', () => {
  const skill = { agent: 'claude', name: 'mcp', token: '/mcp', offset: 0 } as const;
  for (const interrupt of [true, false]) {
    assert.deepEqual(draftSlashCommand('  /MCP \n 保留\n草稿', 'pi', [], interrupt), { name: 'mcp', argument: '保留\n草稿' });
    assert.equal(draftSlashCommand('讨论 /mcp', 'pi', [], interrupt), undefined);
    assert.equal(draftSlashCommand('/mcp 使用技能', 'claude', [skill], interrupt), undefined);
    assert.equal(draftSlashCommand(' /mcp 使用技能', 'claude', [{ ...skill, offset: 1 }], interrupt), undefined);
    assert.equal(draftSlashCommand('/mcp', 'pi', [skill], interrupt)?.name, 'mcp');
  }
  assert.equal(draftSlashCommand('/skill:mcp', 'pi', [], false)?.name, 'skill:mcp');
  assert.equal(draftSlashCommand('/mcp-adapter', 'pi', [], false)?.name, 'mcp-adapter');
  assert.equal(draftSlashCommand('/model', 'pi', [], true), undefined);
  assert.equal(draftSlashCommand('  /clear', 'pi', [], false), undefined);
});

test('/orchestration 只显示内置中文说明，个人技能和实时命令不会混入', () => {
  for (const agent of ['pi', 'claude', 'codex', 'antigravity'] as const) {
    const description = 'Run work in separate Orca worker agents';
    const skill = { name: 'orchestration', scope: 'home', description, path: '/home/orchestration/SKILL.md' };
    const disk: SlashCatalog = { agent, commands: [], skills: [skill] };
    const live: SlashCatalog = {
      agent,
      commands: [{ name: 'orchestration', description }],
      skills: [{ ...skill, name: agent === 'pi' ? 'skill:orchestration' : skill.name, reported: true }],
    };
    for (const runtime of [undefined, live]) {
      for (const text of ['/', '/orch', '/orchestration', '/编排']) {
        const rows = slashItems(agent, slashTrigger(text, agent)!, disk, runtime).filter((row) =>
          row.name.endsWith('orchestration'),
        );
        assert.deepEqual(
          rows.map((row) => [row.kind, row.token, row.description, row.argumentHint]),
          [['command', '/orchestration', '编排多个智能体分工协作，确认计划后执行并汇总结果', '[目标]']],
        );
      }
    }
    if (agent === 'codex' || agent === 'pi') {
      const token = agent === 'pi' ? '/skill:orchestration' : '$orchestration';
      const [explicit] = slashItems(agent, slashTrigger(token, agent)!, disk, live);
      assert.equal(explicit?.kind, 'skill');
      assert.equal(explicit?.token, token);
    }
  }
});

test('实际会话的命令、空列表和同名技能优先，磁盘技能保留，不串到其他智能体', () => {
  const trigger = slashTrigger('/', 'cursor')!;
  const disk: SlashCatalog = {
    agent: 'cursor',
    commands: [{ name: 'old', description: '旧命令' }],
    skills: [
      { name: 'local', scope: 'home', description: '本地技能' },
      { name: 'audit', scope: 'home', description: '旧技能' },
    ],
  };
  const live: SlashCatalog = {
    agent: 'cursor',
    commands: [
      { name: 'demo', description: '会话命令' },
      { name: 'model', description: '不覆盖宿主' },
    ],
    skills: [{ name: 'audit', description: '运行时说明', scope: 'repo', reported: true }],
  };
  const items = slashItems('cursor', trigger, disk, live);
  assert.equal(items.filter((row) => row.name === 'audit').length, 1);
  assert.equal(items.find((row) => row.name === 'audit')?.description, '运行时说明');
  assert(items.some((row) => row.name === 'local'));
  assert(items.some((row) => row.name === 'demo'));
  assert(!items.some((row) => row.name === 'old'));
  assert(items.some((row) => row.name === 'model' && row.kind === 'command' && row.host));
  assert(!slashItems('cursor', trigger, disk, { agent: 'cursor', commands: [], skills: [] }).some((row) => row.name === 'old'));
  assert(!slashItems('opencode', trigger, disk, live).some((row) => ['audit', 'local', 'demo', 'old'].includes(row.name)));
});

test('Codex 同名技能保留精确路径，Pi 技能使用 /skill: 前缀', () => {
  const skills = ['home', 'repo'].map((scope) => ({
    name: 'check',
    scope,
    reported: true,
    path: '/' + scope + '/SKILL.md',
    description: scope,
  }));
  const trigger = slashTrigger('$ch', 'codex')!;
  const rows = slashItems('codex', trigger, { agent: 'codex', commands: [], skills });
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((item) => item.annotation),
    ['/repo/SKILL.md', '/home/SKILL.md'],
  );
  const typed = completeSlash('$ch', 3, trigger, rows[1]!);
  assert(typed);
  assert.deepEqual(turnSkills('$check 请执行', [{ agent: 'codex', token: '$check', name: 'check', path: '/home/SKILL.md' }]), [
    { name: 'check', path: '/home/SKILL.md' },
  ]);
  const pi = slashItems('pi', slashTrigger('/skill:ch', 'pi')!, { agent: 'pi', commands: [], skills: skills.slice(0, 1) });
  assert.equal(pi[0]?.token, '/skill:check');
});
