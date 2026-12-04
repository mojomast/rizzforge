import {randomUUID} from 'node:crypto';
import {canonical} from '../../packages/contracts/index.mjs';
import {exact,isId,isRevision} from '../planner/domain.mjs';
import {digest,fail} from './store.mjs';
import {mutateGraph} from './graph.mjs';
import {MAX_POSITIONS} from './contributor/canvas-input.mjs';
import {baselinePosition,inScope} from './contributor/canvas-projection.mjs';

const types = ['note','requirement','acceptance','work_package'];
const plain = (value,max) => typeof value === 'string' && value.length <= max && value.trim() &&
  !/[<>`\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uD800-\uDFFF]|\]\s*[([]/u.test(value) &&
  !/\/\/|\b(?:www\.|https?:|ftp:|file:|data:|javascript:|mailto:|tel:|blob:)/i.test(value) &&
  !/^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s)|(?:\*\*|__|~~)\S/u.test(value.trim());
const own = (map,id) => map && Object.hasOwn(map,id) ? map[id] : undefined;
const refs = value => Array.isArray(value) && Array.from(value).every(r=>exact(r,['id','revision']) && isId(r.id) && isRevision(r.revision)) &&
  new Set(value.map(r=>r.id)).size === value.length;
const invalid = (code='invalid_output',opIndex) => {
  throw Object.assign(new Error(code),{status:422,code,...(opIndex!==undefined && {opIndex})});
};

// Source representation must match the turns admission binding. No stored
// unselected artifact data or raw session identifiers appear in the proposal.
function verifySources(state,actor,{refs: selected,sourceDigest,repairProposalId,repairDigest}) {
  if (!refs(selected)) fail(409,'stale_proposal');
  const sources = selected.map(({id,revision})=>{
    const a=own(state.artifacts,id);
    if (!a || a.id!==id || a.revision!==revision || !inScope(a,actor)) fail(409,'stale_proposal');
    return {id,revision,type:a.type,title:a.title,text:a.content?.text};
  });
  let repair;
  if (repairProposalId!==undefined) {
    const p=own(state.proposals,repairProposalId);
    if (p?.kind!=='graph_plan' || p.state!=='rejected' || p.actorId!==actor.actorId) fail(409,'stale_proposal');
    repair={id:p.id,revision:p.revision,author:p.actorId,rejectedBy:p.rejection?.actorId,reason:p.rejection?.reason};
  }
  if (digest(sources)!==sourceDigest || (repair && digest(repair)!==repairDigest)) fail(409,'stale_proposal');
}

const workDefaults = () => ({priority:1,verification:'Verify the linked acceptance criteria.',
  handoff:'Record results and any remaining questions.',ownedPaths:[],resources:[],capabilities:[],effortMinutes:null,gate:null});

// A dependency wave is the earliest possible wave (the longest chain to any
// prerequisite), before execution scheduling throttles parallelism or defers
// packages to avoid collisions. Otherwise the scheduler would hide overlaps.
function waveRows({artifacts,edges},actor) {
  const packages=Object.values(artifacts).filter(a=>a.type==='work_package' && inScope(a,actor));
  const byId=new Map(packages.map(a=>[a.id,{remaining:0,children:[],wave:0}]));
  for (const {type,from,to} of edges) if (type==='depends_on') {
    const pkg=byId.get(from), dependsOn=byId.get(to);
    if (!pkg || !dependsOn) continue;
    pkg.remaining++;
    dependsOn.children.push(pkg);
  }
  const ready=[...byId.values()].filter(p=>p.remaining===0);
  for (let i=0;i<ready.length;i++) for (const child of ready[i].children) {
    child.wave=Math.max(child.wave,ready[i].wave+1);
    if (--child.remaining===0) ready.push(child);
  }
  if (ready.length!==packages.length) invalid('dependency_cycle');
  return {packages,byId};
}

function checkOverlap({packages,byId},opIndex) {
  const scopes=new Map();
  for (const a of packages) {
    const {wave}=byId.get(a.id);
    if (!scopes.has(wave)) scopes.set(wave,new Map());
    const paths=scopes.get(wave);
    for (const raw of a.content.work?.ownedPaths ?? []) {
      const path=raw.toLowerCase().replace(/\/$/,'');
      if (paths.has(path) && paths.get(path)!==a.id) invalid('owned_path_overlap',opIndex);
      paths.set(path,a.id);
    }
  }
  for (const paths of scopes.values()) for (const [path,id] of paths) {
    for (let slash=path.indexOf('/');slash!==-1;slash=path.indexOf('/',slash+1)) {
      const ancestor=paths.get(path.slice(0,slash));
      if (ancestor!==undefined && ancestor!==id) invalid('owned_path_overlap',opIndex);
    }
  }
}

// All mutations run on detached graph records; the existing graph primitive
// replaces records/arrays rather than editing them. Nothing is published in
// either a successful dry run or a failed apply.
function simulate(state,actor,p) {
  if (!Array.isArray(p.operations) || !p.operations.length || p.operations.length>60 || !plain(p.summary,256)) invalid();
  const graph={revision:p.baseRevision,artifacts:state.artifacts ?? {},edges:state.edges ?? []};
  const authorized=new Set(p.baseRevisions.map(r=>r.id));
  const aliases=new Map();
  const resolve=(name,opIndex,code)=>{
    if (!isId(name) || (!aliases.has(name) && !authorized.has(name))) invalid(code,opIndex);
    return aliases.get(name) ?? name;
  };
  let lastDependencyOp;
  const operations=Array.from(p.operations,(op,i)=>{
    let createId, body;
    const action=op?.action;
    const common={action,expectedRevision:graph.revision};
    switch (action) {
      case 'createArtifact':
        if (!exact(op,['action','ref','type','title','text']) || !isId(op.ref) || aliases.has(op.ref) ||
            Object.hasOwn(graph.artifacts,op.ref) || !types.includes(op.type) || !plain(op.title,256) || !plain(op.text,12000)) invalid('invalid_output',i);
        // Stable across dry run and apply, never derived from a title or used
        // as a path, and namespaced by a random server-generated proposal ID.
        createId=`plan_${digest([p.id,i]).slice(0,48)}`;
        body={...common,type:op.type,title:op.title,text:op.text,...(op.type==='work_package' && {work:workDefaults()})};
        break;
      case 'updateArtifact':
        if (!exact(op,['action','id','title','text']) || !plain(op.title,256) || !plain(op.text,12000)) invalid('invalid_output',i);
        body={...common,artifactId:resolve(op.id,i,'invalid_output'),title:op.title,text:op.text};
        break;
      case 'addEdge':
      case 'removeEdge': {
        if (!exact(op,['action','type','from','to'])) invalid('invalid_output',i);
        const code=op.type==='depends_on' ? 'unknown_dependency' : 'invalid_output';
        body={...common,type:op.type,from:resolve(op.from,i,code),to:resolve(op.to,i,code)};
        if (op.type==='depends_on') lastDependencyOp=i;
        break;
      }
      default: invalid('invalid_output',i);
    }
    try {
      mutateGraph({state:graph,actor,body,emit:()=>{}},{createId,preserveWork:true});
    } catch (err) {
      if (!err.status) throw err;
      invalid(['invalid_edge_type','invalid_edge_endpoints','graph_capacity','dependency_cycle','duplicate_edge','not_found'].includes(err.code) ? err.code : 'invalid_output',i);
    }
    if (createId) aliases.set(op.ref,createId);
    return {...op,...(Object.hasOwn(op,'title') && {title:op.title.trim(),text:op.text.trim()})};
  });
  const waves=waveRows(graph,actor);
  checkOverlap(waves,lastDependencyOp);
  const createdIds=[...aliases.values()];
  const changed=[];
  for (const [id,a] of Object.entries(graph.artifacts)) {
    const previous=own(state.artifacts,id);
    if (previous===a) continue;
    graph.artifacts[id]={...a,revision:(previous?.revision ?? 0)+1};
    changed.push(graph.artifacts[id]);
  }
  return {operations,artifacts:graph.artifacts,edges:graph.edges,createdIds,changed,waves};
}

function layout(state,{artifacts,createdIds,waves}) {
  if (!createdIds.length) return undefined;
  const canvas=state.canvas ?? {revision:1,elements:{},positions:{},history:[]};
  const positions={...canvas.positions};
  if (Object.keys(positions).length+createdIds.length>MAX_POSITIONS) invalid('canvas_capacity');
  const existing=Object.values(state.artifacts ?? {}).map(a=>own(positions,a.id) ?? baselinePosition(a.id,a.type));
  // Stable type bands and wave rows. Reserve horizontal slots within each
  // band for nodes sharing a row; never reposition an existing node.
  const minY=Math.min(0,99_900-Math.max(0,...createdIds.map(id=>waves.byId.get(id)?.wave ?? 0))*100);
  const placed=[...existing,...Object.values(positions)];
  let column=640;
  for (const type of types) {
    let next=column;
    for (const id of createdIds.filter(id=>artifacts[id].type===type)) {
      const y=minY+(waves.byId.get(id)?.wave ?? 0)*100;
      let x=column;
      for (;x<=100_000;x+=320) if (!placed.some(other=>Math.abs(other.y-y)<94 && Math.abs(other.x-x)<280)) break;
      if (x>100_000) invalid('canvas_capacity');
      const position={id,x,y,pinned:false};
      placed.push(position);
      positions[id]=position;
      next=Math.max(next,x+320);
    }
    column=next;
  }
  return {...canvas,revision:canvas.revision+1,positions};
}

export function buildGraphPlanProposal(state,row,outcome) {
  const binding=row.plan_binding, payload=outcome?.graphPlan;
  if (binding?.kind!=='graph_plan' || !exact(payload,['baseRevision','summary','operations']) || !isRevision(payload.baseRevision)) invalid();
  if (binding.baseRevision!==payload.baseRevision || payload.baseRevision!==(state.revision ?? 1)) fail(409,'stale_proposal');
  if (Object.keys(state.proposals ?? {}).length>=2000) invalid('proposal_capacity');
  const actor={workspaceId:row.w,projectId:row.p,actorId:row.actor};
  const [profileId,profileRevision,,providerId,modelId]=row.profile ?? [];
  const configRevision=Number(row.config_revision);
  if (row.role!=='owner' || ![row.w,row.p,row.actor,row.id,profileId,providerId].every(isId) || typeof modelId!=='string' || !modelId ||
      !isRevision(configRevision) || !isRevision(profileRevision)) invalid();
  verifySources(state,actor,binding);
  const {baseRevision,summary,operations}=payload;
  const {sourceDigest,repairProposalId,repairDigest}=binding;
  const p={id:randomUUID(),kind:'graph_plan',actorId:actor.actorId,state:'open',revision:1,baseRevision,
    baseRevisions:structuredClone(binding.refs),sourceIds:binding.refs.map(r=>r.id),changes:[],operations,summary,
    provenance:{mode:'go',configRevision,profileId,profileRevision,providerId,modelId,turnId:row.id,sourceDigest,
      ...(repairProposalId!==undefined && {repairProposalId,repairDigest})}};
  const result=simulate(state,actor,p);
  layout(state,result);
  return {...p,summary:summary.trim(),operations:result.operations};
}

// This must also run before durable idempotency receipts can be replayed.
export function authorizeGraphPlanApply({op,state,actor,params}) {
  if (op!=='applyProposal' || own(state.proposals,params.proposalId)?.kind!=='graph_plan') return;
  if (!actor?.projectId || params.projectId!==actor.projectId || !actor.workspaceId) fail(404,'not_found');
  if (actor.actorType!=='human' || !actor.actorId || !actor.deviceId) fail(403,'human_session_required');
  if (actor.role!=='owner') fail(403,'owner_required');
  if (!actor.scopes?.includes('proposal:apply')) fail(403,'scope_required');
}

export function applyGraphPlan(ctx,p) {
  authorizeGraphPlanApply(ctx);
  const {body,state,actor,piGoSelection,emit}=ctx;
  if (p.state!=='open' || body.expectedRevision!==p.revision || body.expectedGraphRevision!==p.baseRevision ||
      p.baseRevision!==(state.revision ?? 1) || !Array.isArray(body.baseRevisions) ||
      canonical(body.baseRevisions)!==canonical(p.baseRevisions)) fail(409,'stale_proposal');
  const provenance=p.provenance;
  const {mode,configRevision,profileId,profileRevision,providerId,modelId}=provenance;
  if (!piGoSelection ||
      Object.entries({mode,configRevision,profileId,profileRevision,providerId,modelId}).some(([key,value])=>piGoSelection[key]!==value)) fail(409,'pi_config_changed');
  verifySources(state,{...actor,actorId:p.actorId},{...provenance,refs:p.baseRevisions});
  const result=simulate(state,actor,p), canvas=layout(state,result);
  const applied={...p,revision:p.revision+1,state:'applied',appliedRevision:p.baseRevision+1,appliedBy:actor.actorId,
    createdIds:result.createdIds};
  Object.assign(state,{artifacts:result.artifacts,edges:result.edges,revision:applied.appliedRevision,
    proposals:{...state.proposals,[p.id]:applied},...(canvas && {canvas})});
  for (const a of result.changed) emit('artifact.updated',a.id,a.revision);
  emit('graph.plan.applied',p.id,applied.appliedRevision);
  return structuredClone(applied);
}
