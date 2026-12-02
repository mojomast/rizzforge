import assert from 'node:assert/strict';
import {access} from 'node:fs/promises';
import {once} from 'node:events';
import pg from 'pg';
import {createWorker} from '../../apps/workers/github/worker.mjs';
import {lockedGate} from '../../apps/workers/github/authority.mjs';
import {transaction} from '../../apps/api/store.mjs';
import {fixture, CHANGED} from '../github/fixture.mjs';

const conn={host:'/proof-worker',database:'worker_proof',user:'rf_worker',max:1};
const pool=new pg.Pool(conn), key={workspaceId:'ws',projectId:'project'};
const other={workspaceId:'other-ws',projectId:'other-project'};
const scoped=(k,fn)=>transaction(pool,async c=>{
  await c.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)",[k.workspaceId,k.projectId]);
  return fn(c);
});
const register=(w,n)=>w.register({...key,stamp:`stamp-${n}`});
const probe=(code,sql,values=[])=>assert.rejects(scoped(key,c=>c.query(sql,values)),{code});

try {
  assert.equal(process.getuid(),65534);
  assert.deepEqual(process.getgroups(),[65534]);
  for(const p of ['/proof-admin','/proof-api','/var/run/docker.sock'])
    await assert.rejects(access(p),{code:'ENOENT'},p);
  await assert.rejects(access('/run/rizzforge-pg/.s.PGSQL.5432'),e=>['ENOENT','EACCES'].includes(e.code));
  for(const user of ['rf_provisioner','rizzforge','postgres']){
    const imposter=new pg.Client({...conn,user});
    try {await assert.rejects(imposter.connect(),{code:'28000'});} finally {await imposter.end();}
  }
  const role=(await pool.query(`SELECT session_user AS login,rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls
    FROM pg_roles WHERE rolname=session_user`)).rows[0];
  assert.deepEqual(role,{login:'rf_worker',rolsuper:false,rolcreatedb:false,rolcreaterole:false,rolreplication:false,rolbypassrls:false});

  const a=fixture(), worker=createWorker(pool,a.provider);
  if(process.argv[2]==='hold-gate'){
    await scoped(key,async c=>{
      const stamp='stamp-5';
      const input=(await c.query('SELECT * FROM rf_worker_sql.registration($1,$2,$3)',[key.workspaceId,key.projectId,stamp])).rows[0];
      assert.ok(await lockedGate(c,{...input,...key,stamp}));
      console.log('gate-locked');
      const [release]=await once(process.stdin,'data',{signal:AbortSignal.timeout(15_000)});
      process.stdin.destroy();
      assert.equal(release.toString().trim(),'release');
    });
  }else if(process.argv[2]==='register-revoke'){
    const r=await register(worker,4);
    console.log(r.id);
  }else if(process.argv[2]==='dispatch-revoked'){
    const r=await worker.dispatch({...key,id:process.argv[3],revision:1});
    assert.equal(r.state,'invalidated');
    assert.equal(r.outcome.reason,'approval_not_live');
    assert.equal(r.writer,null);
    assert.equal(a.s.calls.length,0);
    console.log('Revoked approval denied by real SQL gate before provider poll.');
  }else{
    assert.equal(await worker.register({...other,stamp:'stamp-0'}),null);
    assert.deepEqual((await scoped(other,c=>c.query("SELECT * FROM rf_worker_sql.lock_project('other-ws','other-project')"))).rows,[]);
    await assert.rejects(scoped(other,c=>c.query(`INSERT INTO rf_merge_intent(w,p,id,state,repo,pr,target,worker,approver,stamp)
      VALUES ('other-ws','other-project','forged','authorized','120',4,'{}','worker','actor','stamp-0')`)),{code:'42501'});
    for(const sql of [
      'SET ROLE rf_provisioner', 'SET ROLE rizzforge', 'CREATE SCHEMA forged', 'CREATE TEMP TABLE rf_merge_policy(x int)',
      'UPDATE rf_merge_policy SET enabled=false', "UPDATE rf_merge_policy SET writer='{}'", 'UPDATE rf_merge_approval SET revoked_at=NULL',
      "UPDATE identity_actors SET role='owner'", "UPDATE identity_projects SET workspace_id='other-ws'", 'UPDATE identity_devices SET revoked_at=NULL',
      'SELECT * FROM identity_credentials', 'SELECT * FROM rf_worker_sql.assignment', 'SELECT * FROM rf_merge_approval FOR SHARE',
      "UPDATE rf_project SET value=value-'artifacts'", "UPDATE rf_project SET value=value-'reviewAssignments'", 'UPDATE rf_project SET seq=0',
      'DELETE FROM rf_event', "INSERT INTO rf_event VALUES ('ws','project',50,'{}')", "UPDATE rf_merge_intent SET writer='{}'",
      'UPDATE rf_merge_intent SET send_at=NULL', "UPDATE rf_merge_intent SET target='{}'",
      "INSERT INTO rf_merge_intent(w,p,id,state,repo,pr,target,worker,approver,stamp,writer) VALUES ('ws','project','bad','authorized','110',4,'{}','worker','actor','bad','{}')",
    ]) await probe('42501',sql);
    assert.deepEqual((await pool.query('SELECT w FROM rf_merge_intent')).rows,[]);

    const good=await register(worker,0);
    assert.equal(good.state,'authorized');
    a.s.hooks.mint=async mode=>{
      if(mode!=='merge')return;
      const tamper=await scoped(key,c=>c.query('SELECT * FROM rf_worker_sql.mark_send($1,$2,$3,$4,$5,$6)',
        [key.workspaceId,key.projectId,good.id,2,'stamp-0',{actorId:'32',installationId:'22',appId:'99',
          attribution:'dedicated',repositoryId:'110',purpose:'merge',revision:'map-1'}]));
      assert.equal(tamper.rowCount,0);
    };
    const [sent,duplicate]=await Promise.all([worker.dispatch(good),worker.dispatch(good)]);
    assert.equal(sent.state,'merged');
    assert.equal(sent.revision,3);
    assert.equal(sent.writer.appId,'12');
    assert.equal(duplicate,null);
    assert.equal(a.mergeCalls().length,1);
    assert.equal(a.s.effects.length,1);
    assert.equal(await worker.fence(good),null);
    assert.equal((await scoped(key,c=>c.query('SELECT rf_worker_sql.publish($1,$2,$3,$4) AS ok',[key.workspaceId,key.projectId,sent.id,sent.revision]))).rows[0].ok,false);

    const b=fixture(), changed=createWorker(pool,b.provider);
    b.s.hooks.send=()=>{b.s.pr.head.sha=CHANGED;};
    const stale=await changed.dispatch(await register(changed,1));
    assert.equal(stale.outcome.reason,'head_changed_at_provider');
    assert.equal(stale.state,'invalidated');
    assert.equal(b.mergeCalls().length,1);
    assert.equal(b.s.effects.length,0);

    const fenced=await register(worker,2);
    assert.equal((await worker.fence(fenced)).state,'invalidated');
    assert.equal(await worker.dispatch(fenced),null);
    assert.equal(await worker.fence({...fenced,...other}),null);

    const d=fixture({flags:{timeoutAfterEffect:true}}), ambiguous=createWorker(pool,d.provider);
    const unclear=await ambiguous.dispatch(await register(ambiguous,3));
    assert.equal(unclear.state,'reconciling');
    assert.equal(d.s.effects.length,1);
    assert.equal((await ambiguous.reconcile(unclear)).outcome.reason,'observed_unattributed_merge');
    assert.equal(await ambiguous.dispatch(unclear),null);
    assert.deepEqual((await pool.query('SELECT w FROM rf_merge_intent')).rows,[]);
    console.log('Worker peer isolation and denied SQL; fresh dispatch, late head mismatch, stale CAS/fence, ambiguous reconciliation.');
  }
} finally {await pool.end();}
