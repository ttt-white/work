import assert from 'node:assert/strict';
import test from 'node:test';
import {
  replanOrchestration,
  workerElapsed,
  workerOrder,
  orchestrationMessages,
  workerSharesPath,
  workerGraphValid,
  defaultTask,
  newOrchestration,
  planTasks,
  planExecutionLabel,
  workerModelIssue,
  nextWorkerRun,
  orchestrationReport,
  safeWorkerOptions,
  updateWorkerDraft,
  withoutTask,
  workerContext,
  type WorkerSeed,
} from '../../../src/chat/features/orchestration/lib/orchestration.ts';
import type { ChatMessage } from '../../../src/chat/types.ts';
import type { Model, OrchestrationRun } from '../../../src/mygo.ts';
const seed = {
  goal: '检查分支',
  path: '/a',
  agent: 'pi',
  selection: { model: 'local', effort: 'default' },
  context: '已有上下文',
  create: true,
  sourceTab: 'one',
  originalDraft: '原草稿',
} as WorkerSeed;
const initial = () => newOrchestration(seed, '/a');

test('规划保留分工和各自的模型，模型建议不能授予权限或指定路径', () => {
  const catalog = Object.fromEntries(['claude', 'pi', 'codex', 'antigravity'].map(agent => [agent, [
    { agent, value: agent + '-default', label: agent, default: true, efforts: [] },
    { agent, value: agent + '-other', label: agent + ' 2', efforts: ['high'] },
  ]])) as Record<string, Model[]>;
  const draft = initial();
  draft.coordinator.fast = true;
  const assignments = [
    { agent: 'Claude', model: 'claude 2', effort: 'high', allowEdits: true, workspacePath: '/elsewhere' },
    { agent: 'pi' }, { agent: 'codex' }, { agent: 'antigravity', model: 'missing' },
  ];
  const plan = planTasks(draft, { mode: 'graph', prompts: ['实现', '补测试', '审查', '核对'], dependencies: [[], [0], [0,1], [2]], assignments }, catalog);
  assert.deepEqual(plan.tasks.map(t => t.model), ['claude-other', 'local', 'codex-default', 'missing']);
  assert.deepEqual(plan.tasks.map(t => t.fast), [false, true, false, false]);
  assert.ok(plan.tasks.every(t => !t.allowEdits && !t.reviewEdits && !t.workspacePath));
  assert.equal(workerModelIssue(plan.tasks[0]!,catalog), '');
  assert.match(workerModelIssue(plan.tasks[3]!,catalog), /所选模型/);
  assert.match(workerModelIssue(plan.tasks[2]!,{}), /智能体不可用/);
  assert.deepEqual(plan.tasks[2]?.dependsOn,[0,1]);
});

test('旧格式的任务也能按点名分工，API 和普通文件名不会改变执行者', () => {
  const d = { ...initial(), goal: '让 Claude 修复登录，再让 Codex 审查' };
  const plan = {mode: 'sequence', prompts: ['实现', '审查']};
  assert.deepEqual(planTasks(d, plan).tasks.map(t=>t.agent), ['claude','codex']);
  const fallback = {...initial(), coordinator:defaultTask('claude')};
  assert.deepEqual(planTasks(fallback,{mode:'parallel', prompts:['Pi 补测试','Codex审查','Antigravity 核对','API 改动','pi.ts 核对']}).tasks.map(t=>t.agent), ['pi','codex','antigravity','claude','claude']);
});

test('handoff context includes the last twelve finished text messages and no partial UTF-16 code point', () => {
  const rows = Array.from(
    { length: 14 },
    (_, index) => ({ role: index % 2 ? 'user' : 'assistant', markdown: '消息' + (index + 1) }) as ChatMessage,
  );
  const context = workerContext([
    ...rows,
    ...[{ failed: true }, { stopped: true }, { streaming: true }, { kind: 'harness-switch' }].map(
      (flags) => ({ ...flags, role: 'assistant', markdown: '不带入' }) as ChatMessage,
    ),
  ]);
  assert.ok(context.startsWith('助手：消息3'));
  assert.ok(context.endsWith('用户：消息14'));
  assert.equal(context.split('\n\n').length, 12);
  const clipped = workerContext([{ role: 'user', markdown: '📝' + '文'.repeat(27999) } as ChatMessage]);
  assert.equal(clipped, '文'.repeat(27999));
});

test('switching modes preserves worker drafts and graph edges, hides inactive work from dispatch', () => {
  const graph = updateWorkerDraft(initial(), { mode: 'graph' });
  assert.equal(graph.tasks.length, 2);
  graph.tasks[0]!.prompt = '读取文件';
  graph.tasks[1]!.prompt = '验证结果';
  graph.tasks[1]!.dependsOn = [0];
  const solo = updateWorkerDraft(graph, { mode: 'handoff' });
  const sent = safeWorkerOptions(solo);
  assert.equal(sent.tasks.length, 1);
  assert.equal(sent.summarize, false);
  assert.equal(sent.tasks[0]!.prompt, '读取文件');
  const multi = updateWorkerDraft(solo, { mode: 'sequence' });
  assert.equal(multi.tasks[1]!.prompt, '验证结果');
  assert.deepEqual(safeWorkerOptions(multi).tasks[1]!.dependsOn, []);
  const restored = updateWorkerDraft(multi, { mode: 'graph' });
  assert.deepEqual(safeWorkerOptions(restored).tasks[1]!.dependsOn, [0]);
  assert.deepEqual(graph.tasks[1]!.dependsOn, [0]);
});

test('switching workspace or sharing a directory clears edit permission and approval requests', () => {
  const granted = initial();
  granted.tasks[0]!.allowEdits = true;
  const named = updateWorkerDraft(granted, { workspacePath: '/other' });
  assert.equal(named.tasks[0]?.allowEdits, false);
  assert.equal(granted.tasks[0]?.allowEdits, true);
  const shared = updateWorkerDraft(granted, {
    mode: 'parallel',
    tasks: [...granted.tasks, { ...defaultTask('pi'), reviewEdits: true }],
  });
  assert.ok(shared.tasks.every((task) => !task.allowEdits && !task.reviewEdits));
  assert.ok(updateWorkerDraft(shared, { mode: 'worktrees' }).tasks.every((task) => !task.allowEdits && !task.reviewEdits));
});

test('deleting a worker removes its edges and remaps later dependencies without modifying the old graph', () => {
  const tasks = [[], [0], [0, 1], [0, 1, 2]].map((dependsOn) => ({ ...defaultTask('pi'), dependsOn }));
  assert.deepEqual(
    withoutTask(tasks, 1).map((t) => t.dependsOn),
    [[], [0], [0, 1]],
  );
  assert.deepEqual(tasks[3]?.dependsOn, [0, 1, 2]);
});

test('follow-up requests start with an independent id and no inherited grant, result copying prefers summary', () => {
  const config = initial();
  config.tasks[0]!.allowEdits = true;
  const run = {
    id: 'run',
    config,
    workers: [{ id: 'worker', workspacePath: '/tree', status: 'completed', branch: 'branch', output: '已完成' }],
    summary: '',
  } as OrchestrationRun;
  const next = nextWorkerRun(run, 0, true);
  assert.notEqual(next.requestId, config.requestId);
  assert.equal(next.parentRunId, 'run');
  assert.equal(next.parentWorkerId, 'worker');
  assert.equal(next.workspacePath, '/tree');
  assert.equal(next.followUp, true);
  assert.equal(next.tasks[0]?.allowEdits, false);
  assert.equal(next.tasks[0]?.model, 'local');
  assert.equal(next.context, '');
  assert.match(orchestrationReport(run), /工作者 1 · 已完成 · branch/);
  assert.equal(orchestrationReport({ ...run, summary: '最终报告' }), '## 编排结果\n\n检查分支\n\n最终报告');
});

test('transitive dependencies permit ordered edits but never overlap a writer on the same path', () => {
  const draft = {
    ...initial(),
    mode: 'graph',
    tasks: [[], [0], [1]].map((dependsOn) => ({ ...defaultTask('pi'), dependsOn, allowEdits: true })),
  };
  assert.equal(workerGraphValid(draft.tasks), true);
  assert.ok(draft.tasks.every((_, i) => !workerSharesPath(draft, i)));
  assert.equal(safeWorkerOptions(draft).tasks[2]?.allowEdits, true);
  draft.tasks[2]!.dependsOn = [];
  assert.ok(safeWorkerOptions(draft).tasks.every((t) => !t.allowEdits));
  draft.tasks[2] = { ...draft.tasks[2]!, newWorktree: true, baseBranch: 'refs/heads/main', setupHash: 'confirmed' };
  assert.ok(safeWorkerOptions(draft).tasks.every((t) => t.allowEdits));
  const group = updateWorkerDraft(draft, { mode: 'worktrees' });
  assert.ok(group.tasks.every((t) => !t.newWorktree && !t.allowEdits && !t.setupHash));
  draft.tasks[0]!.dependsOn = [1];
  assert.equal(workerGraphValid(draft.tasks), false);
});

test('只将用户指令、协调者回复和报告投递到来源聊天，保留前轮报告标识',()=>{
  const run={id:'r',config: initial(),workers:[],createdAt:10,completedAt:40,summary:'这一轮',messages:[
    {id:'a',type:'directive',from:'user',to:'run:r',body:'要求',createdAt:11},
    {id:'b',type:'coordinator_note',from:'run:r',to:'tab:one',body:'答复',createdAt:12},
    {id:'c',type:'coordinator_report',from:'run:r',to:'tab:one',body:'首份报告',createdAt:20},
    {id:'d',type:'directive',from:'dispatch:other',to:'run:r',body:'伪造的要求'},
    {id:'e',type:'coordinator_note',from:'run:r',to:'tab:two',body:'其他聊天'},
    {id:'f',type:'approval',from:'dispatch:d',to:'run:r',body:'工具请求'},
    {id:'g',type:'worker_done',from:'dispatch:d',to:'run:r',body:'内部回执'},
  ]} as OrchestrationRun;
  const messages=orchestrationMessages(run);
  assert.deepEqual(messages.map(m=>m.id),['orchestration:r:goal','orchestration:r:a','orchestration:r:b','orchestration:r:20','orchestration:r:40']);
  assert.deepEqual(messages.map(m=>m.role),['user','user','assistant','assistant','assistant']);
  assert.match(messages[3]!.markdown,/首份报告/);
  assert.match(messages[4]!.markdown,/这一轮/);
  assert.deepEqual(orchestrationMessages({...run,completedAt:0,manual:true}),[]);
});

test('重新编排保留追加的任务依赖，同时清除旧线程和编辑授权',()=>{
  const config=initial();
  config.sourceThread={threadId:'saved',filePath:'/a/codex'};
  config.coordinator.agent='codex';
  config.tasks=[{...defaultTask('codex'),nativeApproval:true},{...defaultTask('pi'),allowEdits:true,dependsOn:[0]}];
  const run={id:'r',config,workers:[{id:'w',workspacePath:'/a'}]} as OrchestrationRun;
  const fresh=replanOrchestration(run,'other');
  assert.equal(fresh.sourceTab,'other');
  assert.equal(fresh.mode,'graph');
  assert.deepEqual(safeWorkerOptions(fresh).tasks.map(t=>t.dependsOn),[[],[0]]);
  assert.ok(fresh.tasks.every(t=>!t.nativeApproval&&!t.allowEdits&&!t.reviewEdits));
  assert.ok(updateWorkerDraft(config,{workspacePath:'/b'}).tasks.every(t=>!t.nativeApproval));
  for (const draft of [fresh,nextWorkerRun(run,0,true),updateWorkerDraft(config,{autonomous:false}),updateWorkerDraft(config,{context:''}),updateWorkerDraft(config,{workspacePath:'/b'})]) assert.equal(draft.sourceThread,undefined);
  assert.equal(config.sourceThread.threadId,'saved');
  assert.ok(config.tasks[0]!.nativeApproval);
});

test('悬浮列表按依赖排序，合流和父子关系只展示一行并正确计时',()=>{
  const tasks=[[1,2],[],[1],[]].map((dependsOn,i)=>({...defaultTask('pi'),dependsOn,parentId:i===3?'t0':''}));
  const run={config:{...initial(),tasks},tasks:tasks.map((_,i)=>({id:'t'+i})),workers:tasks.map((_,i)=>({id:'w'+i}))} as OrchestrationRun;
  assert.deepEqual(workerOrder(run),[{index:1,depth:0},{index:2,depth:1},{index:0,depth:2},{index:3,depth:3}]);
  assert.equal(workerElapsed(0,1000),'');
  assert.equal(workerElapsed(100,50),'');
  assert.equal(workerElapsed(1,59999),'59秒');
  assert.equal(workerElapsed(1,60001),'01:00');
  assert.equal(workerElapsed(1,3661001),'1:01:01');
});

test('计划摘要识别汇合分支、反向编号的串行链和并发上限',()=>{
  const config={...initial(),mode:'graph', tasks:[[],[0],[0],[1,2]].map(dependsOn=>({...defaultTask('pi'),dependsOn}))};
  assert.equal(planExecutionLabel(initial()),'单项任务');
  assert.equal(planExecutionLabel(config),'可并行');
  assert.equal(planExecutionLabel({...config,concurrency:1}),'按顺序执行');
  config.tasks[1]!.dependsOn=[2];
  assert.equal(planExecutionLabel(config),'按顺序执行');
});
