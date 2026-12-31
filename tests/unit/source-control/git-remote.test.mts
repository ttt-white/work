import test from 'node:test';
import assert from 'node:assert/strict';
import {commitActions} from '../../../src/chat/features/source-control/lib/git-remote.ts';
import type {GitRemoteStatus} from '../../../src/mygo.ts';

type Inputs = Parameters<typeof commitActions>[0];
const branch:GitRemoteStatus = {branch:'draft',head:'a',version:'v1',upstream:'origin/draft',upstreamOid:'b',ahead:0,behind:0,autoStash:false,equivalent:false,pullFirst:false};
const base = 'refs/remotes/origin/main';
const defaults:Inputs = {remote:branch,staged:false,unstaged:false,trackedChanges:false,busy:false,canCommit:false,comparison:{base,ahead:7,behind:0},rebaseBase:base};
const model = (status: Partial<GitRemoteStatus>, extra?:Partial<Inputs>)=>commitActions({...defaults,remote:{...branch,...status},...extra});
const kinds = (result: ReturnType<typeof model>) => [result.primary.kind,result.rows.map(r=>r.kind),result.trailing.map(r=>r.kind)];
const both=['force_push','fetch'];
const ready={staged:true,canCommit:true,trackedChanges:true};

test('remote reads in flight, unborn branches and detached HEAD cannot look unpublished',()=>{
  for(const remote of [undefined, {...branch,version:'',upstream:''}]){
    const actions=model({},{remote});
    assert.equal(actions.primary.disabled,true);
    assert.deepEqual(kinds(actions),['commit',[],['fetch']]);
    assert.deepEqual(kinds(model({},{remote,unstaged:true})),['stage',[],['fetch']]);
  }
  assert.deepEqual(kinds(model({upstream:''})),['publish',['push'],both]);
  assert.deepEqual(kinds(model({upstream:''},ready)),['commit',['push','publish'],both]);
});

test('staged commit wins over unstaged edits, combined actions require a message and upstream',()=>{
  assert.deepEqual(kinds(model({},{unstaged:true})),['stage',[],both]);
  const empty=model({},{staged:true,unstaged:true});
  assert.equal(empty.primary.disabled,true);
  assert.deepEqual(kinds(empty),['commit',[],both]);
  assert.deepEqual(kinds(model({},{...ready,unstaged:true})),['commit',['commit_push','commit_sync'],both]);
  const busy=model({ahead:2},{...ready,busy:true});
  assert(busy.primary.disabled && busy.trailing[0].disabled);
  assert.deepEqual(kinds(busy),['commit',[],['fetch']]);
});

test('only runnable remote rows are shown, omitting the primary and keeping force/reset paths',()=>{
  assert.deepEqual(kinds(model({})),['commit',[],both]);
  assert.deepEqual(kinds(model({ahead:4})),['push',['sync'],both]);
  const behind=model({behind:2});
  assert.deepEqual(kinds(behind),['pull',['sync','fast_forward'],both]);
  assert.deepEqual(behind.rows.map(row=>row.status),['↓2 ↑0','↓2']);
  const bothWays=model({ahead:2,behind:3});
  assert.deepEqual(kinds(bothWays),['sync',['push','pull','fast_forward'],both]);
  assert.deepEqual([...bothWays.rows,...bothWays.trailing].map(row=>row.status),['↑2','↓3','可能失败','替换 ↓3',undefined]);
  assert.deepEqual(bothWays.rows.map(row=>row.tone),['active','active','warning']);
});

test('base rebase follows the measured base and tracked edits, independent of upstream counts',()=>{
  const remote={ahead:2};
  assert.deepEqual(kinds(model(remote,{rebaseBase:'refs/heads/topic/test'})),['push',['sync'],both]);
  const changed={comparison:{base,ahead:0,behind:1},unstaged:true};
  const untracked=model(remote,changed);
  assert.deepEqual(kinds(untracked),['stage',['rebase_base','push','sync'],both]);
  assert.equal(untracked.rows[0].status,'↓1');
  assert.deepEqual(kinds(model(remote,{...changed,trackedChanges:true})),['stage',['push','sync'],both]);
  assert.deepEqual(kinds(model({...remote,autoStash:true},{...changed,trackedChanges:true})),kinds(untracked));
  const other=model(remote,{comparison:{base:'refs/remotes/origin/draft',ahead:2,behind:0}});
  assert.deepEqual(kinds(other),['push',['rebase_base','sync'],both]);
  assert.equal(other.rows[0].status,undefined);
});

test('equivalent commits, whitespace twins and completed rebases have distinct outcomes',()=>{
  const split={ahead:2,behind:1};
  const old={...split,equivalent:true};
  assert.deepEqual(kinds(model(old)),['force_push',['push'],['fetch']]);
  assert.deepEqual(kinds(model({...old,suppressPull:true})),['force_push',[],['fetch']]);
  const after=model({...old,suppressPull:true},ready);
  assert.deepEqual(kinds(after),['commit',['commit_force_push'],both]);
  assert.equal(after.trailing[0].status,'↑7');
  const twins={...split,pullFirst:true};
  assert.deepEqual(kinds(model(twins)),['pull',['push','sync','fast_forward'],both]);
  const needsPull=model(twins,{unstaged:true});
  assert.deepEqual(needsPull.rows.filter(r=>r.disabled).map(r=>r.kind),['commit_sync','sync']);
  assert(needsPull.notice.includes('origin/draft'));
  assert.deepEqual(kinds(model({...twins,suppressPull:true,rebasedTwins:true})),['force_push',['pull'],['fetch']]);
});
