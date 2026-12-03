import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {fixtureClients} from '../e2e/device-helper.mjs';

test('queued invocation replay pins one model; a superseded queued request releases its full reservation before any turn',async()=>{
  const name=process.env.RF_PI_NAME, origin=process.env.RF_PI_ORIGIN;
  assert.match(name,/^rizzforge-pi-[a-z0-9-]+$/);
  const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const clients=fixtureClients(origin);
  const setup=await clients.anonymous.send('setup','/internal/setup',{displayName:'Queue owner',projectName:'Paper garden',setupSecret:clients.remember(docker('exec',name,'cat','/data/setup-token'))});
  assert.equal(setup.status,201);const owner=clients.human(setup),{workspaceId:w,projectId:p}=setup.body.actor;
  const base=`/internal/projects/${p}`,pi=base+'/pi';await owner.expect('sample',201,base+'/sample',{});
  const selected=['quiet_path','field_check'].map(id=>({id,revision:1}));
  const saved=await owner.expect('save unchecked',200,pi+'/profiles',{expectedRevision:1,providerId:'atlas-test',modelId:'atlas-small-v1',credential:{action:'unchanged'}});
  const profile=saved.profiles[0],conf=await owner.expect('activate',200,pi+'/selection',{expectedRevision:saved.revision,mode:'test',profileId:profile.id,profileRevision:profile.revision});
  const body={expectedRevision:conf.revision,selected,prompt:'Improve the selected garden requirement.'}, key=randomUUID();
  const submit=()=>owner.expect('concurrent admission',202,pi+'/invocations',body,{key});
  const [a,b]=await Promise.all([submit(),submit()]);assert.equal(a.id,b.id);assert.equal(a.revision,b.revision);
  await owner.expect('supersede',200,pi+'/selection',{expectedRevision:conf.revision,mode:'disabled'});
  let j;for(let n=0;n<100;n++){j=await owner.expect('observe',200,pi+'/invocations/'+a.id);if(j.state==='failed')break;await wait(100);}
  assert.deepEqual([j.state,j.reason,j.accounting,j.proposalId,j.modelId],['failed','pi_config_changed','released_test',null,'atlas-small-v1']);
  assert.equal((await owner.expect('history',200,pi+'/invocations')).items.length,1);
  assert.equal((await owner.expect('project',200,base+'/view')).proposals.length,0);
  // Confirm the pre-handoff boundary via counters, never dumping private rows.
  for(const id of [w,p,a.id])assert.match(id,/^[a-zA-Z0-9_-]+$/);
  const counts=docker('exec','-e',`PGOPTIONS=-c rf.workspace=${w} -c rf.project=${p}`,name,'psql','-XAt','-h','/run/rizzforge-pg','-U','rizzforge','-d','rizzforge','-c',`SELECT j.turns,j.charged,b.remaining,b.pending FROM rf_pi_test_job j JOIN rf_pi_test_wallet b USING (w) WHERE j.id='${a.id}'`);
  assert.equal(counts,'0|0|8192|0');
});
