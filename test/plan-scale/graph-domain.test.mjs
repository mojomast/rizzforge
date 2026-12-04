import assert from 'node:assert/strict';
import test from 'node:test';
import {buildGraphPlanProposal,graphPlanApplyReceipt} from '../../apps/api/graph-plan.mjs';
import {digest} from '../../apps/api/store.mjs';
import {studio} from '../../apps/api/studio.mjs';

const actor={workspaceId:'workspace',projectId:'garden',actorId:'owner',actorType:'human',role:'owner',deviceId:'device',
  scopes:['proposal:apply','workspace:read','spec:approve','plan:edit']};
const selection={mode:'go',configRevision:2,profileId:'garden-profile',profileRevision:3,providerId:'opencode-go',modelId:'model'};
const create=(ref,type)=>({action:'createArtifact',ref,type,title:`Garden ${ref}`,text:`Complete the garden ${ref} activity.`});
const add=(type,from,to)=>({action:'addEdge',type,from,to});

const operations=Array.from({length:7},(_,i)=>[
  create(`goal${i}`,'requirement'),create(`test${i}`,'acceptance'),add('verifies',`test${i}`,`goal${i}`),
  create(`task${i}`,'work_package'),add('implements',`task${i}`,`goal${i}`),
]).flat().concat([[2,0],[2,1],[3,1],[4,2],[5,2],[5,3],[6,4],[6,5]].map(([from,to])=>add('depends_on',`task${from}`,`task${to}`)));

test('an offline 43-operation bundle persists its staged artifact identities and applies atomically twice on clean projects', () => {
  let previous;
  for (const projectId of ['garden-a','garden-b']) {
    const state={revision:1,artifacts:{},edges:[],proposals:{},snapshots:{}};
    const baseline=structuredClone(state), currentActor={...actor,projectId};
    const row={id:'synthetic-turn',w:actor.workspaceId,p:projectId,actor:actor.actorId,role:actor.role,
      config_revision:selection.configRevision,profile:[selection.profileId,selection.profileRevision,null,selection.providerId,selection.modelId],
      plan_binding:{kind:'graph_plan',baseRevision:1,refs:[],sourceDigest:digest([])}};
    assert.equal(operations.length,43);
    const proposal=buildGraphPlanProposal(state,row,{graphPlan:{baseRevision:1,summary:'Prepare the garden',operations}});
    assert.deepEqual(state,baseline);
    const entries=Object.entries(proposal.artifactIdsByOp).map(([i,id])=>({id,type:operations[i].type}));
    assert.equal(entries.length,21);
    assert.equal(new Set(entries.map(({id})=>id)).size,21);
    assert.ok(entries.every(({id})=>/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)));
    if (previous) assert.ok(entries.every(({id})=>!previous.has(id)));
    previous=new Set(entries.map(({id})=>id));
    // Exercise the persisted JSON representation between dry run and apply.
    state.proposals[proposal.id]=JSON.parse(JSON.stringify(proposal));
    const events=[];
    const context={op:'applyProposal',actor:currentActor,state,params:{projectId,proposalId:proposal.id},
      body:{expectedRevision:1,expectedGraphRevision:1,baseRevisions:[]}, piGoSelection:selection,emit:(...e)=>events.push(e),now:0};
    const receipt=graphPlanApplyReceipt(studio(context));
    assert.deepEqual(receipt.changes,[{type:'graph_plan',appliedRevision:2,createdIds:[...previous],createdArtifacts:entries}]);
    assert.equal(state.revision,2);
    assert.equal(state.edges.length,22);
    assert.deepEqual(events.at(-1),['graph.plan.applied',proposal.id,2]);
    assert.equal(events.length,22);
    const {specification}=studio({...context,op:'studioView'});
    studio({...context,op:'approveSpecification',params:{specificationId:'brief'},body:{expectedRevision:2,snapshotDigest:specification.digest}});
    const plan=studio({...context,op:'studioPlan',body:{}});
    const packages=entries.filter(({type})=>type==='work_package').map(({id})=>id);
    assert.deepEqual(plan.waves.map(({packages})=>[...packages].sort()),[[0,1],[2,3],[4,5],[6]].map(w=>w.map(i=>packages[i]).sort()));
  }
});
