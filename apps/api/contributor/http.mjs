import {fail} from '../store.mjs';

const suffixes={'conversation':['GET','conversationRead'],'conversation/action':['POST','conversationAction'],'conversation/plan-preview':['POST','goPlanPreview'],'canvas':['GET','canvasRead'],'canvas/command':['POST','canvasCommand']};
export function resolveContributor(req,url){
  const m=/^\/internal\/projects\/([A-Za-z0-9][A-Za-z0-9_-]{0,95})\/(conversation(?:\/(?:action|plan-preview))?|canvas(?:\/command)?)$/.exec(url.pathname);
  if(!m)return;
  if(url.search)fail(400,'invalid_query');
  const [method,op]=suffixes[m[2]];if(req.method!==method)fail(405,'method_not_allowed');
  return {params:{projectId:m[1]},op,route:{scope:'workspace:read',status:200}};
}
