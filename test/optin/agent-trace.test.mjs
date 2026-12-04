import assert from 'node:assert/strict';
import test from 'node:test';
import {buildGraphPlanProposal} from '../../apps/api/graph-plan.mjs';
import {digest} from '../../apps/api/store.mjs';

test('a new planned package must have a criterion through an implemented requirement', () => {
  const source = {id:'intake',revision:1,type:'requirement',title:'Record summaries',text:'Keep a submission record.'};
  const {text,...rest} = source;
  const state = {revision:4,artifacts:{intake:{...rest,content:{text}}},edges:[]};
  const row = {id:'turn',w:'workspace',p:'project',actor:'owner',role:'owner',config_revision:1,
    profile:['profile',1,null,'opencode-go','deepseek-v4.1-flash'],plan_binding:{kind:'graph_plan',baseRevision:4,
      refs:[{id:source.id,revision:source.revision}],sourceDigest:digest([source])}};
  const operations = [
    {action:'createArtifact',ref:'recorder',type:'work_package',title:'Local recorder',text:'Write a JSON submission record.'},
    {action:'addEdge',type:'implements',from:'recorder',to:'intake'},
  ];
  const build = operations => buildGraphPlanProposal(state,row,{graphPlan:{baseRevision:4,summary:'Local recorder',operations}});
  const original = structuredClone(state);
  assert.throws(()=>build(operations),{code:'missing_verify',opIndex:0});
  const proposal = build([...operations,
    {action:'createArtifact',ref:'check',type:'acceptance',title:'Reopen the record',text:'The saved JSON returns the exact supplied summary.'},
    {action:'addEdge',type:'verifies',from:'check',to:'intake'},
  ]);
  assert.equal(proposal.state,'open');
  assert.deepEqual(state,original,'staging cannot mutate the source graph');
});
