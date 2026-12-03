import { randomUUID, createHash } from 'node:crypto';
import { canonical, schemas } from '../../packages/contracts/index.mjs';
import { authorizeBoard } from './board/index.mjs';

export const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
export const fail = (status,code) => { throw Object.assign(new Error(code),{status,code}); };
export async function transaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout='8s'; SET LOCAL lock_timeout='5s'");
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) { await client.query('ROLLBACK'); throw err; }
  finally { client.release(); }
}
const tables = ['rf_project','rf_event','rf_receipt'];
export async function initStore(pool) {
  await transaction(pool, async c=>{
    await c.query('SELECT pg_advisory_xact_lock(78343200)');
    await c.query(`CREATE TABLE IF NOT EXISTS rf_schema(version int PRIMARY KEY);
      INSERT INTO rf_schema VALUES(1) ON CONFLICT DO NOTHING;`);
    if ((await c.query('SELECT max(version) AS v FROM rf_schema')).rows[0].v!==1) throw Error('Unsupported project schema');
    await c.query(`CREATE TABLE IF NOT EXISTS rf_project(w text NOT NULL,p text NOT NULL,value jsonb NOT NULL DEFAULT '{}',seq bigint NOT NULL DEFAULT 0,PRIMARY KEY(w,p));
      CREATE TABLE IF NOT EXISTS rf_event(w text NOT NULL,p text NOT NULL,seq bigint NOT NULL,value jsonb NOT NULL,PRIMARY KEY(w,p,seq),FOREIGN KEY(w,p) REFERENCES rf_project);
      CREATE TABLE IF NOT EXISTS rf_receipt(w text NOT NULL,p text NOT NULL,actor text NOT NULL,target text NOT NULL,k text NOT NULL,digest text NOT NULL,result jsonb NOT NULL,expires timestamptz NOT NULL,PRIMARY KEY(w,p,actor,target,k),FOREIGN KEY(w,p) REFERENCES rf_project)`);
    for(const t of tables){
      await c.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
      const exists = (await c.query('SELECT 1 FROM pg_policies WHERE schemaname=current_schema() AND tablename=$1 AND policyname=$2',[t,'project_scope'])).rowCount;
      if(!exists) await c.query(`CREATE POLICY project_scope ON ${t} USING(w=current_setting('rf.workspace',true) AND p=current_setting('rf.project',true))`);
    }
    if(process.env.MIGRATION_DATABASE_URL)await c.query(`GRANT SELECT,INSERT,UPDATE ON rf_project TO rizzforge; GRANT SELECT,INSERT,DELETE ON rf_receipt,rf_event TO rizzforge`);
  });
}
export async function scope(ctx) {
  const {workspaceId:w,projectId:p} = ctx.actor;
  if (!p || !w || (ctx.params.projectId && p!==ctx.params.projectId)) fail(404,'not_found');
  await ctx.client.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)",[w,p]);
  return [w,p];
}
export async function runDomain(ctx, handler, authorize=()=>{}) {
  const key=await scope(ctx), {client,method,req,actor,path}=ctx;
  await client.query('INSERT INTO rf_project(w,p) VALUES($1,$2) ON CONFLICT DO NOTHING',key);
  const writing=method==='POST';
  // Handover reads worker rows after the project watermark. Transition commits
  // also update this project row, so a shared lock gives both reads one cut.
  const lock=writing?'FOR UPDATE':ctx.op==='windowHandover'?'FOR SHARE':'';
  const row=(await client.query(`SELECT value,seq FROM rf_project WHERE w=$1 AND p=$2 ${lock}`,key)).rows[0];
  authorizeBoard({...ctx,state:row.value});
  authorize({...ctx,state:row.value});
  ctx.now=Number((await client.query('SELECT extract(epoch FROM clock_timestamp())*1000 AS ms')).rows[0].ms);
  const receipt=[...key,actor.actorId,path,req.headers['idempotency-key']];
  const hash=writing?digest(ctx.body):null;
  if(writing){
    const r=(await client.query('SELECT digest,result FROM rf_receipt WHERE w=$1 AND p=$2 AND actor=$3 AND target=$4 AND k=$5 AND expires>now()',receipt)).rows[0];
    if(r){if(r.digest!==hash) fail(409,'idempotency_conflict');return r.result;}
  }
  let seq=BigInt(row.seq);
  const events=[];
  ctx.state=row.value;ctx.watermark=String(seq);
  ctx.emit=(type,subjectId,subjectRevision)=>{
    const event={schemaVersion:1,eventId:randomUUID(),workspaceId:key[0],projectId:key[1],sequence:String(++seq),type,occurredAt:new Date(ctx.now).toISOString(),actorId:actor.actorId,subjectId,subjectRevision,correlationId:ctx.requestId};
    if(!writing||!schemas.ProjectEvent(event)) throw Error('Internal event violates contract');events.push(event);
  };
  const result=await handler(ctx);
  if(writing){
    if(Buffer.byteLength(JSON.stringify(ctx.state))>8_000_000) fail(422,'project_capacity');
    await client.query('UPDATE rf_project SET value=$3,seq=$4 WHERE w=$1 AND p=$2',[...key,ctx.state,String(seq)]);
    for(const e of events) await client.query('INSERT INTO rf_event VALUES($1,$2,$3,$4)',[...key,e.sequence,e]);
    await client.query('DELETE FROM rf_event WHERE w=$1 AND p=$2 AND seq<=$3',[...key,String(seq-1000n)]);
    await client.query('DELETE FROM rf_receipt WHERE w=$1 AND p=$2 AND expires<=now()',key);
    await client.query("INSERT INTO rf_receipt VALUES($1,$2,$3,$4,$5,$6,$7,now()+interval '24 hours')",[...receipt,hash,result]);
  }
  return result;
}
