import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {piWire} from '../../apps/api/pi/schema.mjs';
import {preparePi,resolvePi} from '../../apps/api/pi/http.mjs';
import {modelStatement} from '../../apps/planner/test-worker/protocol.mjs';
import {GO_MODEL_IDS,GO_PROVIDER_ID} from '../../apps/planner/opencode-go/models.mjs';

const fixture=file=>JSON.parse(readFileSync(new URL(`../../contracts/examples/${file}.json`,import.meta.url)));

test('every advertised sandbox pair exists as an exact pinned Pi descriptor; no model discovery',async()=>{
  const settings=fixture('pi-settings');assert(piWire.piGetSettings.output(settings));
  assert.equal(settings.goEnabled,false);
  const {fauxProvider}=await import('../../apps/planner/node_modules/@earendil-works/pi-ai/dist/index.js');
  const sandbox=settings.catalog.filter(row=>row.endpoint==='local-deterministic');
  assert.deepEqual(sandbox,fixture('pi-settings-pr4').catalog);
  for(const row of sandbox){
    const handle=fauxProvider({api:'faux',provider:row.providerId,models:row.modelIds.map(id=>({id}))});
    for(const id of row.modelIds){
      const m=handle.getModel(id);assert.deepEqual([m.provider,m.id,m.api],[row.providerId,id,'faux']);assert(modelStatement(m.provider,m.id));
    }
    assert.equal(handle.state.callCount,0);
  }
  assert(piWire.piGetJob.output(fixture('pi-job')));
  assert.equal(piWire.piGetJob.output({...fixture('pi-job'),credential:'should-never-be-serializable'}),false);
  assert.equal(piWire.piCreateJob.validateBody({expectedRevision:3,selected:fixture('pi-job').selected,prompt:'test',modelId:'not-server-selected'}),false);
});

test('Go profile follows the adapter catalog; strict HTTP settings wire excludes keys and false entitlement claims',()=>{
  const settings=fixture('pi-settings-go');
  assert(piWire.piGetSettings.output(settings));
  assert.equal(settings.goEnabled,true);
  assert.deepEqual(settings.catalog.filter(p=>p.endpoint==='local-deterministic'),fixture('pi-settings').catalog);
  const pair={providerId:GO_PROVIDER_ID,modelId:'deepseek-v4.1-flash'};
  assert.deepEqual(settings.catalog.filter(p=>p.endpoint==='server-broker'),[
    {providerId:GO_PROVIDER_ID,label:'OpenCode Go',modelIds:GO_MODEL_IDS,endpoint:'server-broker',checkSupported:true},
  ]);
  const profile={id:'go-profile',revision:1,...pair,credentialState:'broker_managed',credentialVersion:0,checkState:'local_only',entitlementState:'not_verified'};
  const body={expectedRevision:1,...pair};
  const actor={actorType:'human',role:'owner'};
  const prefix='http://127.0.0.1:7410/internal/projects/garden/pi/';
  const save=resolvePi({method:'POST'},new URL(prefix+'profiles'));
  const ctx={...save,body,actor};
  assert.doesNotThrow(()=>preparePi(ctx));
  assert.equal(ctx.piCredentialValue,undefined);
  for(const unknown of [{credential:{action:'replace',value:'synthetic'}},{credential:{action:'unchanged'}},
    {credential:{action:'unlink'}},{key:'synthetic'},{endpoint:'synthetic'},{modelId:'deepseek-v4.1-other'}]){
    const bad={...save,actor,body:{...body,...unknown}};
    assert.throws(()=>preparePi(bad),{status:422,code:'invalid_fields'});
    assert.equal(bad.piCredentialValue,undefined);
  }
  const replacement={...save,actor,body:{...body,providerId:'atlas-test',modelId:'atlas-small-v1',credential:{action:'replace',value:'synthetic-test-only'}}};
  preparePi(replacement);
  assert.equal(replacement.piCredentialValue,'synthetic-test-only');
  assert.deepEqual(replacement.body.credential,{action:'replace'});
  const selected={...settings,mode:'go',revision:3,activeProfileId:profile.id,profiles:[profile]};
  const read=resolvePi({method:'GET'},new URL(prefix+'settings'));
  assert(read.route.output(selected));
  for(const unknown of [{entitlementState:'verified'},{credentialState:'stored'},{credentialVersion:1},{checkState:'test_ok'},
    {key:'synthetic'},{modelId:'deepseek-v4.1-other'}]){
    assert.equal(read.route.output({...selected,profiles:[{...profile,...unknown}]}),false);
  }
  assert.equal(piWire.piGetJob.output({...fixture('pi-job'),mode:'go'}),false);
});
