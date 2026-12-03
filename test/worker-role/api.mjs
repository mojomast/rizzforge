import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import pg from 'pg';
import {schemas} from '../../packages/contracts/index.mjs';
import {transaction} from '../../apps/api/store.mjs';

const conn={host:'/proof-api',database:'worker_proof',user:'rizzforge',max:1};
const pool=new pg.Pool(conn);
const scoped=(w,p,fn)=>transaction(pool,async c=>{
  await c.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)",[w,p]);
  return fn(c);
});
try {
  assert.equal(process.getuid(),1);
  for(const path of ['/proof-admin','/proof-worker','/var/run/docker.sock'])await assert.rejects(access(path),{code:'ENOENT'});
  const imposter=new pg.Client({...conn,user:'rf_worker'});
  try { await assert.rejects(imposter.connect(),{code:'28000'}); } finally { await imposter.end(); }
  for(const sql of ['SELECT * FROM rf_merge_policy','SELECT * FROM rf_merge_approval','SELECT * FROM rf_merge_intent',
    "SELECT * FROM rf_worker_sql.registration('ws','project','stamp-0')",'SET ROLE rf_worker'])
    await assert.rejects(pool.query(sql),{code:'42501'});
  await scoped('ws','project',async c=>{
    const {seq,value}= (await c.query('SELECT seq,value FROM rf_project')).rows[0];
    assert.equal(seq,'15');
    assert.deepEqual(value.artifacts.artifact,{workspaceId:'ws',projectId:'project',label:'synthetic'});
    assert.deepEqual(value.reviewAssignments.card,['project-reviewer']);
    const {rows}=await c.query('SELECT w,p,seq,value FROM rf_event ORDER BY seq');
    assert.deepEqual(rows.map(x=>x.value.subjectRevision),[1,2,3,1,2,3,1,2,3,1,2,1,2,3,4]);
    assert.equal(new Set(rows.map(x=>x.value.subjectId)).size,5);
    assert.equal(new Set(rows.map(x=>x.value.eventId)).size,15);
    for (const [i,row] of rows.entries()){
      assert.equal(row.w,'ws'); assert.equal(row.p,'project'); assert.equal(row.seq,String(i+1));
      assert.equal(row.value.sequence,row.seq); assert.equal(row.value.type,'merge.changed');
      assert.equal(schemas.ProjectEvent(row.value),true,JSON.stringify(schemas.ProjectEvent.errors));
    }
  });
  await scoped('other-ws','other-project',async c=>{
    assert.equal((await c.query('SELECT seq FROM rf_project')).rows[0].seq,'0');
    assert.equal((await c.query('SELECT 1 FROM rf_event')).rowCount,0);
  });
  assert.equal((await pool.query('SELECT seq FROM rf_project')).rowCount,0);
  console.log('API peer cannot become worker or read private rows; 15 authentic-schema events across 5 intents, contiguous, no second-project events.');
} finally {await pool.end();}
