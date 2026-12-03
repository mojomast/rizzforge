import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {fixtureClients} from '../e2e/device-helper.mjs';

test('two fresh installations: settings and credential bindings stay with their respective owner and workspace',async t=>{
  const image=process.env.RIZZFORGE_TEST_IMAGE;
  assert.ok(image,'provide the local production test image');
  const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  async function fresh(){
    const probe=createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const {port}=probe.address();await new Promise(resolve=>probe.close(resolve));
    const name=`rizzforge-pi-scope-${randomBytes(12).toString('hex')}`,origin=`http://127.0.0.1:${port}`;
    t.after(()=>{
      for(const c of [name,`${name}-worker`])try{if(docker('inspect','-f','{{ index .Config.Labels "org.rizzforge.pi.installation" }}',c)===name)docker('rm','-fv',c);}catch{}
      for(const v of ['data','key','socket'].map(t=>`${name}-${t}`))try{if(docker('volume','inspect','-f','{{index .Labels "org.rizzforge.pi.installation"}}',v)===name)docker('volume','rm',v);}catch{}
    });
    execFileSync('bash',['infra/pi-test/run.sh','start',name,String(port),image],{stdio:['ignore','pipe','pipe']});
    const clients=fixtureClients(origin),setup=await clients.anonymous.send('setup','/internal/setup',{setupSecret:docker('exec',name,'cat','/data/setup-token'),displayName:'Test owner',projectName:'Synthetic room'});
    assert.equal(setup.status,201);return {origin,project:setup.body.actor.projectId,owner:clients.human(setup),cookie:setup.headers.getSetCookie()[0].split(';')[0]};
  }
  const [a,b]=[await fresh(),await fresh()];const pi=x=>`/internal/projects/${x.project}/pi`;
  const s=await a.owner.expect('save credential',200,pi(a)+'/profiles',{expectedRevision:1,providerId:'atlas-test',modelId:'atlas-precise-v1',credential:{action:'replace',value:`synthetic-${randomBytes(24).toString('hex')}`}});
  const [profile]=s.profiles;assert.equal(profile.credentialState,'stored');
  assert.deepEqual((await b.owner.expect('independent settings',200,pi(b)+'/settings')).profiles,[]);
  for(const [foreign,local] of [[a,b],[b,a]]){
    const r=await fetch(local.origin+pi(local)+'/settings',{headers:{cookie:foreign.cookie}});assert.equal(r.status,401);
    await local.owner.expect('project scope',404,pi(foreign)+'/settings');
  }
  await b.owner.expect('foreign handle cannot be checked',404,pi(b)+`/profiles/${profile.id}/check`,{expectedRevision:1,profileRevision:1});
  assert.equal((await a.owner.expect('own handle survives',200,pi(a)+'/settings')).profiles[0].id,profile.id);
});
