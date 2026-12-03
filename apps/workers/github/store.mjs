// Internal broker persistence. Nothing here derives authority from an HTTP caller or a PR display.
import {randomUUID} from 'node:crypto';
import {transaction,fail} from '../../api/store.mjs';
import {schemas} from '../../../packages/contracts/index.mjs';
import {canonical} from '../../../packages/contracts/index.mjs';

export async function migrateBroker(pool){
  await transaction(pool,async c=>{
    await c.query(`SELECT pg_advisory_xact_lock(78343201)`);
    await c.query(`CREATE TABLE IF NOT EXISTS rf_merge_intent(
      w text NOT NULL,p text NOT NULL,id text NOT NULL,revision int NOT NULL DEFAULT 1,
      state text NOT NULL,repo text NOT NULL,pr int NOT NULL,target jsonb NOT NULL,
      worker text NOT NULL,approver text NOT NULL,stamp text NOT NULL,
      send_at timestamptz,writer jsonb,outcome jsonb,claimed_at timestamptz,
      PRIMARY KEY(w,p,id),CHECK(state IN ('authorized','dispatching','reconciling','merged','failed','invalidated')));
      ALTER TABLE rf_merge_intent ADD COLUMN IF NOT EXISTS authority_digest text;
      CREATE UNIQUE INDEX IF NOT EXISTS rf_merge_live ON rf_merge_intent(repo,pr)
        WHERE state IN ('authorized','dispatching','reconciling');
      ALTER TABLE rf_merge_intent ENABLE ROW LEVEL SECURITY;
      ALTER TABLE rf_merge_intent FORCE ROW LEVEL SECURITY;`);
    if(!(await c.query("SELECT 1 FROM pg_policies WHERE schemaname=current_schema() AND tablename='rf_merge_intent' AND policyname='scoped'")).rowCount){
      await c.query("CREATE POLICY scoped ON rf_merge_intent USING (w=current_setting('rf.workspace',true) AND p=current_setting('rf.project',true))");
    }
  });
}
const identifier=s=>typeof s==='string'&&/^[A-Za-z0-9][\w-]{0,95}$/.test(s);
const key=k=>[k.workspaceId,k.projectId,k.id];
function record(r){return r&&{id:r.id,workspaceId:r.w,projectId:r.p,state:r.state,revision:r.revision,target:r.target,workerPrincipalId:r.worker,approverId:r.approver,stamp:r.stamp,writer:r.writer,authorityDigest:r.authority_digest,outcome:r.outcome};}
export function createIntentStore(pool,{authorizeLocked,publishLocked,settleLocked}){
  if(typeof authorizeLocked!=='function'||typeof publishLocked!=='function')throw TypeError('Trusted authorization and event transactions required');
  const scoped=(k,fn)=>transaction(pool,async c=>{
    if(!key(k).every(identifier))fail(400,'invalid_intent_key');
    await c.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)",key(k).slice(0,2));
    return fn(c);
  });
  const read=async(c,k,lock=true)=> (await c.query(`SELECT *,clock_timestamp() < (target->>'expiresAt')::timestamptz AS live FROM rf_merge_intent WHERE w=$1 AND p=$2 AND id=$3 ${lock?'FOR UPDATE':''}`,key(k))).rows[0];
  // Callback locks the independently trusted approval/role/review/policy rows, checks their generations,
  // validates writer mapping, and keeps locks until commit. Failure or uncertainty denies sending.
  const emit=async(c,r)=>{await publishLocked(c,record(r));return record(r);};
  return Object.freeze({
    async register(input){
      if(!schemas.MergeTuple(input.target)||![input.workerPrincipalId,input.approverId,input.stamp].every(identifier))fail(422,'invalid_intent');
      const k={...input,id:randomUUID()};return scoped(k,async c=>{
        if(await authorizeLocked(c,k,'register')!==true)fail(403,'intent_not_authorized');
        try{const r=(await c.query(`INSERT INTO rf_merge_intent(w,p,id,state,repo,pr,target,worker,approver,stamp)
          SELECT $1,$2,$3,'authorized',$4,$5,$6,$7,$8,$9 WHERE clock_timestamp()<$10::timestamptz RETURNING *`,[...key(k),input.target.repositoryId,input.target.pullNumber,input.target,input.workerPrincipalId,input.approverId,input.stamp,input.target.expiresAt])).rows[0];
          if(!r)fail(409,'intent_expired');return emit(c,r);
        }catch(e){if(e.code==='23505')fail(409,'target_unavailable');throw e;}
      });
    },
    claim(k){return scoped(k,async c=>{
      const r=(await c.query("UPDATE rf_merge_intent SET state='dispatching',revision=revision+1,claimed_at=clock_timestamp() WHERE w=$1 AND p=$2 AND id=$3 AND revision=$4 AND state='authorized' RETURNING *",[...key(k),k.revision])).rows[0];return r?emit(c,r):null;
    });},
    beginSend(k){return scoped(k,async c=>{
      const r=await read(c,k);if(!r||!r.live||r.stamp!==k.stamp||r.state!=='dispatching'||r.revision!==k.revision||r.send_at)return false;
      if(await authorizeLocked(c,{...record(r),stamp:r.stamp,writer:k.writer,authorityDigest:k.authorityDigest},'send')!==true)return false;
      const writer=Object.fromEntries(['actorId','appId','installationId'].map(s=>[s,k.writer?.[s]]));
      if(!Object.values(writer).every(s=>typeof s==='string'&&/^[1-9]\d*$/.test(s)))return false;
      const binding={...writer,...Object.fromEntries(['attribution','repositoryId','purpose','revision'].filter(s=>typeof k.writer[s]==='string').map(s=>[s,k.writer[s]]))};
      return (await c.query("UPDATE rf_merge_intent SET send_at=clock_timestamp(),writer=$4,authority_digest=$5 WHERE w=$1 AND p=$2 AND id=$3 AND clock_timestamp()<(target->>'expiresAt')::timestamptz",[...key(k),binding,k.authorityDigest??null])).rowCount===1;
    });},
    finish(k,outcome){return scoped(k,async c=>{
      const r=await read(c,k);if(!r||r.revision!==k.revision||!['dispatching','reconciling'].includes(r.state))return null;
      if(!['merged','failed','invalidated','reconciling'].includes(outcome.state))fail(422,'invalid_outcome');
      // A callback may already have transmitted. If the approval changed, even
      // a late direct success cannot release the reservation as authorized.
      if(r.send_at&&r.state==='dispatching'&&outcome.state!=='reconciling'&&settleLocked&&!(await settleLocked(c,record(r))))
        outcome={state:'reconciling',reason:'authority_changed_after_marker'};
      if(outcome.state==='merged'&&(!r.send_at||!/^[0-9a-f]{40}$/.test(outcome.mergeSha)||outcome.source!==(r.state==='reconciling'?'correlated_receipt':'direct_response')))fail(409,'receipt_required');
      if(r.state==='reconciling'&&!['reconciling','merged'].includes(outcome.state))fail(409,'outcome_uncertain');
      if(r.send_at&&['failed','invalidated'].includes(outcome.state)&&!(outcome.state==='invalidated'&&outcome.reason==='head_changed_at_provider'))fail(409,'outcome_uncertain');
      if(r.state===outcome.state&&r.outcome&&canonical(r.outcome)===canonical(outcome))return record(r);
      const next=(await c.query('UPDATE rf_merge_intent SET revision=revision+1,state=$4,outcome=$5 WHERE w=$1 AND p=$2 AND id=$3 RETURNING *',[...key(k),outcome.state,outcome])).rows[0];return emit(c,next);
    });},
    getReconciling(k){return scoped(k,async c=>{const r=await read(c,k,false);return r?.state==='reconciling'?record(r):null;});},
    invalidate(k){return scoped(k,async c=>{
      const r=await read(c,k);if(!r||r.revision!==k.revision||!['authorized','dispatching'].includes(r.state))return null;
      // A committed marker cannot prove whether GitHub received a request. Fence the worker,
      // never re-arm its intent, and keep the PR reservation until positively reconciled.
      const next=(await c.query('UPDATE rf_merge_intent SET revision=revision+1,state=$4,outcome=$5 WHERE w=$1 AND p=$2 AND id=$3 RETURNING *',[...key(k),r.send_at?'reconciling':'invalidated',{reason:r.send_at?'marker_present':'worker_fenced'}])).rows[0];return emit(c,next);
    });}
  });
}
