import {randomUUID} from 'node:crypto';
import {fail} from './store.mjs';
import {authorizeCardRetirement,board,pendingReview,retireSupersededCard} from './board/index.mjs';
import {audit} from './identity/common.mjs';
const eqKeys=(b,names)=>b&&typeof b==='object'&&Object.keys(b).sort().join(',')===names.sort().join(',');
export function authorizeWork(c){
  const {state:s,actor:a,op,params}=c;
  if(op==='checkpoint'){
    if(!a.scopes.includes('card:claim'))fail(403,'scope_required');
    const card=s.board?.cards?.[params.cardId],attempt=s.board?.attempts?.[card?.view?.activeAttemptId];
    if(!card?.view)fail(404,'not_found');if(!attempt||attempt.actorId!==a.actorId)fail(403,'attempt_required');
  }
  if(op==='assignReview'&&(a.role!=='owner'||a.actorType!=='human'))fail(403,'owner_required');
  if(op==='retireCard')authorizeCardRetirement(c);
}
export async function work(c){
  const {op,state:s,actor:a,body:b,params,emit}=c;
  if(op==='reviewProjection')return pendingReview(c);
  if (op === 'retireCard') {
    if (!eqKeys(b, ['expectedRevision', 'reason']) || !Number.isSafeInteger(b.expectedRevision) ||
        b.expectedRevision < 1 || typeof b.reason !== 'string' || !b.reason.trim() ||
        b.reason.length > 2000 || b.reason.includes('\0')) {
      fail(422, 'invalid_retirement');
    }
    const retired = retireSupersededCard(c);
    await audit(c.client, a.workspaceId, a.actorId, 'card.reservation_retired', retired.id);
    return retired;
  }
  if(op==='checkpoint'){
    authorizeWork(c);
    if(!eqKeys(b,['attemptId','fence','text','expectedRevision'])||typeof b.text!=='string'||!b.text.trim()||b.text.length>12000)fail(422,'invalid_checkpoint');
    const card=s.board.cards[params.cardId],attempt=s.board.attempts[card.view.activeAttemptId];
    if(card.view.revision!==b.expectedRevision||attempt.status!=='active'||attempt.expiresAt<=c.now||attempt.id!==b.attemptId||attempt.fence!==b.fence)fail(409,'stale_lease');
    const id=randomUUID();s.checkpoints??={};s.checkpoints[id]={id,type:'checkpoint',title:'Work checkpoint',revision:1,provenanceIds:[],content:{cardId:params.cardId,attemptId:attempt.id,fence:attempt.fence,text:b.text,actorId:a.actorId}};
    emit('card.changed',params.cardId,card.view.revision);return {checkpointId:id};
  }
  if(op==='assignReview'){
    authorizeWork(c);board({...c,op:'getCard'});
    if(!eqKeys(b,['reviewerId'])||typeof b.reviewerId!=='string')fail(422,'invalid_reviewer');
    const rows=await c.client.query("SELECT 1 FROM identity_actors a JOIN identity_devices d ON d.workspace_id=a.workspace_id AND d.actor_id=a.id WHERE a.workspace_id=$1 AND a.project_id=$2 AND a.id=$3 AND a.actor_type='human' AND a.role IN ('owner','director','reviewer') AND a.revoked_at IS NULL AND d.activated_at IS NOT NULL AND d.revoked_at IS NULL FOR SHARE OF a,d",[a.workspaceId,a.projectId,b.reviewerId]);
    if(!rows.rowCount)fail(404,'not_found');s.reviewAssignments??={};s.reviewAssignments[params.cardId]=[b.reviewerId];
    emit('card.changed',params.cardId,s.board.cards[params.cardId].view.revision);return {assigned:true};
  }
}
