import pg from 'pg';
import {readFile} from 'node:fs/promises';
import {initStore,digest,transaction} from '../../apps/api/store.mjs';
import {migrateAuthority} from '../../apps/workers/github/authority.mjs';
import {mergeEvidenceDigest} from '../../apps/api/github/broker.mjs';

const pool=new pg.Pool({host:'/proof-admin',database:'worker_proof',user:'rf_provisioner',max:1});
try {
  // Use the actual stores and identity schema without bootstrapping a token.
  process.env.MIGRATION_DATABASE_URL='fixture-grant-switch';
  await initStore(pool);
  await pool.query(await readFile(new URL('../../apps/api/identity/schema.sql',import.meta.url),'utf8'));
  await pool.query('GRANT SELECT ON identity_actors,identity_devices TO rizzforge; GRANT UPDATE(role) ON identity_actors TO rizzforge');
  await migrateAuthority(pool);
  await transaction(pool,async c=>{
    for(const [w,p,repositoryId] of [['ws','project','110'],['other-ws','other-project','120']]){
      await c.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)",[w,p]);
      await c.query("INSERT INTO identity_workspaces VALUES ($1,'Workspace')",[w]);
      await c.query("INSERT INTO identity_projects VALUES ($1,$2,'Project')",[p,w]);
      const approver=`${p}-approver`,reviewer=`${p}-reviewer`,submitter=`${p}-submitter`;
      for(const [id,role] of [[approver,'director'],[reviewer,'reviewer']]){
        await c.query("INSERT INTO identity_actors(id,workspace_id,project_id,display_name,actor_type,role) VALUES ($1,$2,$3,$1,'human',$4)",[id,w,p,role]);
        await c.query("INSERT INTO identity_devices(id,workspace_id,actor_id,activated_at) VALUES ($1,$2,$3,clock_timestamp())",[`${id}-device`,w,id]);
      }
      const expiresAt=new Date(Date.now()+300_000).toISOString(), targetRef='main', headSha='a'.repeat(40),
        verifiedBaseSha='b'.repeat(40), card='card', worker='worker', writer={actorId:'32',appId:'12',installationId:'22',
          attribution:'dedicated',repositoryId,purpose:'merge',revision:'map-1'};
      const checks=[{name:'ci',appId:'900',runId:'888'}];
      const rules={...writer,targetRef,strictChecks:true,noBypass:true,requiredIndependentReview:true,targetPinned:true,
        queueRequired:false,immutableBaseRequired:false};
      const artifact={workspaceId:w,projectId:p,label:'synthetic'}, refs={artifact:digest(artifact)};
      const evidence={repositoryId,baseRef:targetRef,pullNumber:4,headSha};
      const evidenceDigest=digest({evidence,artifacts:refs});
      const state={approvedDigest:'spec',artifacts:{artifact},reviewAssignments:{[card]:[reviewer]},board:{plans:{plan:{view:{specificationDigest:'spec'}}},
        cards:{[card]:{view:{id:card,projectId:p,state:'merge_eligible',planDigest:'plan'},
          submissions:[{attemptId:'attempt',actorId:submitter,revision:1,evidence,refs,evidenceDigest}],
          reviews:[{attemptId:'attempt',actorId:reviewer,deviceId:`${reviewer}-device`,verdict:'accept',submissionRevision:1,headSha,evidenceDigest}]}}}};
      await c.query('INSERT INTO rf_project(w,p,value) VALUES ($1,$2,$3)',[w,p,state]);
      await c.query('INSERT INTO rf_merge_policy VALUES ($1,$2,$3,$4,1,$5,$6,$7,$8,$9,true)',
        [w,p,repositoryId,targetRef,worker,writer,JSON.stringify(checks),rules,expiresAt]);
      for(let idx=0;idx<6;idx++){
        const t={repositoryId,pullNumber:4,targetRef,headSha,verifiedBaseSha,policyVersion:1,method:'squash',expiresAt};
        t.evidenceDigest=mergeEvidenceDigest(t,{id:card,revision:1,submitterId:submitter,reviewerId:reviewer,artifactDigest:evidenceDigest},checks);
        await c.query('INSERT INTO rf_merge_approval VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL)',
          [w,p,`stamp-${idx}`,t,card,approver,`${approver}-device`,`${reviewer}-device`,'411']);
      }
    }
  });
  console.log('Fixture: production schema, synthetic trust rows, two projects.');
} finally {await pool.end();}
