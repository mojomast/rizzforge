const id = '[A-Za-z0-9][A-Za-z0-9_-]{0,95}';
const project = new RegExp(`^/(api/v1|internal)/projects/(${id})/(.+)$`);
const confirm = new RegExp(`^/enroll/v1/attempts/(${id})/confirm$`);
const assets = new Set(['/','/app.js','/style.css']);
const studioAsset = /^\/studio-ui\/(?:[A-Za-z0-9_-]+\/){0,5}[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(?:js|css|woff2?|ttf|wasm|png|svg|txt)$/;
const apiRead = new Set(['/api/v1/me','/api/v1/openapi.json','/api/v1/projects']);
const read = new Set(['briefing?kind=project','event-snapshot','events']);
const studioRead = new Set(['view','conversation','canvas','mission']);
const studioWrite = new Set(['notes','conversation/action','canvas/command']);
export function contributorRoute(mode, kind, method, rawTarget, projectId) {
  if (mode === 'enroll') {
    if (method === 'GET' && rawTarget === '/enroll/v1/protocol') return {type:'discovery'};
    if (method === 'POST' && rawTarget === '/enroll/v1/attempts') return {type:'start'};
    const matched = method === 'POST' && confirm.exec(rawTarget);
    if (matched) return {type:'confirm',attemptId:matched[1]};
    return null;
  }
  if (mode !== 'work') return null;
  if (method === 'GET' && rawTarget === '/_net/admission') return {type:'admission'};
  if (kind !== 'human' && kind !== 'agent') return null;
  if (method === 'POST' && rawTarget === '/_net/credential') return {type:'credential'};
  if (kind === 'human' && method === 'GET' && (assets.has(rawTarget) || studioAsset.test(rawTarget))) return {type:'asset'};
  if (method === 'GET' && (apiRead.has(rawTarget) || (kind === 'human' && rawTarget === '/internal/session'))) return {type:'application'};
  const matched = project.exec(rawTarget);
  if (!matched || matched[2] !== projectId) return null;
  const [,base,,suffix] = matched;
  if (base === 'api/v1' && method === 'GET' && read.has(suffix)) return {type:'application',events:suffix === 'events'};
  if (base === 'internal' && kind === 'human' && ((method === 'GET' && studioRead.has(suffix)) || (method === 'POST' && studioWrite.has(suffix)))) return {type:'application'};
  return null;
}
