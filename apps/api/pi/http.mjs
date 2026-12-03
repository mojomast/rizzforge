import {fail} from '../store.mjs';

const base = /^\/internal\/projects\/([A-Za-z0-9][A-Za-z0-9_-]{0,95})\/pi\/(.+)$/;
const id = '([A-Za-z0-9][A-Za-z0-9_-]{0,95})';
const endpoints = [
  ['GET', /^settings$/, 'piGetSettings'], ['POST', /^profiles$/, 'piSaveProfile'],
  ['POST', new RegExp(`^profiles/${id}/check$`), 'piCheckProfile', 'profileId'],
  ['POST', /^selection$/, 'piSelect'], ['GET', /^invocations$/, 'piListJobs'],
  ['POST', /^invocations$/, 'piCreateJob'], ['GET', new RegExp(`^invocations/${id}$`), 'piGetJob', 'invocationId'],
  ['POST', new RegExp(`^invocations/${id}/cancel$`), 'piCancelJob', 'invocationId'],
];
export function resolvePi(req,url) {
  const root=base.exec(url.pathname); if(!root)return;
  if(url.search)fail(400,'invalid_query');
  let known=false;
  for(const [verb,re,op,key] of endpoints){
    const match=re.exec(root[2]); if(!match)continue;
    known=true; if(req.method!==verb)continue;
    return {op,params:{projectId:root[1],...(key&&{[key]:match[1]})},route:{scope:'workspace:read',status:op==='piCreateJob'?202:200}};
  }
  fail(known?405:404,known?'method_not_allowed':'not_found');
}

// Called after authentication but before the general-purpose receipt machinery.
// A replay of the same logical replacement returns the committed pointer; it
// never replaces that pointer with a different value on a lost-response retry.
export function preparePi(ctx){
  if(!endpoints.some(e=>e[2]===ctx.op))return;
  if(ctx.actor.actorType!=='human'||ctx.actor.role!=='owner')fail(403,'owner_required');
  if(ctx.op==='piSaveProfile'&&ctx.body?.credential?.action==='replace'){
    const input=ctx.body.credential;
    if(Object.keys(input).length!==2 || typeof input.value!=='string'|| !input.value.trim() ||
      Buffer.byteLength(input.value)>4096 || /[\u0000-\u001f\u007f]/u.test(input.value))fail(422,'invalid_fields');
    ctx.piCredentialValue=input.value;
    delete input.value;
  }
}

export function piSummary(settings){
  const profile=settings.profiles.find(p=>p.id===settings.activeProfileId);
  return {mode:settings.mode,revision:settings.revision,providerId:profile?.providerId??null,modelId:profile?.modelId??null};
}
