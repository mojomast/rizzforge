import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {canonical,schemas} from '../../../packages/contracts/index.mjs';
import {digest,transaction} from '../../api/store.mjs';
import {mergeEvidenceDigest} from '../../api/github/broker.mjs';
import {decimal} from '../../api/github/values.mjs';
import {migrateBroker} from './store.mjs';
import {verifiedConsent} from './consent.mjs';
import {windowLink} from './window-link.mjs';

export async function migrateAuthority(pool){
  await migrateBroker(pool);
  await transaction(pool,async c=>{
    await c.query('SELECT pg_advisory_xact_lock(78343201)');
    await c.query(await readFile(new URL('./authority.sql',import.meta.url),'utf8'));
    for(const table of ['rf_merge_policy','rf_merge_approval']){
      await c.query(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
      if(!(await c.query("SELECT 1 FROM pg_policies WHERE schemaname=current_schema() AND tablename=$1 AND policyname='scoped'",[table])).rowCount)
        await c.query(`CREATE POLICY scoped ON ${table} USING (w=current_setting('rf.workspace',true) AND p=current_setting('rf.project',true))`);
    }
  });
}

const same=(a,b)=>canonical(a)===canonical(b);
const own=(obj,key)=>obj&&Object.hasOwn(obj,key)?obj[key]:undefined;
const scope=(c,w,p)=>c.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)",[w,p]);

// Called both for observation and *in the marker transaction*. Locks are held
// until commit. Only an independently provisioned policy and approval match;
// there is deliberately no API for writing these private records in preview.
export async function lockedGate(c,intent){
  const {workspaceId:w,projectId:p,target:t,approverId,workerPrincipalId,stamp}=intent;
  const a=(await c.query(`SELECT * FROM rf_merge_approval WHERE w=$1 AND p=$2 AND stamp=$3 AND revoked_at IS NULL FOR SHARE`,[w,p,stamp])).rows[0];
  if(!a||a.approver!==approverId||!same(a.target,t))return null;
  const policy=(await c.query(`SELECT * FROM rf_merge_policy WHERE w=$1 AND p=$2 AND repo=$3 AND ref=$4 AND enabled AND version=$5 AND worker=$6 AND expires_at>clock_timestamp() FOR SHARE`,[w,p,t.repositoryId,t.targetRef,t.policyVersion,workerPrincipalId])).rows[0];
  if(!policy||!decimal(a.reviewer_provider))return null;
  const state=(await c.query('SELECT value FROM rf_project WHERE w=$1 AND p=$2 FOR SHARE',[w,p])).rows[0]?.value;
  const card=own(state?.board?.cards,a.card),v=card?.view,sub=card?.submissions?.at(-1),r=card?.reviews?.at(-1);
  if(!v||v.projectId!==p||v.id!==a.card||v.state!=='merge_eligible'||!state.approvedDigest||
    own(state.board.plans,v.planDigest)?.view.specificationDigest!==state.approvedDigest||!sub||!r||
    r.verdict!=='accept'||r.deviceId!==a.reviewer_device||r.attemptId!==sub.attemptId||r.submissionRevision!==sub.revision||
    r.headSha!==t.headSha||sub.evidence.headSha!==t.headSha||r.evidenceDigest!==sub.evidenceDigest||
    sub.evidence.repositoryId!==t.repositoryId||sub.evidence.pullNumber!==t.pullNumber||sub.evidence.baseRef!==t.targetRef||
    !own(state.reviewAssignments,a.card)?.includes(r.actorId)||r.actorId===sub.actorId||approverId===sub.actorId||
    Object.values(state.board.decisions??{}).some(d=>d.view.state!=='answered'&&d.view.request.blockingCardIds.includes(a.card)))return null;
  if(!Object.keys(sub.refs).length||digest({evidence:sub.evidence,artifacts:sub.refs})!==sub.evidenceDigest)return null;
  for(const [id,frozen] of Object.entries(sub.refs)){
    const obj=own(state.artifacts,id)??own(state.checkpoints,id);
    if(!obj||(obj.workspaceId!==undefined&&obj.workspaceId!==w)||(obj.projectId!==undefined&&obj.projectId!==p)||digest(obj)!==frozen)return null;
  }
  for(const [id,device,roles] of [[approverId,a.device,['owner','director']],[r.actorId,a.reviewer_device,['owner','director','reviewer']]]){
    const principal=(await c.query(`SELECT d.application_key FROM identity_actors a JOIN identity_devices d ON d.actor_id=a.id AND d.workspace_id=a.workspace_id
      WHERE a.workspace_id=$1 AND a.project_id=$2 AND a.id=$3 AND d.id=$4 AND a.actor_type='human' AND a.role=ANY($5)
      AND a.revoked_at IS NULL AND d.revoked_at IS NULL AND d.activated_at IS NOT NULL FOR SHARE OF a,d`,[w,p,id,device,roles])).rows[0];
    if(!principal)return null;
    if(id===approverId&&device===a.device&&!verifiedConsent(principal.application_key,a.device_signature,{workspaceId:w,projectId:p,
      stamp,approverId,deviceId:device,cardId:a.card,reviewerDevice:a.reviewer_device,reviewerProvider:a.reviewer_provider,
      worker:workerPrincipalId,writer:policy.writer,target:t}))return null;
  }
  const review={id:a.card,revision:sub.revision,reviewerId:r.actorId,submitterId:sub.actorId,artifactDigest:sub.evidenceDigest,
    reviewerProviderId:a.reviewer_provider,active:true,independent:true,verdict:'approve',headSha:r.headSha};
  const {checks:requiredChecks,rules,writer}=policy;
  if(!Array.isArray(requiredChecks)||!requiredChecks.length||mergeEvidenceDigest(t,review,requiredChecks)!==t.evidenceDigest||
    rules?.repositoryId!==t.repositoryId||rules.targetRef!==t.targetRef||rules.strictChecks!==true||rules.noBypass!==true||
    rules.requiredIndependentReview!==true||rules.targetPinned!==true||rules.queueRequired!==false||rules.immutableBaseRequired!==false||
    writer?.repositoryId!==t.repositoryId||writer.purpose!=='merge'||writer.attribution!=='dedicated'||
    !['actorId','appId','installationId'].every(k=>decimal(writer[k])&&writer[k]===rules[k])||
    (intent.writer&&!same(intent.writer,writer)))return null;
  if(!(await c.query('SELECT clock_timestamp()<LEAST($1::timestamptz,$2::timestamptz) AS live',[policy.expires_at,t.expiresAt])).rows[0].live)return null;
  // Bind the two provider reads to the local inputs they were evaluated
  // against, including fields (such as reviewer_provider) outside MergeTuple.
  const authorityDigest=digest({approval:a,policy:{...policy,expires_at:policy.expires_at.toISOString()},review});
  if(intent.authorityDigest&&intent.authorityDigest!==authorityDigest)return null;
  return {target:t,approvalActive:true,approverKind:'human',authorized:true,pause:false,mode:'manual_exact_head',approverId,workerPrincipalId,
    policyVersion:policy.version,review,requiredChecks,writer,immutableBaseRequired:rules.immutableBaseRequired,authorityDigest,stamp};
}

export function workerHooks(pool){
  return {
    authorizeLocked:async(c,r,phase)=>(phase!=='send'||/^[a-f0-9]{64}$/.test(r.authorityDigest))&&!!await lockedGate(c,r),
    settleLocked:async(c,r)=>/^[a-f0-9]{64}$/.test(r.authorityDigest)&&!!await lockedGate(c,r),
    loadGate:({intent})=>transaction(pool,async c=>{await scope(c,intent.workspaceId,intent.projectId);return lockedGate(c,intent);}),
    async publishLocked(c,r){
      const {workspaceId:w,projectId:p}=r;
      if(r.state==='authorized'){
        // The register gate already locked these exact rows. No browser or
        // worker caller supplies a window ID, including on recovery.
        const {value,card}=(await c.query(`SELECT j.value,a.card FROM rf_project j JOIN rf_merge_approval a USING(w,p)
          WHERE j.w=$1 AND j.p=$2 AND a.stamp=$3`,[w,p,r.stamp])).rows[0];
        const link=windowLink(value,card,r.target.repositoryId);
        if(link)await c.query('UPDATE rf_merge_intent SET window_id=$4,card_id=$5 WHERE w=$1 AND p=$2 AND id=$3',
          [w,p,r.id,link.windowId,link.cardId]);
      }
      if(r.state==='merged')await c.query('UPDATE rf_merge_intent SET receipt_sha=$4 WHERE w=$1 AND p=$2 AND id=$3',[w,p,r.id,r.outcome.mergeSha]);
      const row=(await c.query('UPDATE rf_project SET seq=seq+1 WHERE w=$1 AND p=$2 RETURNING seq,clock_timestamp() AS at',[w,p])).rows[0];
      if(!row)throw Error('project unavailable');
      const event={schemaVersion:1,eventId:randomUUID(),workspaceId:w,projectId:p,sequence:String(row.seq),type:'merge.changed',
        occurredAt:row.at.toISOString(),actorId:null,subjectId:r.id,subjectRevision:r.revision,correlationId:r.id};
      if(!schemas.ProjectEvent(event))throw Error('invalid transition');
      await c.query('INSERT INTO rf_event(w,p,seq,value) VALUES($1,$2,$3,$4)',[w,p,row.seq,event]);
      await c.query('DELETE FROM rf_event WHERE w=$1 AND p=$2 AND seq<=$3',[w,p,String(BigInt(row.seq)-1000n)]);
    }
  };
}
