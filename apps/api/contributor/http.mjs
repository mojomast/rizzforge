import {fail} from '../store.mjs';

const suffixes={'conversation':['GET','conversationRead'],'conversation/action':['POST','conversationAction'],'canvas':['GET','canvasRead'],'canvas/command':['POST','canvasCommand']};
export function resolveContributor(req,url){
  const m=/^\/internal\/projects\/([A-Za-z0-9][A-Za-z0-9_-]{0,95})\/(conversation(?:\/action)?|canvas(?:\/command)?)$/.exec(url.pathname);
  if(!m)return;
  if(url.search)fail(400,'invalid_query');
  const [method,op]=suffixes[m[2]];if(req.method!==method)fail(405,'method_not_allowed');
  return {params:{projectId:m[1]},op,route:{scope:'workspace:read',status:200}};
}
export function authorizeContributor(ctx){
  if(!Object.values(suffixes).some(s=>s[1]===ctx.op))return;
  if(ctx.actor.actorType!=='human')fail(403,'human_session_required');
  if(ctx.method==='GET')return;
  if(!['owner','director','contributor'].includes(ctx.actor.role))fail(403,'contributor_required');
  const facilitator=ctx.op==='canvasCommand'?['promote','proposeEdge','proposeGraph'].includes(ctx.body?.command?.kind):!['post','ask','answer','cancel'].includes(ctx.body?.kind);
  if(facilitator&&!['owner','director'].includes(ctx.actor.role))fail(403,'facilitator_required');
}
