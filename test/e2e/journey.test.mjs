import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

test('clean setup to durable Studio approval and batch release',async()=>{
  const origin=process.env.RIZZFORGE_ORIGIN;
  let cookie='',csrf='';
  async function send(path,value,key=randomUUID()){
    const headers={origin};if(cookie)headers.cookie=cookie;
    if(value!==undefined)Object.assign(headers,{'content-type':'application/json','idempotency-key':key,'x-csrf-token':csrf});
    return fetch(origin+path,{method:value===undefined?'GET':'POST',headers,body:value===undefined?undefined:JSON.stringify(value),redirect:'error'});
  }
  async function ok(path,b,key){const r=await send(path,b,key),j=await r.json();assert.ok(r.ok,`${path}: ${r.status} ${j.code||''}`);return j;}
  const setupSecret=(await readFile(`${process.env.RIZZFORGE_DATA}/setup-token`,'utf8')).trim();
  const setup={setupSecret,displayName:'Garden director',projectName:'Night garden'};
  const responses=await Promise.all([send('/internal/setup',setup),send('/internal/setup',setup)]);
  assert.equal(responses.filter(r=>r.ok).length,1);
  cookie=responses.find(r=>r.ok).headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
  const session=await ok('/internal/session');csrf=session.csrf;
  const me=await ok('/api/v1/me');assert.equal(me.actorType,'human');assert.ok(me.scopes.includes('spec:approve'));
  assert.equal((await ok('/api/v1/openapi.json')).openapi,'3.1.1');
  const project=(await ok('/api/v1/projects')).items[0];
  const base=`/internal/projects/${project.id}`,api=`/api/v1/projects/${project.id}`;
  assert.equal((await send('/internal/projects/other/view')).status,404);
  await ok(base+'/sample',{});
  let v=await ok(base+'/view');assert.ok(v.edges.some(e=>e.type==='depends_on'));
  const key=randomUUID(),note={expectedRevision:v.revision,title:'Ranger observation',text:'Markers should be legible after sunset.'};
  const created=await ok(base+'/notes',note,key);assert.equal((await ok(base+'/notes',note,key)).id,created.id);
  assert.equal((await send(base+'/notes',{...note,title:'different'},key)).status,409);
  v=await ok(base+'/view');const p=await ok(base+'/propose',{artifactId:created.id,expectedRevision:v.revision});
  const applied=await ok(`${api}/proposals/${p.id}/apply`,{expectedRevision:p.revision,baseRevisions:p.baseRevisions});assert.equal(applied.state,'accepted');
  v=await ok(base+'/view');const spec=v.specification;
  await ok(`${api}/specifications/${spec.id}/approve`,{expectedRevision:spec.revision,snapshotDigest:spec.digest});
  const manifest=await ok(base+'/plan',{});assert.equal(manifest.waves.length,2);
  const plan=(await ok(api+'/plans')).items[0];
  const release=await ok(`${api}/plans/${plan.id}/batches/wave_1/release`,{expectedRevision:plan.revision,planDigest:manifest.planDigest,wave:1});assert.equal(release.cardIds.length,2);
  assert.equal((await ok(api+'/cards/ready')).items.length,2);
});
