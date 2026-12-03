import {randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {body,json,resolve,staticPage} from '../../apps/api/http.mjs';
import {authenticate,handleIdentity} from '../../apps/api/identity/index.mjs';
import {runDomain,transaction,fail} from '../../apps/api/store.mjs';
import {studio} from '../../apps/api/studio.mjs';

export const authenticatedFixture = (pool,requireContributorActor) => async (req,res,{origin}) => {
  if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) fail(403,'origin_mismatch');
  const url = new URL(req.url,origin);
  if (await staticPage(req,res,url.pathname)) return;
  const match = resolve(req,url);
  const ctx = {...match,requestId:randomUUID(),origin,method:req.method,path:url.pathname,req,body:await body(req)};
  const authorized = async client => requireContributorActor({...ctx,client},await authenticate({...ctx,client}));
  if (match.op === 'streamEvents') {
    const abort = new AbortController();res.once('close',()=>abort.abort());
    while (!abort.signal.aborted) {
      await transaction(pool,authorized);
      if (!res.headersSent) res.writeHead(200,{'Content-Type':'text/event-stream','Rizzforge-Event-History':'10000000-0000-4000-8000-000000000001'});
      if (!res.write(': heartbeat\n\n')) return res.end();
      await sleep(200,undefined,{signal:abort.signal}).catch(()=>{});
    }
    return;
  }
  const reply = await transaction(pool,async client=>{
    const actor = await authorized(client);
    const identity = await handleIdentity({...ctx,client});
    if (identity) return identity;
    if (ctx.op !== 'studioNote' || actor.role !== 'contributor') fail(404,'not_found');
    return {status:201,body:await runDomain({...ctx,client,actor},studio)};
  });
  return json(res,reply.status,reply.body,reply.headers);
};
