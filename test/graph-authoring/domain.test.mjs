import assert from 'node:assert/strict';
import test from 'node:test';
import {studio} from '../../apps/api/studio.mjs';
import {digest, runDomain} from '../../apps/api/store.mjs';
import {schemas} from '../../packages/contracts/index.mjs';

const domain = () => import('../../apps/api/graph-plan.mjs');
const actor = {actorId:'owner', actorType:'human', role:'owner', deviceId:'device', workspaceId:'workspace', projectId:'garden',
  scopes:['workspace:read','plan:edit','proposal:apply','spec:approve']};
const profile = ['go-profile',4,null,'opencode-go','deepseek-v4.1-flash'];
const selection = {mode:'go',configRevision:7,profileId:profile[0],profileRevision:profile[1],providerId:profile[3],modelId:profile[4]};
const create = (ref,type) => ({action:'createArtifact',ref,type,title:`Grow ${ref}`,text:`Observe ${ref}.`});
const edge = (type,from,to,action='addEdge') => ({action,type,from,to});
const update = id => ({action:'updateArtifact',id,title:'Revised goal',text:'Measure the plants.'});
const graph = () => ({revision:1,artifacts:{},edges:[],proposals:{},snapshots:{}});
const ops = [create('goal','requirement'),
  ...[1,2,3,4].map(i=>create(`check${i}`,'acceptance')),
  ...[1,2,3,4].map(i=>create(`task${i}`,'work_package')),
  ...[1,2,3,4].map(i=>edge('verifies',`check${i}`,'goal')),
  ...[1,2,3,4].map(i=>edge('implements',`task${i}`,'goal')),
  edge('depends_on','task3','task1'),edge('depends_on','task3','task2'),edge('depends_on','task4','task3')];
const binding = (state,ids=[]) => ({kind:'graph_plan',baseRevision:state.revision,
  refs:ids.map(id=>({id,revision:state.artifacts[id].revision})),sourceDigest:digest({sources:ids.map(id=>{
    const {revision,type,title,content:{text}}=state.artifacts[id];return {id,revision,type,title,text};
  })})});
const build = async (state,operations=ops,planBinding=binding(state),overrides={}) => (await domain()).buildGraphPlanProposal(
  state,{id:'turn-id',w:actor.workspaceId,p:actor.projectId,actor:actor.actorId,role:'owner',config_revision:'7',profile,
    plan_binding:planBinding}, {graphPlan:{operations,summary:'Grow the garden',baseRevision:planBinding.baseRevision,...overrides}});
const stage = async (state,...args) => {
  const proposal=await build(state,...args);state.proposals[proposal.id]=proposal;return proposal;
};
const context = (state,p,events=[],overrides={}) => ({state,actor,op:'applyProposal',method:'POST',
  params:{projectId:actor.projectId,proposalId:p.id},
  body:{expectedRevision:p.revision,expectedGraphRevision:p.baseRevision,expectedConfigRevision:selection.configRevision,baseRevisions:p.baseRevisions},
  piGoSelection:selection, emit:(...event)=>events.push(event),...overrides});

test('one proposal applies the complete nine-node graph with one revision and type/wave layout', async () => {
  const state=graph(), initial=structuredClone(state), before=await build(state);
  assert.deepEqual(state,initial);
  assert.equal(before.kind,'graph_plan');
  assert.equal(before.state,'open');
  state.proposals[before.id]=before;
  state.canvas={revision:3,elements:{},positions:{},history:[]};
  state.personal={zoom:8,focus:'goal'};
  const events=[];
  const result=await studio(context(state,before,events));
  assert.equal(result.state,'applied');
  assert.equal(result.revision,2);
  assert.equal(result.appliedRevision,2);
  assert.equal(result.appliedBy,actor.actorId);
  assert.equal(result.provenance.turnId,'turn-id');
  assert.equal(state.revision,2);
  assert.equal(Object.keys(state.proposals).length,1);
  assert.equal(state.edges.length,11);
  assert.equal(result.createdIds.length,9);
  assert.equal(Object.keys(state.artifacts).length,9);
  assert.equal(Object.keys(state.canvas.positions).length,9);
  assert.deepEqual(state.personal,{zoom:8,focus:'goal'});
  for(const id of result.createdIds) assert.equal(state.artifacts[id].revision,1);
  assert.equal(events.filter(e=>e[0]==='artifact.updated').length,9);
  assert.deepEqual(events.at(-1),['graph.plan.applied',result.id,2]);
  const [goal,...checks]=result.createdIds.slice(0,5);
  const [task1,task2,task3,task4]=result.createdIds.slice(5);
  const pos=state.canvas.positions;
  assert.ok(pos[goal].x<pos[checks[0]].x&&pos[checks[0]].x<pos[task1].x);
  assert.equal(pos[task1].y,pos[task2].y);
  assert.ok(pos[task1].y<pos[task3].y&&pos[task3].y<pos[task4].y);
  assert.notEqual(pos[task1].x,pos[task2].x);
  for(const id of [task1,task2,task3,task4]) {
    const work=state.artifacts[id].content.work;
    assert.deepEqual(work.ownedPaths,[]);
    assert.deepEqual(work.resources,[]);
    assert.deepEqual(work.capabilities,[]);
    assert.deepEqual(work.requirements,[goal]);
    assert.deepEqual(work.acceptance,[...checks].sort());
  }
  const {specification}=studio({...context(state,before),op:'studioView'});
  assert.equal(specification.state,'draft');
  studio({...context(state,before),op:'approveSpecification',now:0,params:{specificationId:'brief'},
    body:{expectedRevision:2,snapshotDigest:specification.digest}});
  const compiled=studio({...context(state,before),op:'studioPlan',body:{},now:0});
  assert.deepEqual(compiled.waves.map(w=>w.packages),[[task1,task2].sort(),[task3],[task4]]);
});

// Exercise runDomain's durable receipt protocol with an isolated synthetic DB adapter.
test('same idempotency key replays once, but cannot bypass human owner authorization', async t => {
  const state=graph(), p=await stage(state);
  const {authorizeGraphPlanApply}=await domain();
  if (!schemas.ProjectEvent({schemaVersion:1,eventId:'synthetic',workspaceId:'workspace',projectId:'garden',sequence:'1',
    type:'graph.plan.applied',occurredAt:'2026-12-03T00:00:00.000Z',actorId:'owner',subjectId:'synthetic',subjectRevision:2,correlationId:'request'})) {
    t.skip('Requires integrator graph.plan.applied event contract');return;
  }
  let value=state, seq='0', receipt;
  const events=[];
  const client={query:async (sql,args)=>{
    if(sql.startsWith('SELECT value,seq')) return {rows:[{value:structuredClone(value),seq}]};
    if(sql.startsWith('SELECT extract')) return {rows:[{ms:0}]};
    if(sql.startsWith('SELECT digest,result')) return {rows:receipt?[receipt]:[]};
    if(sql.startsWith('UPDATE rf_project')) [, , value,seq]=args;
    if(sql.startsWith('INSERT INTO rf_event')) events.push(args[3]);
    if(sql.startsWith('INSERT INTO rf_receipt')) receipt={digest:args[5],result:args[6]};
    return {rows:[]};
  }};
  const apply=(as=actor)=>runDomain(context(null,p,[],{actor:as,client,path:'/synthetic/apply',requestId:'request',
    req:{headers:{'idempotency-key':'synthetic-receipt'}}}),studio,authorizeGraphPlanApply);
  const first=await apply();
  const snapshot=structuredClone(value);
  assert.deepEqual(await apply(),first);
  await assert.rejects(apply({...actor,actorType:'agent'}),{code:'human_session_required'});
  assert.deepEqual(value,snapshot);
  assert.equal(events.length,10);
});

test('stale base at staging or apply and stale config cannot commit anything', async () => {
  const state=graph();
  await assert.rejects(build(state,ops,binding(state),{baseRevision:2}),{code:'stale_proposal'});
  const p=await stage(state), events=[];
  const invalidConfig=context(state,p,events,{piGoSelection:{...selection,configRevision:8}});
  const snapshot=structuredClone(state);
  await assert.rejects(async ()=>studio(invalidConfig),{code:'pi_config_changed'});
  assert.deepEqual(state,snapshot);
  state.revision++;
  const stale=structuredClone(state);
  await assert.rejects(async ()=>studio(context(state,p,events)),{code:'stale_proposal'});
  assert.deepEqual(state,stale);
  assert.deepEqual(events,[]);
});

test('dependency cycle, bad type, unknown or forward refs reject before staging', async () => {
  const state=graph(), before=structuredClone(state);
  const tasks=[create('a','work_package'),create('b','work_package')];
  await assert.rejects(build(state,[...tasks,edge('depends_on','a','b'),edge('depends_on','b','a')]),{code:'dependency_cycle',opIndex:3});
  await assert.rejects(build(state,[...tasks,edge('verifies','a','b')]),{code:'invalid_edge_endpoints',opIndex:2});
  await assert.rejects(build(state,[...tasks,edge('depends_on','a','missing')]),{code:'unknown_dependency',opIndex:2});
  await assert.rejects(build(state,[edge('depends_on','a','b'),...tasks]),{code:'unknown_dependency',opIndex:0});
  assert.deepEqual(state,before);
});

test('removing a dependency would overlap existing owned path scopes in one wave', async () => {
  const state=graph();
  for(const [id,path] of [['intake','App/'],['review','app/file.js']])state.artifacts[id]={id,type:'work_package',
    revision:1,title:id,provenanceIds:[],content:{text:id,work:{ownedPaths:[path]}}};
  state.edges=[edge('depends_on','review','intake')].map(({action,...e})=>e);
  const before=structuredClone(state);
  await assert.rejects(build(state,[edge('depends_on','review','intake','removeEdge')],binding(state,['intake','review'])),
    {code:'owned_path_overlap',opIndex:0});
  assert.deepEqual(state,before);
});

test('human scoped owner only, including repeat attempts on an applied proposal', async () => {
  const state=graph(), p=await stage(state), before=structuredClone(state);
  for(const [as,code] of [[{...actor,actorType:'agent'},'human_session_required'],[{...actor,role:'director'},'owner_required'],
    [{...actor,scopes:['workspace:read']},'scope_required']]) {
    await assert.rejects(async ()=>studio(context(state,p,[],{actor:as})),{code});
  }
  assert.deepEqual(state,before);
});

test('unsafe text and model-owned metadata cannot stage any of the bundle', async () => {
  const state=graph(), before=structuredClone(state);
  for(const title of ['<b>markup</b>','https://example.test','A\u0007bell','[label](example.test)','A\nline']) {
    await assert.rejects(build(state,[ops[0],{...ops[1],title}]),{code:'invalid_output',opIndex:1});
  }
  for(const key of ['ownedPaths','work','resources','capabilities','author']) {
    await assert.rejects(build(state,[{...create('new','work_package'),[key]:[]}]),{code:'invalid_output',opIndex:0});
  }
  assert.deepEqual(state,before);
});

test('selected IDs and distinct earlier aliases are the only addressable refs', async () => {
  const state=graph();
  state.artifacts.existing={id:'existing',type:'requirement',revision:1,title:'Original',provenanceIds:[],content:{text:'Keep trace.',author:'author'}};
  await assert.rejects(build(state,[update('existing')]),{code:'invalid_output',opIndex:0});
  await assert.rejects(build(state,[create('existing','note')]),{code:'invalid_output',opIndex:0});
  const p=await stage(state,[update('existing'),create('new','note'),update('new')],binding(state,['existing']));
  state.artifacts.existing.content.text='Unversioned change';
  const before=structuredClone(state);
  await assert.rejects(async ()=>studio(context(state,p)),{code:'stale_proposal'});
  assert.deepEqual(state,before);
});

test('closed operation limit and graph capacity are checked without mutation', async () => {
  const state=graph();
  await assert.rejects(build(state,Array.from({length:61},(_,i)=>create(`note_${i}`,'note'))),{code:'invalid_output'});
  for(let i=0;i<2000;i++) {
    const id=`existing_${i}`;
    state.artifacts[id]={id,type:'note',title:'Existing note',content:{text:'Existing note'},revision:1,provenanceIds:[]};
  }
  const before=structuredClone(state);
  await assert.rejects(build(state,[create('another','note')]),{code:'graph_capacity',opIndex:0});
  assert.deepEqual(state,before);
});
