import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {graph} from '../graph.mjs';
import {fail} from '../store.mjs';
import {compare, fields, graphAction, id, label, own, relation, revision} from './canvas-input.mjs';

function previewGraphOperation(ctx, action) {
  const current = ctx.state.artifacts ?? {};
  const copy = structuredClone({revision: ctx.state.revision, artifacts: current, edges: ctx.state.edges ?? []});
  const changed = new Set();
  const result = graph({...ctx, op: 'studioGraph', state: copy, body: action,
    emit(_event, id) { if (id !== 'brief') changed.add(id); }});
  if (result.artifact) {
    const creating = action.action === 'createArtifact';
    const display = ({id, type, revision, title, content}) => ({id, type, revision, title, text: content.text,
      ...(content.work ? {work: content.work} : {})});
    return {affectedIds: creating ? [] : [result.artifact.id],
      before: {artifact: creating ? null : display(current[result.artifact.id])},
      // A provisional preview ID must never be offered as a live reference.
      after: {artifact: {...display(result.artifact), id: creating ? null : result.artifact.id}}};
  }
  const {edge} = result;
  const ids = [...changed].sort(compare);
  const display = ({id, revision, content, provenanceIds}) => ({id, revision, provenanceIds,
    ...(content.work ? {requirements: content.work.requirements, acceptance: content.work.acceptance} : {})});
  const removing = action.action === 'removeEdge';
  return {affectedIds: [...new Set([edge.from, edge.to, ...ids])].sort(compare),
    before: {edge: removing ? edge : null, artifacts: ids.map(id => display(current[id]))},
    after: {edge: removing ? null : edge, artifacts: ids.map(id => display(copy.artifacts[id]))}};
}

function edge(ctx, change, preview) {
  return graph({...ctx, op: 'studioGraph', ...(preview ? {state: {...ctx.state}, emit: () => {}} : {}),
    body: {action: 'addEdge', expectedRevision: change.graphRevision, from: change.from, to: change.to, type: change.relation}});
}

export function stageCanvasProposal(ctx, command, element) {
  const graphRevision = ctx.state.revision ?? 1;
  let change, sourceIds;
  if (command.kind === 'promote') {
    const text = element.text.trim();
    if (!text) fail(422, 'sketch_text_required');
    const title = Array.from(text.split(/\r?\n/, 1)[0]).slice(0, 128).join('').trim();
    sourceIds = [element.id];
    change = {type: 'add_requirement', title, text, sourceKind: 'sketch', sourceId: element.id,
      sourceRevision: element.revision, sourceIds};
  } else if (command.kind === 'proposeGraph') {
    const action = structuredClone(command.action);
    const preview = previewGraphOperation(ctx, action);
    change = structuredClone({type: 'graph_operation', graphRevision, action, ...preview});
    sourceIds = [...preview.affectedIds];
  } else {
    change = {type: 'propose_edge', from: command.from, to: command.to, relation: command.type,
      graphRevision: command.graphRevision};
    edge(ctx, change, true); // Shared relation, endpoint, revision, duplication and cycle checks; no mutation.
    sourceIds = [change.from, change.to];
  }
  const p = {id: randomUUID(), revision: 1, state: 'open', changes: [change], sourceIds,
    baseRevisions: [{id: 'brief', revision: graphRevision}]};
  (ctx.state.proposals ??= {})[p.id] = p;
  return p.id;
}

// No state preconditions here: safe to call before proposal receipt replay.
export function authorizeCanvasProposal(ctx) {
  const {actor} = ctx;
  if (actor?.actorType !== 'human' || !['owner', 'director'].includes(actor.role) || !actor.actorId || !actor.deviceId ||
      !actor.workspaceId || !Array.isArray(actor.scopes) ||
      !['workspace:read', 'plan:edit', 'proposal:apply'].every(scope => actor.scopes.includes(scope))) fail(403, 'facilitator_required');
  if (ctx.params?.projectId !== actor.projectId) fail(404, 'not_found');
}

// Called within the same locked proposal-apply transaction, after the generic
// Proposal state, revision and base-revision preconditions. A deleted or
// changed sketch is stale even if the graph revision has not changed.
export function validateContributorProposal(ctx, change, proposal) {
  authorizeCanvasProposal(ctx);
  const {state} = ctx;
  const graphRevision = state.revision ?? 1;
  if (proposal && (proposal.changes.length !== 1 || proposal.baseRevisions.length !== 1 ||
      proposal.baseRevisions[0].id !== 'brief' || proposal.baseRevisions[0].revision !== graphRevision)) fail(409, 'stale_proposal');
  if (change?.type === 'graph_operation') {
    fields(change, ['type', 'graphRevision', 'action', 'affectedIds', 'before', 'after']);
    graphAction(change.action);
    if (change.graphRevision !== graphRevision || change.action.expectedRevision !== graphRevision) fail(409, 'stale_proposal');
    // Recompute the human-reviewed diff under the project lock. Approval is
    // for these exact source records and this effect, not just a revision.
    const preview = previewGraphOperation(ctx, change.action);
    if (!isDeepStrictEqual(change.before, preview.before) || !isDeepStrictEqual(change.after, preview.after) ||
        !isDeepStrictEqual(change.affectedIds, preview.affectedIds) ||
        (proposal && !isDeepStrictEqual(proposal.sourceIds, preview.affectedIds))) fail(409, 'stale_proposal');
    return;
  }
  if (change?.type === 'propose_edge') {
    fields(change, ['type', 'from', 'to', 'relation', 'graphRevision']);
    id(change.from); id(change.to); relation(change.relation); revision(change.graphRevision);
    if (change.graphRevision !== graphRevision) fail(409, 'stale_proposal');
    if (proposal && (proposal.sourceIds.length !== 2 || proposal.sourceIds[0] !== change.from ||
        proposal.sourceIds[1] !== change.to)) fail(422, 'invalid_proposal');
    return;
  }
  fields(change, ['type', 'title', 'text', 'sourceKind', 'sourceId', 'sourceRevision', 'sourceIds']);
  id(change.sourceId); revision(change.sourceRevision); label(change.title); label(change.text);
  if (change.type !== 'add_requirement' || change.sourceKind !== 'sketch' || !change.title.trim() ||
      !change.text.trim() || !Array.isArray(change.sourceIds) || change.sourceIds.length !== 1 ||
      change.sourceIds[0] !== change.sourceId || (proposal && (proposal.sourceIds.length !== 1 ||
      proposal.sourceIds[0] !== change.sourceId))) fail(422, 'invalid_proposal');
  const source = own(state.canvas?.elements, change.sourceId);
  if (!source || source.revision !== change.sourceRevision || source.text.trim() !== change.text) fail(409, 'stale_proposal_source');
}

// Studio's applyProposal branch delegates here for graph_operation,
// propose_edge and add_requirement with sourceKind:'sketch'.
export function applyCanvasProposal(ctx, proposal, change = proposal.changes[0]) {
  if (proposal.state !== 'open') fail(409, 'stale_proposal');
  validateContributorProposal(ctx, change, proposal);
  if (change.type === 'graph_operation') graph({...ctx, op: 'studioGraph', body: change.action});
  else if (change.type === 'propose_edge') edge(ctx, change, false);
  else {
    const {artifact} = graph({...ctx, op: 'studioGraph', body: {action: 'createArtifact', expectedRevision: ctx.state.revision ?? 1,
      type: 'requirement', title: change.title, text: change.text}});
    const saved = ctx.state.artifacts[artifact.id];
    saved.provenanceIds = [...proposal.sourceIds];
    // Sketch provenance is not a semantic edge to a nonexistent artifact.
    saved.content.source = {kind: 'sketch', id: change.sourceId, revision: change.sourceRevision, proposalId: proposal.id};
  }
  proposal.state = 'accepted';
  proposal.revision++;
  return proposal;
}
