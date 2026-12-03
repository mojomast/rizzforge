import {pathToFileURL} from 'node:url';
import pg from 'pg';
import {createMergeBroker} from '../../api/github/index.mjs';
import {transaction} from '../../api/store.mjs';
import {migrateAuthority,workerHooks} from './authority.mjs';
import {createIntentStore} from './store.mjs';

// The worker consumes references to existing private records, never caller
// claims about roles, checks, rules or reviewer identity. The executable below
// only fences a named attempt. No ambient GitHub credentials or live sender.
export function createWorker(pool,provider){
  const hooks=workerHooks(pool),store=createIntentStore(pool,hooks);
  const broker=createMergeBroker({store,provider,loadGate:hooks.loadGate});
  return Object.freeze({
    // Bounded owner-initiated recovery after worker loss, scoped to one project.
    // Candidates are observations, not leases. invalidate() rechecks the state
    // and revision under lock and treats any committed marker as uncertain.
    async recover({workspaceId,projectId}){
      const keys=await transaction(pool,async c=>{
        await c.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)",[workspaceId,projectId]);
        return (await c.query(`SELECT id,revision FROM rf_merge_intent WHERE w=$1 AND p=$2 AND state='dispatching'
          AND claimed_at < clock_timestamp()-interval '2 minutes' ORDER BY claimed_at,id LIMIT 32`,[workspaceId,projectId])).rows;
      });
      const changed=[];
      for(const key of keys){const r=await store.invalidate({workspaceId,projectId,...key});if(r)changed.push({id:r.id,revision:r.revision,state:r.state});}
      return changed;
    },
    async register({workspaceId,projectId,stamp}){
      const input=await transaction(pool,async c=>{
        await c.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)",[workspaceId,projectId]);
        return (await c.query(`SELECT a.target,a.approver AS "approverId",g.worker AS "workerPrincipalId"
          FROM rf_merge_approval a JOIN rf_merge_policy g ON (g.w,g.p,g.repo,g.ref)=(a.w,a.p,a.target->>'repositoryId',a.target->>'targetRef')
          WHERE a.w=$1 AND a.p=$2 AND a.stamp=$3`,[workspaceId,projectId,stamp])).rows[0];
      });
      if(!input)return null;
      return store.register({workspaceId,projectId,stamp,...input});
    },
    fence:store.invalidate,dispatch:broker.dispatch,reconcile:broker.reconcile,
  });
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [verb,workspaceId,projectId,id,rev,...extra]=process.argv.slice(2);
  const valid=s=>typeof s==='string'&&/^[A-Za-z0-9][\w-]{0,95}$/.test(s);
  const recovery=verb==='recover'&&id===undefined&&rev===undefined;
  if(![workspaceId,projectId].every(valid)||extra.length||!(recovery||(verb==='fence'&&valid(id)&&/^\d{1,9}$/.test(rev)&&Number(rev)>0))){
    console.error('Usage: worker.mjs recover WORKSPACE PROJECT | fence WORKSPACE PROJECT INTENT EXPECTED_REVISION');process.exitCode=2;
  }else{
    const pool=new pg.Pool({connectionString:'postgresql://rizzforge_admin@localhost/rizzforge?host=%2Frun%2Frizzforge-pg',max:1});
    try{
      await migrateAuthority(pool);
      const offline=async()=>{throw Error('offline');};
      const worker=createWorker(pool,{poll:offline,merge:offline});
      if(recovery)console.log(JSON.stringify(await worker.recover({workspaceId,projectId})));
      else{const result=await worker.fence({workspaceId,projectId,id,revision:Number(rev)});
        if(!result)process.exitCode=4;else console.log(result.state);}
    }catch{console.error('Worker recovery unavailable');process.exitCode=1;}finally{await pool.end();}
  }
}
