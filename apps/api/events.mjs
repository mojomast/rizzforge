import {transaction,scope,fail} from './store.mjs';
import {authenticate} from './identity/index.mjs';
import {board} from './board/index.mjs';
import {randomUUID} from 'node:crypto';

// This single-process preview invalidates bound cursors on every boot. Unlike
// a DB-only UUID the incarnation cannot silently roll back with a data volume.
export const eventHistory=randomUUID();
export function checkEventHistory(req){
  const expected=req.headers['rizzforge-event-history'];
  if(expected!==undefined&&expected!==eventHistory)fail(410,'resync_required');
}

// runDomain supplied state and seq from the same project-row version. Reuse
// getCard so lease expiry and blocker visibility match ordinary reads.
export function eventSnapshot(ctx){
  if(ctx.op!=='getEventSnapshot')return;
  checkEventHistory(ctx.req);
  const {actor,state,watermark:sequence}=ctx;
  const cards=Object.keys(state.board?.cards??{}).sort().map(cardId=>board({...ctx,op:'getCard',params:{...ctx.params,cardId}}));
  const decisions=Object.keys(state.board?.decisions??{}).sort().map(id=>state.board.decisions[id].view);
  return {workspaceId:actor.workspaceId,projectId:actor.projectId,sequence,cards,decisions};
}
export async function stream(ctx,res){
  const raw=ctx.req.headers['last-event-id']||'0';
  if(!/^\d{1,19}$/.test(raw)||BigInt(raw)>9223372036854775807n)fail(400,'invalid_cursor');
  let after=BigInt(raw),closed=false;res.on('close',()=>{closed=true;});
  // Re-check credential, device and project grant on every send cycle. No unbounded producer queue.
  while(!closed){
    try{
      await transaction(ctx.pool,async client=>{
        const c={...ctx,client};c.actor=await authenticate(c);if(!c.actor.scopes.includes('workspace:read'))fail(403,'scope_required');
        const key=await scope(c);
        checkEventHistory(ctx.req);
        const seq=BigInt((await client.query('SELECT seq FROM rf_project WHERE w=$1 AND p=$2 FOR SHARE',key)).rows[0]?.seq||0);
        if(after>seq||after<seq-1000n)fail(410,'resync_required');
        const rows=(await client.query('SELECT value FROM rf_event WHERE w=$1 AND p=$2 AND seq>$3 ORDER BY seq LIMIT 64',[...key,String(after)])).rows;
        if(!res.headersSent)res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive','Rizzforge-Event-History':eventHistory});
        for(const {value:e} of rows){if(!res.write(`id: ${e.sequence}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)){res.end();closed=true;break;}after=BigInt(e.sequence);}
        if(!rows.length&&!res.write(': heartbeat\n\n')){res.end();closed=true;}
      });
    }catch(err){if(res.headersSent){res.end();return;}throw err;}
    if(!closed)await new Promise(r=>setTimeout(r,700));
  }
}
