import {randomUUID} from 'node:crypto';
import {digest,fail} from './store.mjs';
import {canonical} from '../../packages/contracts/index.mjs';
import {board} from './board/index.mjs';
import {buildFixtureProposal} from './draft-sync.mjs';
import {graph,MAX_GRAPH_EDGES,updateTrace} from './graph.mjs';
import {applyGraphPlan} from './graph-plan.mjs';
import {verifyInterviewSource} from './contributor/conversation.mjs';
import {applyCanvasProposal} from './contributor/canvas-proposal.mjs';
import {makeProposal} from '../planner/domain.mjs';
import {verifyGoPlanApply} from './pi/go-plan.mjs';
import {applyObservedAdoption} from './operations/hydration-adopt.mjs';

const vals = o => Object.values(o || {});
const byId = (map,id) => map && Object.hasOwn(map,id) ? map[id] : fail(404,'not_found');
const requireScope=(ctx,s)=>{if(!ctx.actor.scopes.includes(s)) fail(403,'scope_required');};
const checkRev=(expected,actual)=>{if(expected!==actual) fail(409,'stale_revision');};
function fields(body,keys) {
  if(!body||Array.isArray(body)||typeof body!=='object'||canonical(Object.keys(body).sort())!==canonical(keys.sort())) fail(422,'invalid_fields');
}
const plain=(s,max)=>{if(typeof s!=='string'||!s.trim()||s.length>max) fail(422,'invalid_text');return s.trim();};
const artifact=(id,type,title,text,actor,source=[])=>({id,type,revision:1,title,provenanceIds:source,content:{text,author:actor}});
function snapshot(s){return {revision:s.revision,artifacts:vals(s.artifacts).sort((a,b)=>a.id.localeCompare(b.id,'en')),edges:s.edges};}
function currentSpec(s){const snap=snapshot(s),hash=digest(snap);return {id:'brief',revision:s.revision,state:s.approvedDigest===hash?'approved':'draft',digest:hash,artifactIds:snap.artifacts.map(a=>a.id)};}
function packagesFor(snap){return snap.artifacts.filter(a=>a.type==='work_package'&&a.content.work).map(a=>({...a.content.work,id:a.id,title:a.title,dependsOn:snap.edges.filter(e=>e.type==='depends_on'&&e.from===a.id).map(e=>e.to)}));}
export function verifyRelease(ctx){
  if(ctx.op!=='releaseBatch')return;
  const {state:s,body:b}=ctx,plan=s.board?.plans?.[b.planDigest],snap=s.snapshots?.[s.approvedDigest];
  if(!plan||!snap||plan.input.specificationDigest!==s.approvedDigest)fail(409,'approved_plan_required');
  // Only the manifest compiled from these approved work definitions can materialize cards.
  const normalize=ps=>ps.map(p=>Object.fromEntries(Object.entries(p).map(([k,v])=>[k,Array.isArray(v)?[...v].sort():v]))).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  if(canonical(normalize(plan.input.packages))!==canonical(normalize(packagesFor(snap))))fail(409,'package_baseline_mismatch');
}
function init(s){s.revision??=1;s.artifacts??={};s.edges??=[];s.proposals??={};s.snapshots??={};}
function sample(ctx){
  const {actor,state:s,emit}=ctx;
  fields(ctx.body,[]);if(actor.role!=='owner') fail(403,'owner_required');
  if(vals(s.artifacts).length||s.fixture) fail(409,'project_not_empty');
  const rows=[
    ['field_note','note','A garden after dusk','Field notes: visitors need a quiet route between pollinator beds.'],
    ['quiet_path','requirement','A low-light walking route','Offer a quiet route with clear markers that preserve night vision.'],
    ['field_check','acceptance','Walk the route without a torch','A first-time visitor can find every marker on the dusk circuit.'],
    ['marker','work_package','Prototype a path marker','Build a low-glare marker prototype and record its observed visibility.'],
    ['guide','work_package','Write the field guide','Draft the accessible field guide for the dusk walking route.'],
    ['pilot','work_package','Verify the dusk circuit','Test the full circuit with the marker prototype and field guide.']
  ];
  for(const [id,type,title,text] of rows) s.artifacts[id]=artifact(id,type,title,text,actor.actorId);
  s.edges=[['quiet_path','field_note','derived_from'],['field_check','quiet_path','verifies'],['marker','quiet_path','implements'],['guide','quiet_path','implements'],['pilot','marker','depends_on'],['pilot','guide','depends_on']].map(([from,to,type])=>({from,to,type}));
  for(const id of ['marker','guide','pilot']) s.artifacts[id].content.work={priority:1,requirements:['quiet_path'],acceptance:['field_check'],verification:'Walk the marked route using only the field guide.',handoff:'Attach the dusk field report.',ownedPaths:[`${id}/`],resources:[],capabilities:['implement'],effortMinutes:null,gate:null};
  s.fixture=true;s.revision++;
  board({...ctx,op:'createDecision',body:{kind:'product',title:'Which marker finish should the pilot use?',context:'Choose a finish before the dusk field trial. Both options avoid powered lighting.',affected:[{id:'marker',type:'artifact',revision:1}],blockingCardIds:[],options:[{id:'matte',label:'Matte ceramic',consequence:'Minimal glare; requires a closer viewing distance.'},{id:'reflective',label:'Reflective stripe',consequence:'Longer sightline; needs a glare check.'}],evidenceIds:['field_note'],ownerRole:'owner'}});
  emit('artifact.updated','brief',s.revision);return {revision:s.revision};
}
const mergeExample={title:'Dusk route marker contrast',headSha:'6f391a008914d55b0cc7787bf20de39f779dcd1e',verifiedBaseSha:'981d23ab88ea6ac9918a169eb29967ddf212431e',repository:'night-garden / field-guide',pullNumber:12,reviewer:'Garden reviewer',checks:['Path contrast · passed','Guide links · passed'],mode:'fixture'};
function project(ctx){return {id:ctx.actor.projectId,name:ctx.actor.projectName||ctx.state.projectName||'Workspace project',revision:ctx.state.revision};}
export function studio(ctx){
  const {op,actor,state:s,params,body:b,emit}=ctx;
  if(op==='applyProposal'&&Object.hasOwn(s.proposals??{},params.proposalId)){
    const p=s.proposals[params.proposalId];
    if(p.kind==='graph_plan')return applyGraphPlan(ctx,p);
    if(p.kind==='observed_adoption')return applyObservedAdoption(ctx,p);
  }
  init(s);
  switch(op){
  case 'listProjects':return {items:[project(ctx)],nextCursor:null};
  case 'getBriefing':{
    if(params.kind!=='project') return undefined;
    return {projectId:actor.projectId,kind:'project',subjectId:actor.projectId,revision:s.revision,markdown:`${project(ctx).name}\n\n${vals(s.artifacts).filter(a=>a.type==='requirement').map(a=>'- '+a.title).join('\n')||'No requirements yet.'}`,artifactIds:Object.keys(s.artifacts)};
  }
  case 'getArtifact':return byId(s.artifacts,params.artifactId);
  case 'listSpecifications':return {items:[currentSpec(s)],nextCursor:null};
  case 'studioView':{
    const list=(op)=>board({...ctx,op,params:{projectId:actor.projectId}})?.items||[];
    const plans=list('listPlans'), cards=boardCards(ctx);
    return {
      project:project(ctx),revision:s.revision,watermark:ctx.watermark,
      artifacts:vals(s.artifacts),edges:s.edges,proposals:vals(s.proposals),
      specification:currentSpec(s),plans,cards,decisions:list('listDecisions'),
      mergeReviews:s.fixture?[mergeExample]:[],fixture:!!s.fixture,
      capabilities:{workspace:'live',pi:'fixture',githubMergeBroker:'disabled',tailcat:'disabled'},
      authority:actorAuthority(actor),
      snapshots:snapshotSummaries(s),
      cardMeta:projectCardMeta(ctx),
      planEligibility:projectPlanEligibility(ctx,plans),
    };
  }
  case 'studioSample':return sample(ctx);
  case 'studioNote':{
    if(actor.actorType!=='human'||!['owner','contributor','director'].includes(actor.role)) fail(403,'editor_required');
    fields(b,['title','text','expectedRevision']);checkRev(b.expectedRevision,s.revision);
    const a=artifact(randomUUID(),'note',plain(b.title,256),plain(b.text,12000),actor.actorId);
    s.artifacts[a.id]=a;s.revision++;emit('artifact.updated',a.id,1);return a;
  }
  case 'studioPropose':{
    if(actor.actorType!=='human'||!['owner','contributor','director'].includes(actor.role)) fail(403,'editor_required');
    fields(b,['artifactId','expectedRevision']);const a=byId(s.artifacts,b.artifactId);checkRev(b.expectedRevision,s.revision);
    return buildFixtureProposal(ctx).then(proposal=>{s.proposals[proposal.id]=proposal;emit('artifact.updated',proposal.id,1);return proposal;});
  }
  case 'applyProposal':{
    requireScope(ctx,'proposal:apply');const p=byId(s.proposals,params.proposalId);
    if(p.state!=='open'||canonical(b.baseRevisions)!==canonical(p.baseRevisions))fail(409,'stale_proposal');
    checkRev(b.expectedRevision,p.revision);
    const change=p.changes[0];
    if(change?.type==='set_requirement'&&change.provenance?.mode==='go'){
      if(actor.actorType!=='human')fail(403,'human_session_required');
      // runDomain holds the project row lock across this check and the write.
      // Older clients omit this additional precondition; their source checks still run.
      if(Object.hasOwn(b,'expectedGraphRevision')&&b.expectedGraphRevision!==s.revision)fail(409,'stale_graph_revision');
      return verifyGoPlanApply(ctx,p,change.provenance).then(()=>applyTyped(ctx,p,change));
    }
    for(const base of p.baseRevisions)checkRev(base.revision,base.id==='brief'?s.revision:byId(s.artifacts,base.id).revision);
    if(['propose_edge','graph_operation'].includes(change?.type)||(change?.type==='add_requirement'&&change.sourceKind==='sketch')){
      const result=applyCanvasProposal(ctx,p,change);emit('artifact.updated',p.id,p.revision);return result;
    }
    if(change?.type==='add_requirement'){
      if(p.changes.length!==1||actor.actorType!=='human'||!['owner','director'].includes(actor.role))fail(403,'facilitator_required');
      {
        verifyInterviewSource(s,p,change);
        const {artifact:a}=graph({...ctx,op:'studioGraph',body:{action:'createArtifact',type:'requirement',title:change.title,text:change.text,expectedRevision:s.revision}});
        s.artifacts[a.id].provenanceIds=[...p.sourceIds];
        s.artifacts[a.id].content.source={kind:change.sourceKind,id:change.sourceId,revision:change.sourceRevision,proposalId:p.id};
      }
      p.state='accepted';p.revision++;emit('artifact.updated',p.id,p.revision);return p;
    }
    if(change?.type==='set_requirement')return applyTyped(ctx,p,change);
    if(p.changes.length!==1||change?.type!=='derive_requirement')fail(422,'unsupported_proposal');
    const a=artifact(randomUUID(),'requirement',change.title,change.text,actor.actorId,p.sourceIds);
    s.artifacts[a.id]=a;s.edges.push({from:a.id,to:change.sourceId,type:'derived_from'});s.revision++;p.state='accepted';p.revision++;emit('artifact.updated',a.id,1);return p;
  }
  case 'approveSpecification':{
    requireScope(ctx,'spec:approve');if(params.specificationId!=='brief')fail(404,'not_found');
    const spec=currentSpec(s);checkRev(b.expectedRevision,spec.revision);if(b.snapshotDigest!==spec.digest||!spec.artifactIds.length)fail(409,'snapshot_mismatch');
    s.snapshots[spec.digest]??={...snapshot(s),approver:actor.actorId,approvedAt:new Date(ctx.now).toISOString()};s.approvedDigest=spec.digest;
    emit('spec.approved','brief',spec.revision);return currentSpec(s);
  }
  case 'studioHistory':return byId(s.snapshots,params.digest);
  case 'studioPlan':{
    fields(b,[]);requireScope(ctx,'plan:edit');if(!s.approvedDigest||currentSpec(s).state!=='approved')fail(409,'approval_required');
    const pkgs=packagesFor(s.snapshots[s.approvedDigest]);
    if(!pkgs.length)fail(422,'no_work_packages');
    return board({...ctx,op:'compilePlan',body:{compilerVersion:'1',projectId:actor.projectId,specificationDigest:s.approvedDigest,maxParallel:2,packages:pkgs}});
  }
  }
}
function applyTyped(ctx,p,change){
  const {actor,state:s,piConfig:config}=ctx,m=change.provenance;
  const profile=config?.profiles.find(row=>row.id===config.activeProfileId);
  if(m?.mode!=='go'&&(!m||m.mode!=='test'||config?.mode!=='test'||config.revision!==m.configRevision||!profile||
    profile.id!==m.profileId||profile.revision!==m.profileRevision||profile.credentialVersion!==m.credentialVersion||
    profile.credentialState==='missing'||profile.modelId!==m.modelId||profile.providerId!==m.providerId))fail(409,'pi_config_changed');
  if(p.changes.length!==1)fail(422,'unsupported_proposal');
  const selection=p.baseRevisions.map(({id,revision})=>{
    const a=byId(s.artifacts,id);
    if((a.workspaceId&&a.workspaceId!==actor.workspaceId)||(a.projectId&&a.projectId!==actor.projectId))fail(404,'not_found');
    return {id,revision,type:a.type==='acceptance'?'acceptance_criterion':a.type};
  });
  try{makeProposal(p.id,selection,{changes:[{kind:'set_requirement',id:change.id,value:change.value}],sourceIds:p.sourceIds,widget:null});}
  catch{fail(422,'invalid_proposal');}
  const current=byId(s.artifacts,change.id);
  // Preserve existing human-authored semantics; add only explicitly reviewed
  // links. Applying never approves a snapshot or changes a prior digest.
  const retained=new Set(s.edges.filter(e=>e.type==='verifies'&&e.to===current.id).map(e=>e.from));
  const additions=change.value.acceptanceIds.filter(id=>!retained.has(id)).map(from=>({type:'verifies',from,to:current.id}));
  if(additions.length){
    if(s.edges.length+additions.length>MAX_GRAPH_EDGES)fail(422,'graph_capacity');
    s.edges=[...s.edges,...additions];
  }
  const a={...current};
  a.content={...a.content,text:change.value.statement,pi:{...m,proposalId:p.id,baseRevisions:p.baseRevisions,sourceIds:p.sourceIds,appliedBy:actor.actorId}};
  a.provenanceIds=[...new Set([...(a.provenanceIds??[]),...p.sourceIds.filter(id=>id!==a.id)])];
  a.revision++;s.revision++;
  const changed=new Map();updateTrace(s.artifacts,s.edges,changed);
  s.artifacts={...s.artifacts,[a.id]:a,...Object.fromEntries(changed)};
  for(const [id,row] of changed)ctx.emit('artifact.updated',id,row.revision);
  ctx.emit('artifact.updated',a.id,a.revision);p.state='accepted';p.revision++;return p;
}
function boardCards(ctx){
  // A view never returns lease material or internal attempt state.
  return Object.keys(ctx.state.board?.cards||{}).map(cardId=>board({...ctx,op:'getCard',params:{projectId:ctx.actor.projectId,cardId}}));
}
function actorAuthority(actor){
  const human=actor.actorType==='human';
  const scopes=Array.isArray(actor.scopes)?actor.scopes:[];
  const has=s=>scopes.includes(s);
  const canLead=human&&['owner','director'].includes(actor.role);
  return {
    role:actor.role,actorType:actor.actorType,actorId:actor.actorId,
    canEditNotes:human&&['owner','contributor','director'].includes(actor.role),
    canEditGraph:canLead&&has('plan:edit'),
    canApplyProposal:has('proposal:apply'),
    canApproveSpec:has('spec:approve'),
    canCompilePlan:has('plan:edit'),
    canReleaseBatch:canLead&&has('batch:release'),
    canRetireWork:canLead&&has('batch:release'),
    canReview:human&&['owner','director','reviewer'].includes(actor.role)&&has('card:review'),
    canAuthorizeWindow:canLead&&has('window:authorize')&&has('batch:release'),
    canManagePeople:human&&actor.role==='owner',
  };
}
function snapshotSummaries(s){
  return Object.entries(s.snapshots||{}).map(([hash,snap])=>({
    digest:hash,revision:snap.revision,approver:snap.approver,approvedAt:snap.approvedAt,
    artifactCount:Array.isArray(snap.artifacts)?snap.artifacts.length:0,isCurrent:hash===s.approvedDigest,
  })).sort((a,b)=>b.revision-a.revision||a.digest.localeCompare(b.digest,'en'));
}
function projectCardMeta(ctx){
  const {actor,state:s,now}=ctx, store=s.board, auth=actorAuthority(actor);
  if(!store?.cards) return {};
  const blockersByCard=new Map();
  for(const d of vals(store.decisions)){
    if(d.view?.state==='answered') continue;
    for(const cid of d.view?.request?.blockingCardIds||[]){
      if(!blockersByCard.has(cid)) blockersByCard.set(cid,[]);
      blockersByCard.get(cid).push(d.view.id);
    }
  }
  const out={};
  for(const [cardId,card] of Object.entries(store.cards)){
    if(card.view?.projectId!==actor.projectId) continue;
    const plan=store.plans?.[card.view.planDigest];
    const superseded=Boolean(s.approvedDigest&&plan&&plan.view.specificationDigest!==s.approvedDigest);
    const attempt=card.view.activeAttemptId?store.attempts?.[card.view.activeAttemptId]:null;
    const isOpenReservation=Boolean(attempt&&['active','parked'].includes(card.view.state)&&attempt.status===card.view.state);
    const expired=Boolean(attempt&&attempt.status==='active'&&attempt.expiresAt<=now);
    const attemptState=!attempt?'none':expired?'expired':attempt.status;
    let retireBlockReason=null;
    if(!superseded) retireBlockReason='current_plan';
    else if(!isOpenReservation) retireBlockReason='no_open_reservation';
    else if(!auth.canRetireWork) retireBlockReason='authority_required';
    out[cardId]={
      superseded,canRetire:superseded&&isOpenReservation&&auth.canRetireWork,retireBlockReason,
      attemptState,attemptActorId:attempt?.actorId??null,
      attemptExpiresAt:attempt?.expiresAt?new Date(attempt.expiresAt).toISOString():null,
      blockingDecisionIds:blockersByCard.get(cardId)||[],
      retired:card.retirement?{actorId:card.retirement.actorId,reason:card.retirement.reason,at:new Date(card.retirement.at).toISOString()}:null,
      batchId:card.batchId??null,
    };
  }
  return out;
}
function projectPlanEligibility(ctx,plans){
  const {actor,state:s,now}=ctx, store=s.board, auth=actorAuthority(actor);
  const terminal=card=>card?.view?.state==='integrated'||card?.view?.state==='accepted';
  const out={};
  for(const p of plans){
    const planDigest=p.manifest?.planDigest;
    const raw=store?.plans?.[planDigest];
    if(!planDigest||!raw) continue;
    const isCurrentBaseline=Boolean(s.approvedDigest&&p.specificationDigest===s.approvedDigest);
    const selected=store.approvedPlans?.[s.approvedDigest];
    const planAlreadySelected=Boolean(selected&&selected!==planDigest);
    const priorReservedCardIds=[];
    for(const a of vals(store.attempts)){
      const card=store.cards?.[a.cardId];
      if(!card||card.view.planDigest===planDigest) continue;
      if(a.status==='parked'||(a.status==='active'&&a.expiresAt>now)) priorReservedCardIds.push(card.view.id);
    }
    const cardsByPkg=new Map(vals(store.cards).filter(c=>c.view.planDigest===planDigest).map(c=>[c.view.packageId,c]));
    const pkgInput=new Map((raw.input?.packages||[]).map(pkg=>[pkg.id,pkg]));
    const waves={};
    for(const wave of p.manifest?.waves||[]){
      const batchId=raw.batches?.[wave.index]??null;
      const released=Boolean(batchId);
      const reasons=[], unblockedBy=[], unsettledPrerequisites=[], pendingGateIds=[];
      if(!released){
        if(!auth.canReleaseBatch){reasons.push('missing_authority');unblockedBy.push('Owner or director with batch:release authority');}
        if(!isCurrentBaseline){reasons.push('not_current_baseline');unblockedBy.push('Approve the specification revision matching this plan');}
        if(planAlreadySelected){reasons.push('plan_already_selected');unblockedBy.push('Another plan is already released for this specification');}
        if(priorReservedCardIds.length){reasons.push('prior_work_reserved');unblockedBy.push('Retire or settle active/parked work from the superseded plan');}
        if(wave.index>1){
          const prevBatchId=raw.batches?.[wave.index-1];
          const prevBatch=prevBatchId?store.batches?.[prevBatchId]:null;
          if(!prevBatch){
            reasons.push('previous_wave_unreleased');
            unblockedBy.push(`Release and settle Wave ${wave.index-1} first`);
          }else{
            const unfinished=prevBatch.receipt.cardIds.filter(cid=>!terminal(store.cards?.[cid]));
            if(unfinished.length){
              reasons.push('previous_wave_unsettled');
              unblockedBy.push(`Complete and accept ${unfinished.length} Wave ${wave.index-1} card${unfinished.length===1?'':'s'}`);
            }
            for(const gid of prevBatch.gates||[]){
              if(store.decisions?.[gid]?.answer?.choiceId!=='pass') pendingGateIds.push(gid);
            }
            if(pendingGateIds.length){
              reasons.push('previous_wave_gate_pending');
              unblockedBy.push('Owner must pass pending Wave gate decision in Mission Control');
            }
          }
        }
        for(const pkgId of wave.packages||[]){
          for(const dep of pkgInput.get(pkgId)?.dependsOn||[]){
            const depCard=cardsByPkg.get(dep);
            if(!terminal(depCard)) unsettledPrerequisites.push({packageId:dep,cardId:depCard?.view?.id??null,state:depCard?.view?.state??'unreleased'});
          }
        }
        if(unsettledPrerequisites.length&&!reasons.includes('previous_wave_unsettled')){
          reasons.push('prerequisite_unsettled');
          unblockedBy.push(`Settle prerequisite packages: ${[...new Set(unsettledPrerequisites.map(u=>u.packageId))].join(', ')}`);
        }
      }
      waves[wave.index]={released,batchId,canRelease:!released&&reasons.length===0,reasons,unsettledPrerequisites,pendingGateIds,unblockedBy};
    }
    out[planDigest]={isCurrentBaseline,hasPriorReservedWork:priorReservedCardIds.length>0,priorReservedCardIds,maxParallel:raw.input?.maxParallel??2,waves};
  }
  return out;
}
