import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const sessionPath = process.env.HYDRATION_ACCEPTANCE_SESSION;
const origin = process.env.HYDRATION_ACCEPTANCE_ORIGIN;
const container = process.env.HYDRATION_ACCEPTANCE_CONTAINER || 'rizzforge-hydration-test';
if (!sessionPath || !origin) throw new Error('HYDRATION_ACCEPTANCE_SESSION and HYDRATION_ACCEPTANCE_ORIGIN are required');
const session = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
const base = `/internal/projects/${session.actor.projectId}`;
const ops=`${base}/operations/hydration`;
async function call(path,{method='GET',body=null,csrf=true}={}){
  const headers={Accept:'application/json',Cookie:session.cookie};
  if(method!=='GET'){
    headers['Content-Type']='application/json'; headers['Idempotency-Key']=randomUUID(); if(csrf) headers['x-csrf-token']=session.csrf;
    body=body??{};
  }
  const started=performance.now();
  const res=await fetch(origin+path,{method,headers,body:method==='GET'?undefined:JSON.stringify(body)});
  const ms=Math.round(performance.now()-started); const text=await res.text(); let data=null; try{data=JSON.parse(text);}catch{data=text;}
  return {status:res.status,ms,data,bytes:Buffer.byteLength(text)};
}
const results={steps:[]};
function check(name,cond,detail){ results.steps.push({name,ok:Boolean(cond),detail}); if(!cond){ console.error('FAIL',name,detail); process.exitCode=1; } else console.log('ok',name); }
let r;
r=await call(`${ops}/preview`); check('preview unpopulated',r.status===200&&r.data.populated===false,r.data);
r=await call(`${ops}/populate`,{method:'POST'}); check('populate first changed',r.status===201&&r.data.changed===true,r.data);
const firstPop=structuredClone(r.data);
r=await call(`${ops}/populate`,{method:'POST'}); check('populate repeat no-op',r.status===201&&r.data.changed===false,r.data);
r=await call(`${ops}/board`); check('board lanes hidden categories',r.status===200&&r.data.hidden.deferred.length===1&&r.data.hidden.superseded.length===1&&r.data.hidden.ambiguous.length===1,{lanes:r.data.columns?.map(c=>[c.key,c.cardIds.length]),hidden:Object.fromEntries(Object.entries(r.data.hidden||{}).map(([k,v])=>[k,v.length]))});
const columns=Object.fromEntries(r.data.columns.map(c=>[c.key,c.cardIds.length]));
check('board columns populated',columns.ready===1&&columns.in_progress===1&&columns.awaiting_review===1&&columns.awaiting_verification===1&&columns.blocked===1&&columns.completed===1,columns);
check('verified review -> ready for integration',columns.ready_for_integration===1,columns);
check('board cards include details',r.data.cards.find(c=>c.cardId==='T1')?.branch==='task/foundation'&&r.data.cards.find(c=>c.cardId==='T2')?.blockingReason,r.data.cards.find(c=>c.cardId==='T2'));
r=await call(`${ops}/map`); check('map architecture',r.status===200&&r.data.perspective==='architecture'&&r.data.map.nodes.length>=3,r.data);
for(const perspective of ['roadmap','dependencies','ownership','release']){ r=await call(`${ops}/map?perspective=${perspective}`); check(`map ${perspective}`,r.status===200&&r.data.map.nodes.length>0&&r.data.perspective===perspective,{nodes:r.data.map?.nodes?.length,edges:r.data.map?.edges?.length}); }
r=await call(`${ops}/sketch`); check('sketch canvases',r.status===200&&r.data.canvases.length===5&&r.data.canvases.every(c=>c.elements.length>0),r.data.canvases?.map(c=>[c.key,c.elements.length]));
r=await call(`${ops}/proposed-specification`); check('proposed spec draft',r.status===200&&r.data.proposedSpecification.approved===false&&r.data.proposedSpecification.ownerApproved===false&&r.data.proposedSpecification.items.length>0,r.data.proposedSpecification?.counts);
const specData=r.data;
r=await call(`${ops}/source-mappings`); check('source mappings',r.status===200&&r.data.mappings.length>0,r.data.total);
r=await call(`${ops}/conflicts`); check('no initial conflicts',r.status===200&&r.data.summary.conflicts===0,r.data.summary);
// managed state before
const viewBefore=await call(`${base}/view`); check('managed initially empty',viewBefore.status===200&&viewBefore.data.artifacts.length===0&&viewBefore.data.cards.length===0,{rev:viewBefore.data.revision,artifacts:viewBefore.data.artifacts.length,cards:viewBefore.data.cards.length});
// state save/get/reset
r=await call(`${ops}/state`,{method:'POST',body:{surface:'map',state:{perspective:'architecture',positions:{'observed:component:core':{x:120,y:80}},selectedId:'observed:component:core'}}}); check('state save',r.status===201&&r.data.saved===true,r.data);
r=await call(`${ops}/state?surface=map`); check('state get',r.status===200&&r.data.state.positions['observed:component:core'].x===120,r.data);
r=await call(`${ops}/map`); check('map returns observed state',r.status===200&&r.data.observedState.positions['observed:component:core'].y===80,r.data.observedState);
r=await call(`${ops}/reset`,{method:'POST',body:{surface:'map',confirm:true}}); check('reset map layout',r.status===201&&r.data.reset===true,r.data);
r=await call(`${ops}/state?surface=map`); check('reset cleared positions',r.status===200&&!r.data.state.positions,r.data);
// sketch annotation, freeze, live, duplicate, reset preserve
r=await call(`${ops}/state`,{method:'POST',body:{surface:'sketch',state:{projectionMode:'live',activeCanvas:'system-architecture',annotations:{'system-architecture':[{id:'annotation-1',text:'Human note',x:10,y:20,width:244,height:76}]}}}}); check('sketch state save',r.status===201,r.data);
r=await call(`${ops}/duplicate`,{method:'POST',body:{canvasKey:'system-architecture',name:'Planning copy'}}); check('duplicate sketch canvas',r.status===201&&r.data.duplicated===true&&r.data.canvas.editable===true&&r.data.userState.userCanvases.length===1,r.data.canvas?.title);
const copyKey=r.data.canvas.id;
r=await call(`${ops}/freeze`,{method:'POST',body:{surface:'sketch',name:'Frozen sketch test'}}); check('freeze snapshot',r.status===201&&r.data.frozen===true&&r.data.snapshot.surface==='sketch',r.data.snapshot);
const snapId=r.data.snapshot.id;
r=await call(`${ops}/sketch`); check('sketch frozen snapshot view',r.status===200&&r.data.frozenSnapshot?.id===snapId&&r.data.canvases.length===5,{frozen:r.data.frozenSnapshot?.id,canvases:r.data.canvases.length});
r=await call(`${ops}/snapshots?surface=sketch`); check('snapshot list',r.status===200&&r.data.snapshots.some(s=>s.id===snapId),r.data.snapshots);
const sketchState=await call(`${ops}/state?surface=sketch`);
check('user duplicate persisted in state',sketchState.status===200&&sketchState.data.state.userCanvases?.length===1,sketchState.data.state.userCanvases?.length);
r=await call(`${ops}/state`,{method:'POST',body:{surface:'sketch',state:{...sketchState.data.state,projectionMode:'live',frozenSnapshotId:null,activeCanvas:copyKey,annotations:{'system-architecture':[{id:'annotation-1',text:'Human note preserved',x:10,y:20,width:244,height:76}]}}}}); check('return live state',r.status===201,r.data);
r=await call(`${ops}/reset`,{method:'POST',body:{surface:'sketch',confirm:true}}); check('reset sketch preserves annotations/copies',r.status===201&&r.data.preserved.some(x=>x.includes('human'))&&r.data.preserved.some(x=>x.includes('planning canvas')),r.data);
r=await call(`${ops}/state?surface=sketch`); check('sketch annotations preserved after reset',r.status===200&&r.data.state.annotations?.['system-architecture']?.length===1,r.data.state);
// adoption preview + stage + apply
const items=specData.proposedSpecification.items;
const reqItem=items.find(i=>i.category==='release-requirement');
const workItem=items.find(i=>i.kind==='work_package'&&i.metadata?.cardId==='T3');
check('found proposed items',Boolean(reqItem&&workItem),{req:reqItem?.id,work:workItem?.id});
const edits={[reqItem.id]:'Owner-reviewed docs requirement text.'};
r=await call(`${ops}/adopt/preview`,{method:'POST',body:{itemIds:[reqItem.id,workItem.id],edits}}); check('adoption preview',r.status===201&&r.data.state==='proposed'&&r.data.changes.length===2&&r.data.conflicts.length===0&&r.data.approved===false,r.data);
const preview=r.data;
r=await call(`${base}/view`); check('preview does not mutate managed state',r.data.artifacts.length===0&&r.data.proposals.length===0,{artifacts:r.data.artifacts.length,proposals:r.data.proposals.length});
r=await call(`${ops}/adopt`,{method:'POST',body:{itemIds:[reqItem.id,workItem.id],edits,previewDigest:'wrong-digest'}}); check('stale preview rejected',r.status===409&&r.data.code==='stale_adoption_preview',r.data);
r=await call(`${ops}/adopt`,{method:'POST',body:{itemIds:[reqItem.id,workItem.id],edits,previewDigest:preview.previewDigest}}); check('stage adoption proposal',r.status===201&&r.data.staged===true&&r.data.proposal.kind==='observed_adoption'&&r.data.proposal.state==='open',r.data);
const proposal=r.data.proposal;
r=await call(`${ops}/adopt`,{method:'POST',body:{itemIds:[reqItem.id,workItem.id],edits,previewDigest:preview.previewDigest}}); check('stage duplicate reuses proposal',r.status===201&&r.data.reused===true&&r.data.proposal.id===proposal.id,r.data);
r=await call(`${base}/view`); check('staging does not mutate managed artifacts',r.data.artifacts.length===0&&r.data.proposals.some(p=>p.id===proposal.id),{artifacts:r.data.artifacts.length,proposals:r.data.proposals.length});
const applyPath=`/api/v1/projects/${session.actor.projectId}/proposals/${proposal.id}/apply`;
r=await call(applyPath,{method:'POST',body:{expectedRevision:proposal.revision+1,baseRevisions:proposal.baseRevisions}}); check('apply stale revision rejected',r.status===409,r.data);
r=await call(applyPath,{method:'POST',body:{expectedRevision:proposal.revision,baseRevisions:proposal.baseRevisions}}); check('apply observed adoption proposal',r.status===201&&r.data.state==='accepted'&&r.data.id===proposal.id,r.data);
const viewAfter=await call(`${base}/view`);
const reqArtifact=viewAfter.data.artifacts.find(a=>a.content?.observedSource?.itemId===reqItem.id);
const workArtifact=viewAfter.data.artifacts.find(a=>a.content?.observedSource?.itemId===workItem.id);
const reqArtifactId=reqArtifact?.id, workArtifactId=workArtifact?.id;
check('managed draft artifacts created with lineage',viewAfter.data.artifacts.length===2&&reqArtifact&&reqArtifact.content?.observedSource?.itemId===reqItem.id&&reqArtifact.content.text==='Owner-reviewed docs requirement text.'&&workArtifact&&workArtifact.type==='work_package'&&workArtifact.content?.work,viewAfter.data.artifacts.map(a=>[a.id,a.type,a.title,a.content?.observedSource?.itemId]));
check('managed specification remains unapproved draft',viewAfter.data.specification.state==='draft'&&!viewAfter.data.specification.digest.match(/^$/),viewAfter.data.specification);
check('managed board cards still zero (observed adoption not executable)',viewAfter.data.cards.length===0&&viewAfter.data.plans.length===0,{cards:viewAfter.data.cards.length,plans:viewAfter.data.plans.length});
r=await call(`${ops}/proposed-specification`); check('post-apply reconciliation clean',r.status===200&&r.data.reconciliation.observed.adoptedApplied===2&&r.data.reconciliation.summary.conflicts===0,r.data.reconciliation.summary);
r=await call(`${ops}/adopt/preview`,{method:'POST',body:{itemIds:[reqItem.id],edits}}); check('already adopted conflict blocks duplicate',r.status===201&&r.data.conflicts.some(c=>c.code==='already_adopted'&&c.blocking),r.data.conflicts);
// managed edit divergence
const graphPath=`${base}/graph`;
r=await call(graphPath,{method:'POST',body:{action:'updateArtifact',expectedRevision:viewAfter.data.revision,artifactId:reqArtifactId,title:reqArtifact.title,text:'Human-managed edit that must not be overwritten.'}}); check('managed artifact edited via normal workflow',r.status===201,r.data);
r=await call(`${ops}/proposed-specification`); check('managed divergence surfaced not overwritten',r.status===200&&r.data.reconciliation.conflicts.some(c=>c.kind==='managed_diverged_from_adopted'&&c.itemId===reqItem.id),r.data.reconciliation.conflicts.map(c=>c.kind));
const viewDiv=await call(`${base}/view`); check('managed text preserved',viewDiv.data.artifacts.find(a=>a.id===reqArtifactId).content.text==='Human-managed edit that must not be overwritten.',viewDiv.data.artifacts.find(a=>a.id===reqArtifactId).content.text);
// Observed source change after adoption must also surface without overwriting managed or observed state.
const w=session.actor.workspaceId, p=session.actor.projectId;
const b64=obj=>Buffer.from(JSON.stringify(obj)).toString('base64');
const sql=`BEGIN; SELECT set_config('rf.workspace','${w}',false), set_config('rf.project','${p}',false);
UPDATE ops_entities SET data = jsonb_set(data,'{title}','"Docs requirement changed"') WHERE w='${w}' AND p='${p}' AND entity_type='release_blocker' AND entity_id='blocker:docs';
UPDATE ops_entities SET data = jsonb_set(data,'{impact}','"Release needs updated docs evidence"') WHERE w='${w}' AND p='${p}' AND entity_type='release_blocker' AND entity_id='blocker:docs';
UPDATE ops_snapshots SET revision='hydration-test-rev-2', summary = jsonb_set(summary,'{revision}','"hydration-test-rev-2"') WHERE w='${w}' AND p='${p}';
COMMIT;`;
execFileSync('docker',['exec','-i',container,'psql','postgresql://rizzforge_admin@localhost/rizzforge?host=%2Frun%2Frizzforge-pg','-v','ON_ERROR_STOP=1','-c',sql],{stdio:'pipe'});
r=await call(`${ops}/proposed-specification`); check('observed change + managed divergence surfaced without overwrite',r.status===200&&r.data.reconciliation.conflicts.some(c=>c.kind==='managed_diverged_from_adopted'&&c.itemId===reqItem.id)&&r.data.reconciliation.conflicts.some(c=>c.kind==='observed_changed_since_adoption'&&c.itemId===reqItem.id),r.data.reconciliation.conflicts.map(c=>c.kind));
const viewAfterObs=await call(`${base}/view`); check('managed text still preserved after observed change',viewAfterObs.data.artifacts.find(a=>a.id===reqArtifactId).content.text==='Human-managed edit that must not be overwritten.',viewAfterObs.data.artifacts.find(a=>a.id===reqArtifactId).content.text);
r=await call(`${ops}/source-mappings`); check('source mappings after adoption',r.status===200,r.data.total);
const outputPath = process.env.HYDRATION_ACCEPTANCE_API_OUTPUT || '/tmp/hydration-acceptance-api-results.json';
fs.writeFileSync(outputPath, JSON.stringify({ok:results.steps.every(s=>s.ok),steps:results.steps,firstPop:firstPop.counts,applyProposal:proposal.id,reqArtifactId,workArtifactId},null,2));
console.log('ALL_OK',results.steps.every(s=>s.ok),'steps',results.steps.length);
