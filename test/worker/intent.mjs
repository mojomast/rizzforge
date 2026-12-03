import assert from 'node:assert/strict';
import pg from 'pg';
import {migrateBroker,createIntentStore} from '../../apps/workers/github/store.mjs';

// Called only with the fresh local non-superuser DB created by the test shell.
const pool=new pg.Pool({connectionString:process.env.SYNC_TEST_DATABASE_URL});
try {
  await migrateBroker(pool);
  await pool.query('CREATE TABLE trusted_gate(stamp text PRIMARY KEY,enabled boolean); CREATE TABLE transitions(intent text, revision int, state text, PRIMARY KEY(intent,revision))');
  await pool.query("INSERT INTO trusted_gate VALUES('gate_1',true)");
  const hooks={authorizeLocked:async(c,r)=>(await c.query('SELECT enabled FROM trusted_gate WHERE stamp=$1 FOR SHARE',[r.stamp])).rows[0]?.enabled===true,
    publishLocked:(c,r)=>c.query('INSERT INTO transitions VALUES($1,$2,$3)',[r.id,r.revision,r.state])};
  const store=createIntentStore(pool,hooks);
  const input={workspaceId:'w',projectId:'p',stamp:'gate_1',workerPrincipalId:'worker',approverId:'director',target:{repositoryId:'17',pullNumber:1,targetRef:'main',headSha:'1'.repeat(40),verifiedBaseSha:'2'.repeat(40),evidenceDigest:'3'.repeat(64),policyVersion:1,method:'squash',expiresAt:new Date(Date.now()+60_000).toISOString()}};
  const writer={actorId:'3',appId:'2',installationId:'1'};
  const intent=await store.register(input);
  await assert.rejects(()=>store.register(input),{code:'target_unavailable'});
  const claims=(await Promise.all([store.claim(intent),store.claim(intent)])).filter(Boolean);assert.equal(claims.length,1);
  const key={...claims[0],stamp:'gate_1',writer};
  await pool.query('UPDATE trusted_gate SET enabled=false');assert.equal(await store.beginSend(key),false);
  await pool.query('UPDATE trusted_gate SET enabled=true');
  assert.deepEqual((await Promise.all([store.beginSend(key),store.beginSend(key)])).sort(),[false,true]);
  const restarted=createIntentStore(pool,hooks);const uncertain=await restarted.invalidate(key);assert.equal(uncertain.state,'reconciling');
  assert.equal(await store.finish(key,{state:'merged',source:'direct_response',mergeSha:'a'.repeat(40)}),null);
  assert.equal(await store.claim(uncertain),null);assert.equal(await store.getReconciling({...key,projectId:'other'}),null);
  await assert.rejects(()=>store.register(input),{code:'target_unavailable'});
  const observed={state:'reconciling',reason:'observed_unattributed_merge',observation:{mergeSha:'a'.repeat(40)}};
  const obs=await store.finish(uncertain,observed);assert.equal((await store.finish(obs,observed)).revision,obs.revision);
  await assert.rejects(()=>store.finish(obs,{state:'merged',source:'direct_response',mergeSha:'a'.repeat(40)}),{code:'receipt_required'});
  const final=await store.finish(obs,{state:'merged',source:'correlated_receipt',mergeSha:'a'.repeat(40)});assert.equal(final.state,'merged');
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM transitions')).rows[0].n,5);
  console.log('PostgreSQL intent proof passed: scoped claim CAS, guarded one-shot marker, fenced restart, deduplicated reconciliation. Fixture attestations only.');
} finally {await pool.end();}
