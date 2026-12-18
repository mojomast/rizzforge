import http from 'node:http';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {document} from '../../packages/contracts/index.mjs';
import {body,resolve,staticPage,json,workflowInput,rejectWorkflowInput} from './http.mjs';
import {transaction,initStore,runDomain,fail} from './store.mjs';
import {initIdentity,authenticate,handleIdentity} from './identity/index.mjs';
import {discardSpentSetupFile} from './identity/bootstrap.mjs';
import {studio,verifyRelease} from './studio.mjs';
import {board} from './board/index.mjs';
import {work,authorizeWork} from './work.mjs';
import {graph,authorizeGraph} from './graph.mjs';
import {authorizeGraphPlanApply,graphPlanApplyReceipt} from './graph-plan.mjs';
import {mission} from './mission.mjs';
import {resolveDecisionHttp,authorizeDecisionHttp,decisionHttp} from './decisions/index.mjs';
import {resolveWindowHttp,authorizeWindowHttp,windowHttp} from './windows/http.mjs';
import {eventHistory,eventSnapshot,stream} from './events.mjs';
import {handleDraft,authorizeDraft} from './draft-sync.mjs';
import {migrateAuthority} from '../workers/github/authority.mjs';
import {resolvePi,preparePi} from './pi/http.mjs';
import {initPiSettings,piSettings,readPiGoSelection,readPiSettings,readPiSummary} from './pi/settings.mjs';
import {initPiJobs,piJobs,startPiScheduler} from './pi/jobs.mjs';
import {studioAsset} from './contributor/assets.mjs';
import {resolveContributor} from './contributor/http.mjs';
import {readConversation,mutateConversation,authorizeConversation} from './contributor/conversation.mjs';
import {readCanvas,mutateCanvas,authorizeCanvas} from './contributor/canvas.mjs';
import {authorizeCanvasProposal} from './contributor/canvas-proposal.mjs';
import {initChatTurns,startChatScheduler} from './pi/chat-turns.mjs';
import {previewGoPlan} from './pi/go-plan-preview.mjs';
import {initContributorSchema,startContributorIngress} from './transport/contributor.mjs';
import {initOperationsSchema} from './operations/store.mjs';
import {operationsHttp,authorizeOperations} from './operations/http.mjs';
import {hydrationStatus} from './operations/hydration-store.mjs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const port=Number(process.env.PORT||7410);
const origin=new URL(process.env.RIZZFORGE_ORIGIN||`http://127.0.0.1:${port}`).origin;
if(!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin))throw Error('Development profile requires an explicit loopback origin');
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:12,connectionTimeoutMillis:4000});
pool.on('error',()=>console.error('database connection lost'));
const migrations=process.env.MIGRATION_DATABASE_URL ? new pg.Pool({connectionString:process.env.MIGRATION_DATABASE_URL,max:1}) : pool;
await initIdentity(pool,migrations);await initStore(migrations);
await migrateAuthority(migrations);
await initPiSettings(migrations);
await initPiJobs(migrations);
await initChatTurns(migrations);
await initContributorSchema(pool,migrations);
await initOperationsSchema(pool,migrations);
if(migrations!==pool)await migrations.query('GRANT SELECT (w,p,id,revision,state,target,window_id,card_id,receipt_sha) ON rf_merge_intent TO rizzforge');
if(migrations!==pool)await migrations.end();
const stopPi = process.env.RIZZFORGE_PI_WORKER==='socket' ? startPiScheduler(pool) : ()=>{};
// Long-lived advisory leadership must not occupy a request-pool connection.
const schedulerUrl=process.env.DATABASE_URL?new URL(process.env.DATABASE_URL):null;
schedulerUrl?.searchParams.set('application_name','rizzforge_chat_scheduler');
const chatPool=new pg.Pool({connectionString:schedulerUrl?.href,application_name:'rizzforge_chat_scheduler',max:3,connectionTimeoutMillis:4000});
chatPool.on('error',()=>console.error('chat database connection lost'));
const stopChat = startChatScheduler(chatPool);
async function dispatch(c){
  const r=await handleIdentity(c);if(r)return r;
  if(!c.op)fail(404,'not_found');
  c.actor=await authenticate(c);
  if(c.params.projectId&&c.params.projectId!==c.actor.projectId)fail(404,'not_found');
  if(!c.actor.scopes.includes(c.route.scope))fail(403,'scope_required');
  if(workflowInput.has(c.op)&&c.route.input&&!c.route.input(c.body))rejectWorkflowInput(c.route.input.errors[0]);
  preparePi(c);
  authorizeDraft(c);
  if(c.op==='studioSample'&&c.actor.role!=='owner')fail(403,'owner_required');
  if(['studioPropose','studioNote'].includes(c.op)&&(c.actor.actorType!=='human'||!['owner','contributor','director'].includes(c.actor.role)))fail(403,'editor_required');
  if(c.op==='studioPlan'&&!c.actor.scopes.includes('plan:edit'))fail(403,'scope_required');
  if(['studioView','getBriefing','canvasRead','canvasCommand'].includes(c.op))c.actor.projectName=(await c.client.query('SELECT name FROM identity_projects WHERE workspace_id=$1 AND id=$2',[c.actor.workspaceId,c.actor.projectId])).rows[0]?.name;
  const status=c.route.status||200;
  if(c.op==='goPlanPreview')return {status,body:await previewGoPlan(c)};
  if(c.op==='getOpenApi')return {status,body:document};
  if(c.op==='getMe'){const {actorId,actorType,deviceId,workspaceId,scopes}=c.actor;return {status,body:{actorId,actorType,deviceId,workspaceId,scopes,protocolVersion:'1'}};}
  const value=await runDomain(c,async ctx=>{
    if(ctx.op?.startsWith('operations'))return await operationsHttp(ctx);
    if(ctx.op==='conversationRead')return readConversation(ctx);
    if(ctx.op==='conversationAction')return mutateConversation(ctx);
    if(ctx.op==='canvasRead')return readCanvas(ctx);
    if(ctx.op==='canvasCommand')return mutateCanvas(ctx);
    if(ctx.op.startsWith('pi')){
      if(ctx.op==='piCreateJob'&&process.env.RIZZFORGE_PI_WORKER!=='socket')fail(503,'pi_worker_unavailable');
      return await piSettings(ctx)??await piJobs(ctx)??fail(404,'not_found');
    }
    if(ctx.op==='studioView'){
      const view=studio(ctx);view.pi=await readPiSummary(ctx);
      view.capabilities.pi=view.pi.mode==='demo'?'fixture':view.pi.mode;
      view.capabilities.tailcat=process.env.RIZZFORGE_CONTRIBUTOR_LOCAL==='1'?'private contributor profile':'disabled';
      try{view.hydration=await hydrationStatus(ctx.client,ctx.actor.workspaceId,ctx.actor.projectId,{now:ctx.now});}catch{view.hydration={configured:false,populated:false};}
      return view;
    }
    if(ctx.op==='studioPropose'&&(await readPiSettings(ctx,{lock:true})).mode!=='demo')fail(409,'pi_config_changed');
    if(ctx.op==='applyProposal'){
      const proposal=ctx.state.proposals?.[ctx.params.proposalId];
      if(proposal?.kind==='graph_plan')ctx.piGoSelection=await readPiGoSelection(ctx,{lock:true});
      else if(proposal?.changes?.[0]?.type==='set_requirement')ctx.piConfig=await readPiSettings(ctx,{lock:true});
    }
    if(ctx.op==='getMergeIntent'){
      const result=await ctx.client.query('SELECT id,revision,state,target FROM rf_merge_intent WHERE w=$1 AND p=$2 AND id=$3',
        [ctx.actor.workspaceId,ctx.actor.projectId,ctx.params.intentId]);
      return result.rows[0]??fail(404,'not_found');
    }
    verifyRelease(ctx);
    const result=eventSnapshot(ctx)??await decisionHttp(ctx)??await mission(ctx)??await windowHttp(ctx)??await handleDraft(ctx)??await work(ctx)??await graph(ctx)??await studio(ctx)??await board(ctx);
    if(result===undefined)fail(501,'capability_unavailable');
    if(ctx.op==='applyProposal'&&result.kind==='graph_plan')return graphPlanApplyReceipt(result);
    return result;
  },ctx=>{
    authorizeOperations(ctx);
    if(ctx.op==='conversationRead'||ctx.op==='conversationAction')authorizeConversation(ctx);
    if(ctx.op==='canvasRead'||ctx.op==='canvasCommand')authorizeCanvas(ctx,ctx.op==='canvasCommand');
    const change=ctx.op==='applyProposal'&&ctx.state.proposals?.[ctx.params.proposalId]?.changes?.[0];
    if(['propose_edge','add_requirement','graph_operation'].includes(change?.type))authorizeCanvasProposal(ctx);
    authorizeGraphPlanApply(ctx);authorizeWork(ctx);authorizeGraph(ctx);authorizeWindowHttp(ctx);authorizeDecisionHttp(ctx);});
    if(value&&value.__operationsResponse)return value;
    return {status,body:value};
}
async function serve(req,res,{origin:requestOrigin=origin}={}){
  const requestId=randomUUID();
  let workflowFields=false;
  try{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if(req.headers.host!==new URL(requestOrigin).host)fail(403,'host_mismatch');
    if(req.headers.origin&&req.headers.origin!==requestOrigin)fail(403,'origin_mismatch');
    if(!req.url.startsWith('/')||req.url.startsWith('//'))fail(400,'invalid_url');
    const url=new URL(req.url,requestOrigin),path=url.pathname;
    if(req.method==='GET'&&['/livez','/healthz','/readyz'].includes(path)){if(path==='/readyz')await pool.query('SELECT 1');return json(res,200,{ok:true});}
    if(await studioAsset(req,res,path)||await staticPage(req,res,path))return;
    const matched=resolveContributor(req,url)??resolvePi(req,url)??resolveDecisionHttp(req,url)??resolveWindowHttp(req,url)??resolve(req,url),payload=await body(req);
    workflowFields=workflowInput.has(matched.op);
    if(!workflowFields&&matched.route.input&&!matched.route.input(payload))fail(422,'invalid_input');
    const ctx={...matched,method:req.method,path,body:payload,req,origin:requestOrigin,pool,requestId};
    if(ctx.op==='streamEvents')return await stream(ctx,res);
    const reply=await transaction(pool,async client=>{
      const r=await dispatch({...ctx,client});
      if(r.status<400&&matched.route.output&&!matched.route.output(r.body))throw Error('Response violates contract');return r;
    });
    if(reply.__operationsResponse){
      const headers={'Cache-Control':'no-store',...reply.headers};
      res.writeHead(reply.status,headers);
      if(reply.status===304||reply.raw==null)res.end();else res.end(reply.raw);
      return;
    }
    if(reply.status>=400){
      const code=reply.body?.code||'request_denied';
      return json(res,reply.status,{type:'about:blank',title:http.STATUS_CODES[reply.status],status:reply.status,code,requestId},{...reply.headers,'Content-Type':'application/problem+json'});
    }
    if(ctx.op==='getEventSnapshot')res.setHeader('Rizzforge-Event-History',eventHistory);
    if(ctx.method==='POST' && ctx.path==='/internal/setup' && reply.status===201)await discardSpentSetupFile();
    json(res,reply.status,reply.body,reply.headers);
  }catch(e){
    const status=Number.isInteger(e.status)&&e.status>=400&&e.status<600?e.status:500;
    const code=status!==500&&/^[A-Za-z][A-Za-z0-9_-]{0,95}$/.test(e.code)?e.code:'service_error';
    if(status===500)console.error(`request ${requestId}: internal error`);
    const fields=workflowFields&&status===422&&e.fields?.length?e.fields:undefined;
    if(!res.headersSent)json(res,status,{type:'about:blank',title:http.STATUS_CODES[status]||'Error',status,code,requestId,...(fields&&{fields})},{'Content-Type':'application/problem+json'});else res.end();
  }
}
const ingress=process.env.RIZZFORGE_CONTRIBUTOR_LOCAL==='1'?await startContributorIngress({pool,dispatch:serve,configFile:process.env.RIZZFORGE_CONTRIBUTOR_CONFIG}):null;
// Optional read-only operations synchronization worker (separate process; GET-only GitHub client).
const operationsWorker={child:null,respawn:null,stopping:false};
function startOperationsWorker(){
  if(process.env.RIZZFORGE_OPERATIONS_SYNC!=='1'||operationsWorker.stopping||operationsWorker.child)return;
  const script=fileURLToPath(new URL('../workers/operations/sync.mjs',import.meta.url));
  const args=[script];
  if(process.env.RIZZFORGE_OPERATIONS_CONFIG)args.push('--config',process.env.RIZZFORGE_OPERATIONS_CONFIG);
  if(process.env.RIZZFORGE_OPERATIONS_INTERVAL_MS)args.push('--interval-ms',process.env.RIZZFORGE_OPERATIONS_INTERVAL_MS);
  if(process.env.RIZZFORGE_PROJECT_ID)args.push('--project',process.env.RIZZFORGE_PROJECT_ID);
  const child=spawn(process.execPath,args,{env:process.env,stdio:['ignore','inherit','inherit']});
  operationsWorker.child=child;
  child.once('exit',()=>{
    if(operationsWorker.child===child)operationsWorker.child=null;
    if(!operationsWorker.stopping){
      operationsWorker.respawn=setTimeout(()=>{operationsWorker.respawn=null;startOperationsWorker();},5000);
      operationsWorker.respawn.unref?.();
    }
  });
  child.once('error',()=>{});
}
startOperationsWorker();
const server=http.createServer((req,res)=>serve(req,res));
server.requestTimeout=15000;server.headersTimeout=10000;
server.listen(port,process.env.RIZZFORGE_BIND||'127.0.0.1',()=>console.log(`rizzforge ready: ${origin}/setup\nFirst setup only: retrieve the credential in a private terminal with docker exec rizzforge cat /data/setup-token`));
for(const sig of ['SIGTERM','SIGINT'])process.once(sig,()=>{
  operationsWorker.stopping=true;
  if(operationsWorker.respawn)clearTimeout(operationsWorker.respawn);
  operationsWorker.child?.kill('SIGTERM');
  stopChat();void chatPool.end();stopPi();ingress?.close();ingress?.closeAllConnections();server.closeAllConnections();server.close(()=>pool.end());
});
