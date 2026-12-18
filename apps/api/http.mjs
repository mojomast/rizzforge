import {readFile} from 'node:fs/promises';
import {routes} from '../../packages/contracts/index.mjs';
import {fail} from './store.mjs';
function resolveOperationsRoute(req,url){
  const project='([A-Za-z0-9][A-Za-z0-9_-]{0,95})';
  const base=`/internal/projects/${project}/operations`;
  const patterns=[
    [new RegExp(`^${base}/snapshot$`),'GET','operationsSnapshot',()=>({}),true],
    [new RegExp(`^${base}/overview$`),'GET','operationsOverview',()=>({}),true],
    [new RegExp(`^${base}/agents$`),'GET','operationsAgents',()=>({}),true],
    [new RegExp(`^${base}/timeline$`),'GET','operationsTimeline',()=>({}),true],
    [new RegExp(`^${base}/findings$`),'GET','operationsFindings',()=>({}),true],
    [new RegExp(`^${base}/verifications$`),'GET','operationsVerifications',()=>({}),true],
    [new RegExp(`^${base}/releases$`),'GET','operationsReleases',()=>({}),true],
    [new RegExp(`^${base}/graph$`),'GET','operationsGraph',()=>({}),true],
    [new RegExp(`^${base}/decisions$`),'GET','operationsDecisions',()=>({}),true],
    [new RegExp(`^${base}/agent-binding$`),'GET','operationsAgentBindingSelf',()=>({}),false],
    [new RegExp(`^${base}/agent-bindings$`),'GET','operationsAgentBindings',()=>({}),false],
    [new RegExp(`^${base}/agent-bindings$`),'POST','operationsAgentBindingAssign',()=>({}),false],
    [new RegExp(`^${base}/agent-bindings/([A-Za-z0-9_-]{1,120})/revoke$`),'POST','operationsAgentBindingRevoke',m=>({deviceId:m[2]}),false],
    [new RegExp(`^${base}/briefing/([a-z0-9-]{1,60})$`),'GET','operationsBriefing',m=>({role:m[2]}),true],
    [new RegExp(`^${base}/changes$`),'GET','operationsChanges',()=>({}),true],
    [new RegExp(`^${base}/ready-work$`),'GET','operationsReadyWork',()=>({}),true],
    [new RegExp(`^${base}/handoffs$`),'GET','operationsHandoffs',()=>({}),true],
    [new RegExp(`^${base}/conflicts$`),'GET','operationsConflicts',()=>({}),true],
    [new RegExp(`^${base}/verification-needed$`),'GET','operationsVerificationNeeded',()=>({}),true],
    [new RegExp(`^${base}/owner-decisions$`),'GET','operationsOwnerDecisions',()=>({}),true],
    [new RegExp(`^${base}/release-readiness$`),'GET','operationsReleaseReadiness',()=>({}),true],
    [new RegExp(`^${base}/coordination-health$`),'GET','operationsCoordinationHealth',()=>({}),true],
    [new RegExp(`^${base}/evidence/([A-Za-z0-9_:.%-]{1,240})$`),'GET','operationsEvidence',m=>({evidenceId:m[2]}),true],
    [new RegExp(`^${base}/visit$`),'POST','operationsVisit',()=>({}),false],
    [new RegExp(`^${base}/dashboard$`),'GET','operationsDashboard',()=>({}),false],
    [new RegExp(`^${base}/sync$`),'POST','operationsSyncRequest',()=>({}),false],
    [new RegExp(`^${base}/identities/correct$`),'POST','operationsIdentityCorrect',()=>({}),false],
    [new RegExp(`^${base}/identities/([A-Za-z0-9_-]{1,120})/revoke$`),'POST','operationsIdentityRevoke',m=>({correctionId:m[2]}),false],
    [new RegExp(`^${base}/findings/([A-Za-z0-9_-]{1,80})/(acknowledge|dismiss|reopen|resolve)$`),'POST','operationsFindingAction',m=>({findingId:m[2],action:m[3]}),false],
    [new RegExp(`^${base}/findings/([A-Za-z0-9_-]{1,80})$`),'GET','operationsFinding',m=>({findingId:m[2]}),true],
    [new RegExp(`^${base}/records/([a-z_]{1,40})/([A-Za-z0-9_:.%-]{1,320})$`),'GET','operationsRecord',m=>({sourceType:m[2],sourceId:m[3]}),false],
    [new RegExp(`^${base}/hydration/preview$`),'GET','operationsHydrationPreview',()=>({}),false],
    [new RegExp(`^${base}/hydration/populate$`),'POST','operationsHydrationPopulate',()=>({}),false],
    [new RegExp(`^${base}/hydration/refresh$`),'POST','operationsHydrationRefresh',()=>({}),false],
    [new RegExp(`^${base}/hydration/reset$`),'POST','operationsHydrationReset',()=>({}),false],
    [new RegExp(`^${base}/hydration/map$`),'GET','operationsHydrationMap',()=>({}),true],
    [new RegExp(`^${base}/hydration/board$`),'GET','operationsHydrationBoard',()=>({}),false],
    [new RegExp(`^${base}/hydration/sketch$`),'GET','operationsHydrationSketch',()=>({}),true],
    [new RegExp(`^${base}/hydration/proposed-specification$`),'GET','operationsHydrationSpecification',()=>({}),false],
    [new RegExp(`^${base}/hydration/source-mappings$`),'GET','operationsHydrationSourceMappings',()=>({}),true],
    [new RegExp(`^${base}/hydration/conflicts$`),'GET','operationsHydrationConflicts',()=>({}),false],
    [new RegExp(`^${base}/hydration/state$`),'GET','operationsHydrationState',()=>({}),true],
    [new RegExp(`^${base}/hydration/state$`),'POST','operationsHydrationStateSave',()=>({}),false],
    [new RegExp(`^${base}/hydration/freeze$`),'POST','operationsHydrationFreeze',()=>({}),false],
    [new RegExp(`^${base}/hydration/duplicate$`),'POST','operationsHydrationDuplicate',()=>({}),false],
    [new RegExp(`^${base}/hydration/adopt/preview$`),'POST','operationsHydrationAdoptPreview',()=>({}),false],
    [new RegExp(`^${base}/hydration/adopt$`),'POST','operationsHydrationAdopt',()=>({}),false],
    [new RegExp(`^${base}/hydration/snapshots$`),'GET','operationsHydrationSnapshots',()=>({}),true],
    [new RegExp(`^${base}/source-freshness$`),'GET','operationsSourceFreshness',()=>({}),true],
    [new RegExp(`^${base}/completeness$`),'GET','operationsCompleteness',()=>({}),true],
    [new RegExp(`^${base}/coordinate$`),'GET','operationsCoordinate',()=>({}),true],
    [new RegExp(`^${base}/explain$`),'GET','operationsExplain',()=>({}),true],
    [new RegExp(`^${base}/history/compare$`),'GET','operationsHistoryCompare',()=>({}),true],
    [new RegExp(`^${base}/investigate$`),'GET','operationsInvestigatePlan',()=>({}),true],
    [new RegExp(`^${base}/investigate$`),'POST','operationsInvestigate',()=>({}),false],
  ];
  const allowedQuery=new Set(['limit','cursor','state','category','severity','product','q','kind','role','incident','view','focus','findingId','expand','since','format','maxTokens','maxChars','perspective','surface','snapshot','canvas','anchor','question','maxTargets','maxSeconds','maxRequests','offset','section','compact','target','at','observedBefore','sourceRevision','compareAt','compareObservedBefore','compareSourceRevision','eventOffset','recordOffset']);
  let methodMismatch=false;
  for(const [regex,method,op,paramFn,allowQuery] of patterns){
    const match=regex.exec(url.pathname);if(!match)continue;
    if(req.method!==method){methodMismatch=true;continue;}
    if(url.search){
      if(!allowQuery)fail(400,'invalid_query');
      if(url.searchParams.size>10)fail(400,'invalid_query');
      const seen=new Set();
      for(const [key,value] of url.searchParams.entries()){
        if(!allowedQuery.has(key)||seen.has(key)||value.length>240)fail(400,'invalid_parameter');
        seen.add(key);
      }
    }
    return {params:{projectId:match[1],...paramFn(match)},op,route:{scope:'workspace:read',status:method==='POST'?201:200}};
  }
  if(methodMismatch)fail(405,'method_not_allowed');
  return undefined;
}
export function resolve(req,url){
  if(url.searchParams.size>8)fail(400,'invalid_query');
  const operations=resolveOperationsRoute(req,url);if(operations)return operations;
  for(const r of routes){
    if(req.method!==r.method)continue;
    const match=r.regex.exec(url.pathname);if(!match)continue;
    const params=Object.fromEntries(r.names.map((n,i)=>[n,match[i+1]]));
    for(const p of r.parameters){
      let v=p.in==='path'?params[p.name]:p.in==='query'?url.searchParams.get(p.name):req.headers[p.name.toLowerCase()];
      if(v==null){if(p.required)fail(400,'missing_parameter');continue;}
      if(p.in==='query'&&url.searchParams.getAll(p.name).length!==1)fail(400,'invalid_query');
      if(p.schema.type==='integer'){if(!/^\d+$/.test(v))fail(400,'invalid_parameter');v=Number(v);}
      if(!p.valid(v))fail(400,'invalid_parameter');params[p.name]=v;
    }
    return {route:r,params,op:r.op};
  }
  const m=/^\/internal\/projects\/([a-zA-Z0-9_-]{1,96})\/(view|notes|sample|propose|plan|graph|mission|snapshots\/([a-f0-9]{64}))$/.exec(url.pathname);
  if(m){const verb=['view','mission'].includes(m[2])||m[3]?'GET':'POST';if(req.method!==verb)fail(405,'method_not_allowed');
    const op=m[3]?'studioHistory':({view:'studioView',notes:'studioNote',sample:'studioSample',propose:'studioPropose',plan:'studioPlan',graph:'studioGraph',mission:'studioMission'})[m[2]];
    return {params:{projectId:m[1],digest:m[3]},op,route:{scope:'workspace:read',status:verb==='GET'?200:201}};
  }
  const draft=/^\/internal\/projects\/([\w-]{1,96})\/artifacts\/([\w-]{1,96})\/draft$/.exec(url.pathname);
  if(draft&&['GET','POST'].includes(req.method)){
    if(url.searchParams.getAll('stateVector').length>1)fail(400,'invalid_query');
    return {params:{projectId:draft[1],artifactId:draft[2],stateVector:url.searchParams.get('stateVector')??undefined},op:req.method==='GET'?'studioDraftRead':'studioDraftWrite',route:{scope:'workspace:read',status:200}};
  }
  const work=/^\/internal\/projects\/([\w-]{1,96})\/cards\/([\w-]{1,96})\/(checkpoint|assign-review|review|retire)$/.exec(url.pathname);
  if(work&&req.method===(work[3]==='review'?'GET':'POST'))return {params:{projectId:work[1],cardId:work[2]},op:({checkpoint:'checkpoint','assign-review':'assignReview',review:'reviewProjection',retire:'retireCard'})[work[3]],route:{scope:work[3]==='retire'?'batch:release':'workspace:read',status:200}};
  return {params:{},op:undefined,route:{}};
}
export async function body(req){
  if(req.method!=='POST')return;
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))fail(415,'json_required');
  if(!/^[\x21-\x7e]{16,128}$/.test(req.headers['idempotency-key']||''))fail(400,'idempotency_key_required');
  let size=0;const chunks=[];for await(const buf of req){size+=buf.length;if(size>256*1024)fail(413,'body_limit');chunks.push(buf);}
  let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{fail(400,'invalid_json');}
  // Bound recursion before schema validation, canonicalization or server-side JSONB serialization.
  const stack=[[value,0]];while(stack.length){const [n,depth]=stack.pop();if(depth>48)fail(422,'json_depth_limit');if(n&&typeof n==='object')for(const x of Object.values(n))stack.push([x,depth+1]);}
  return value;
}

export const workflowInput = new Set(['checkpointCard','createDecision','answerDecision','submitCard']);
const fieldHints = new Map(Object.entries({
  expectedRevision: 'Read the object again and use its current integer revision.',
  attemptId: 'Use the ID returned by claim or resume.',
  fence: 'Copy the exact decimal fence as a JSON string from the latest lease response.',
  text: 'Supply nonsecret checkpoint text (1–12000 characters).',
  kind: 'Choose a DecisionCreate kind, such as clarification or technical.',
  title: 'Supply a short decision title (1–256 characters).',
  context: 'Explain what needs a human decision and why (1–16000 characters).',
  affected: 'Use a list of objects with type, id and current revision; [] if only using blockingCardIds.',
  blockingCardIds: 'List the cards that must wait; use [] for a non-blocking request.',
  options: 'Supply a list of choices with distinct id, label and consequence.',
  evidenceIds: 'List related evidence artifact IDs, or use [].',
  ownerRole: 'Choose the eligible human role that owns this decision, such as owner.',
  deadline: 'Omit this field, use null, or supply an RFC 3339 timestamp.',
  recommendationId: 'Use an option ID, null, or omit this field.',
  choiceId: 'Use an ID from request.options on the decision.',
  scope: 'Match the affected card, attempt or batch; broader policy requires separate authorization.',
  direction: 'Omit this field or supply nonempty direction (at most 16000 characters).',
  evidence: 'Supply an evidence object with artifactIds, requirements, tests and risks.',
  artifactIds: 'Attach distinct evidence artifact IDs, such as a verification checkpoint.',
  requirements: 'Copy requirementIds from card show; include each exactly once.',
  tests: 'Supply test objects with command, outcome and artifactId.',
  risks: 'List remaining risks as strings, or use [].',
  headSha: 'Supply the exact lowercase 40-hex commit SHA, or choose local-only without repository fields.',
  mode: 'Omit mode for commit evidence, or use local-only without commit or repository fields.',
  repositoryId: 'Supply the registered repository ID as a decimal string.',
  baseRef: 'Supply the target base ref (1–256 characters).',
  pullNumber: 'Supply the pull request number as a positive integer.',
  outcome: 'Use passed, failed, blocked or not_run to report what actually happened.',
  command: 'Supply the actual check command or nonsecret check description.',
  artifactId: 'Reference an ID included in evidence.artifactIds.',
  revision: 'Read the affected object again and use its current integer revision.',
  type: 'Use a target type: card, attempt, batch or artifact.',
  id: 'Use an opaque ID without whitespace or punctuation other than hyphen and underscore.',
  label: 'Supply a short option label (1–256 characters).',
  consequence: 'Explain the effect of choosing this option (1–16000 characters).',
}));

export function rejectWorkflowInput(issue) {
  // AJV paths traverse declared properties and array offsets only. Never include
  // additionalProperty, received values, enum values, or the validator message.
  const key = issue.keyword === 'required' ? issue.params.missingProperty : undefined;
  const path = `$${issue.instancePath}${key ? `/${key}` : ''}`;
  const parts = path.split('/').slice(1);
  const safePath = path.length <= 256 && parts.every(part => fieldHints.has(part) || /^[0-9]{1,6}$/.test(part)) ? path : '$';
  const code = ({ required: 'required', additionalProperties: 'unknown_field', 'false schema': 'local_evidence_only' })[issue.keyword] ?? 'invalid_value';
  const field = [...parts].reverse().find(part => fieldHints.has(part));
  const hint = code === 'unknown_field' ? 'Remove unrecognized keys; consult the request schema.'
    : code === 'local_evidence_only' ? 'Remove this field from local-only evidence.'
    : fieldHints.get(field) ?? 'Use a JSON object matching the request schema.';
  throw Object.assign(new Error('Invalid request body.'), { status: 422, code: 'invalid_input', fields: [{ path: safePath, code, hint }] });
}
export function json(res,status,value,headers={}){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8',...headers});res.end(JSON.stringify(value));}
export async function staticPage(req,res,path){
  if(req.method!=='GET')return false;
  const name=({'/':'index.html','/setup':'index.html','/app.js':'app.js','/operations.js':'operations.js','/operations-graph.js':'operations-graph.js','/operations-views.js':'operations-views.js','/operations.css':'operations.css','/style.css':'style.css','/connect.html':'connect.html','/connect.js':'connect.js','/graph.html':'graph.html','/graph.js':'graph.js','/draft':'draft.html','/draft.js':'draft.js','/review.html':'review.html','/review.js':'review.js'})[path];
  if(typeof name!=='string')return false;
  const file=await readFile(new URL(`../web/${name}`,import.meta.url));
  res.writeHead(200,{'Content-Type':({'js':'text/javascript','html':'text/html','css':'text/css'})[name.split('.').at(-1)]+'; charset=utf-8'});res.end(file);return true;
}
