import test from 'node:test';
import assert from 'node:assert/strict';
import {studio} from '../../apps/api/studio.mjs';
import {preparePi} from '../../apps/api/pi/http.mjs';

function fixture(){
  const selected=[{id:'req',revision:2},{id:'check',revision:1},{id:'note',revision:1}];
  const provenance={mode:'test',providerId:'atlas-test',modelId:'atlas-small-v1',invocationId:'job-1',configRevision:3,profileId:'one',profileRevision:1,credentialVersion:0};
  const proposal={id:'proposal',state:'open',revision:1,changes:[{type:'set_requirement',id:'req',value:{statement:'Keep the edit.',acceptanceIds:['check']},provenance}],sourceIds:['note'],baseRevisions:selected};
  const rows=Object.fromEntries(selected.map(({id,revision},i)=>[id,{id,revision,type:['requirement','acceptance','note'][i],title:id,content:{text:'Before'},provenanceIds:[]}]));
  return {op:'applyProposal',actor:{actorId:'human',workspaceId:'w',projectId:'p',scopes:['proposal:apply']},state:{revision:5,artifacts:rows,edges:[],proposals:{proposal},approvedDigest:'old',snapshots:{old:{revision:4}}},params:{proposalId:'proposal'},body:{expectedRevision:1,baseRevisions:selected},piConfig:{revision:3,mode:'test',activeProfileId:'one',profiles:[{id:'one',revision:1,providerId:'atlas-test',modelId:'atlas-small-v1',credentialVersion:0,credentialState:'none'}]},emit(){}};
}
test('human apply edits the selected requirement and records exact sources without changing previous approval',()=>{
  const ctx=fixture(),p=studio(ctx);assert.equal(p.state,'accepted');assert.equal(ctx.state.artifacts.req.revision,3);assert.equal(ctx.state.artifacts.req.content.text,'Keep the edit.');assert.deepEqual(ctx.state.artifacts.req.content.pi.baseRevisions,p.baseRevisions);assert.deepEqual(ctx.state.edges,[{type:'verifies',from:'check',to:'req'}]);assert.deepEqual(ctx.state.snapshots.old,{revision:4});assert.equal(ctx.state.approvedDigest,'old');
});
test('fresh config, exact objects and human apply scope required, including source-only drift',()=>{
  for(const [alter,code] of [[c=>c.piConfig.revision++,'pi_config_changed'],[c=>c.state.artifacts.note.revision++,'stale_revision'],[c=>c.state.artifacts.check.type='note','invalid_proposal'],[c=>c.actor.scopes=[],'scope_required']]){
    const c=fixture();alter(c);assert.throws(()=>studio(c),{code});assert.equal(c.state.proposals.proposal.state,'open');assert.equal(c.state.artifacts.req.content.text,'Before');
  }
});
test('secret mutation input is separated from receipt identity; unauthorized sessions never stage it',()=>{
  const ctx={op:'piSaveProfile',actor:{actorType:'human',role:'owner'},body:{providerId:'atlas-test',modelId:'atlas-small-v1',expectedRevision:1,credential:{action:'replace',value:'synthetic-only'}}};preparePi(ctx);assert.deepEqual(ctx.body.credential,{action:'replace'});assert.equal(ctx.piCredentialValue,'synthetic-only');
  assert.throws(()=>preparePi({...ctx,actor:{actorType:'human',role:'director'}}),{code:'owner_required'});
});
