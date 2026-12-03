import {randomUUID} from 'node:crypto';
import {digest, fail} from '../store.mjs';
import {byId, compare, MAX_ELEMENTS, MAX_HISTORY, MAX_HISTORY_BYTES, MAX_POSITIONS, MAX_UNDO_PREVIEW_BYTES, own, parseCanvas, values} from './canvas-input.mjs';
import {baselinePosition, projectCanvasGraph} from './canvas-projection.mjs';
import {stageCanvasProposal} from './canvas-proposal.mjs';
export {applyCanvasProposal, authorizeCanvasProposal, validateContributorProposal} from './canvas-proposal.mjs';

const leads = ['owner', 'director'];
const editors = [...leads, 'contributor'];
const audience = [...editors, 'observer', 'reviewer'];
const empty = () => ({revision: 1, elements: {}, positions: {}, history: []});

function capabilities({actor, params}) {
  if (!actor?.projectId || !actor.workspaceId || params?.projectId !== actor.projectId) fail(404, 'not_found');
  if (!actor.actorId || !actor.deviceId || actor.actorType !== 'human' || !audience.includes(actor.role) ||
      !Array.isArray(actor.scopes) || !actor.scopes.includes('workspace:read')) fail(403, 'canvas_access_denied');
  return {edit: editors.includes(actor.role), facilitate: leads.includes(actor.role) &&
    ['plan:edit', 'proposal:apply'].every(s => actor.scopes.includes(s))};
}

function authorizeCommand(ctx, caps, command) {
  if (!caps.edit) fail(403, 'editor_required');
  if (['promote', 'proposeEdge', 'proposeGraph'].includes(command.kind) && !caps.facilitate) fail(403, 'facilitator_required');
  if (command.kind === 'undo') {
    const item = ctx.state.canvas?.history.find(row => row.id === command.historyId);
    if (!item) fail(409, 'stale_undo');
    if (item.actorId !== ctx.actor.actorId && !caps.facilitate) fail(403, 'facilitator_required');
  }
}

// The route must call this in runDomain's authorization callback, before a
// durable receipt is replayed. CAS and undo eligibility are first-run checks.
export function authorizeCanvas(ctx, writing) {
  const caps = capabilities(ctx);
  if (writing) authorizeCommand(ctx, caps, parseCanvas(ctx.body).command);
  return caps;
}

const refKey = ({map, id}) => `${map}:${id}`;
function latestUndo(canvas, nodeIds, actor, caps) {
  if (!caps.edit) return undefined;
  const blocked = new Set();
  const referenced = new Map();
  const elements = values(canvas.elements);
  for (const row of elements) if (row.type === 'arrow') for (const id of [row.from, row.to]) {
    if (!referenced.has(id)) referenced.set(id, []);
    referenced.get(id).push(row.id);
  }
  for (let i = canvas.history.length - 1; i >= 0; i--) {
    const item = canvas.history[i];
    // Undo records are audit-only: the original record is marked reversed.
    if (item.kind === 'undo' || item.undoneBy || !item.delta?.length) continue;
    const inverseRemoves = new Set(item.delta.filter(d => d.map === 'elements' && !d.before).map(d => d.id));
    const inverseAdds = item.delta.filter(d => d.map === 'elements' && !d.after).length;
    if ((item.actorId === actor.actorId || caps.facilitate) && elements.length - inverseRemoves.size + inverseAdds <= MAX_ELEMENTS &&
        item.delta.every(d => !blocked.has(refKey(d)) &&
        (d.map !== 'positions' || nodeIds.has(d.id))) && [...inverseRemoves].every(id =>
        (referenced.get(id) ?? []).every(other => inverseRemoves.has(other)))) return item;
    for (const change of item.delta) blocked.add(refKey(change));
  }
}

function undoChanges(canvas, nodes, target) {
  return target.delta.map(({map, id, before: prior}) => {
    const before = own(canvas[map], id) ?? null;
    // A restore has a newer source revision so it cannot make an old
    // proposal current again, even when all other fields match.
    const after = map === 'elements' && prior ? {...prior, revision: canvas.revision + 1} : prior;
    return {map, id, before, after, ...(map === 'positions' && (!before || !after) ?
      {defaultPosition: baselinePosition(id, nodes.get(id).type)} : {})};
  });
}

function reviewUndo(ctx, canvas, graphRevision, target, changes) {
  const {workspaceId, projectId, actorId, deviceId} = ctx.actor;
  const body = {historyId: target.id, changes};
  // Leave room for the digest and response field. Never serve a partial
  // inverse: an oversized review is unavailable rather than truncated.
  if (Buffer.byteLength(JSON.stringify(body)) + 128 > MAX_UNDO_PREVIEW_BYTES) return undefined;
  const inverseDigest = digest([workspaceId, projectId, actorId, deviceId, canvas.revision, graphRevision, body]);
  return {...body, inverseDigest};
}

function projection(ctx, caps, canvas, semantic, watermark = ctx.watermark ?? '0', includeUndoPreview = false) {
  const {nodes, edges, graphRevision} = semantic;
  const nodesById = new Map(nodes.map(n => [n.id, n]));
  const eligible = latestUndo(canvas, nodesById, ctx.actor, caps);
  // GET only: write responses are stored as receipts and could otherwise
  // replay old private history after a facilitator loses that permission.
  const undoPreview = includeUndoPreview && eligible &&
    reviewUndo(ctx, canvas, graphRevision, eligible, undoChanges(canvas, nodesById, eligible));
  return structuredClone({version: 1, projectId: ctx.actor.projectId, workspaceId: ctx.actor.workspaceId,
    revision: canvas.revision, graphRevision, approvedDigest: ctx.state.approvedDigest ?? null, watermark: String(watermark),
    nodes, edges, elements: values(canvas.elements).sort((a, b) => compare(a.id, b.id)),
    positions: nodes.map(n => own(canvas.positions, n.id) ?? baselinePosition(n.id, n.type)),
    history: canvas.history.map(({id, kind, actorId, via}) => ({id, kind, actorId, via, undoable: eligible?.id === id})), capabilities: caps,
    ...(undoPreview ? {undoPreview} : {})});
}

export function readCanvas(ctx) {
  const caps = authorizeCanvas(ctx, false);
  return projection(ctx, caps, ctx.state.canvas ?? empty(), projectCanvasGraph(ctx), ctx.watermark, true);
}

function removing(canvas, initialId, write) {
  const ids = new Set([initialId]);
  // Decorative arrows are allowed to target another arrow; include every
  // dependent in the same CAS and inverse instead of leaving dangling refs.
  for (let prior; prior !== ids.size;) {
    prior = ids.size;
    for (const element of values(canvas.elements)) {
      if (ids.has(element.from) || ids.has(element.to)) ids.add(element.id);
    }
  }
  for (const id of [...ids].sort(compare)) write('elements', id, null);
}

export function mutateCanvas(ctx) {
  const caps = capabilities(ctx);
  const {expectedRevision, expectedGraphRevision, via, command} = parseCanvas(ctx.body);
  authorizeCommand(ctx, caps, command);
  const canvas = structuredClone(ctx.state.canvas ?? empty());
  if (expectedRevision !== canvas.revision) fail(409, 'stale_revision');
  const semantic = projectCanvasGraph(ctx);
  if (expectedGraphRevision !== undefined && expectedGraphRevision !== semantic.graphRevision) fail(409, 'stale_revision');
  const nodesById = new Map(semantic.nodes.map(n => [n.id, n]));
  const needNode = id => nodesById.get(id) ?? fail(404, 'not_found');
  const next = canvas.revision + 1;
  const entry = {id: randomUUID(), kind: command.kind, actorId: ctx.actor.actorId, via,
    deviceId: ctx.actor.deviceId, at: ctx.now, revision: next, delta: []};
  const write = (map, id, after) => {
    const before = own(canvas[map], id) ?? null;
    entry.delta.push({map, id, before, after});
    if (after) canvas[map][id] = after;
    else delete canvas[map][id];
  };
  const {kind, id} = command;
  switch (kind) {
    case 'add': {
      if (Object.keys(canvas.elements).length >= MAX_ELEMENTS) fail(422, 'canvas_capacity');
      const {kind, ...data} = command;
      if (data.type === 'arrow') { byId(canvas.elements, data.from); byId(canvas.elements, data.to); }
      const id = randomUUID();
      write('elements', id, {id, ...data, revision: 1});
      break;
    }
    case 'update': {
      const element = byId(canvas.elements, id);
      write('elements', id, {...element, ...command.patch, revision: element.revision + 1});
      break;
    }
    case 'remove':
      byId(canvas.elements, id);
      removing(canvas, id, write);
      break;
    case 'position': {
      needNode(id);
      const {x, y, pinned} = command;
      write('positions', id, {id, x, y, pinned});
      break;
    }
    case 'arrange':
      for (const {id, x, y} of command.positions) {
        needNode(id);
        if (!own(canvas.positions, id)?.pinned) write('positions', id, {id, x, y, pinned: false});
      }
      break;
    case 'undo': {
      const target = latestUndo(canvas, nodesById, ctx.actor, caps);
      if (!target || target.id !== command.historyId) fail(409, 'stale_undo');
      const changes = undoChanges(canvas, nodesById, target);
      if (via === 'pi' && reviewUndo(ctx, canvas, semantic.graphRevision, target, changes)?.inverseDigest !== command.inverseDigest)
        fail(409, 'stale_undo');
      for (const {map, id, after} of changes) write(map, id, after);
      target.undoneBy = entry.id;
      entry.historyId = target.id;
      break;
    }
    case 'promote':
      entry.proposalId = stageCanvasProposal(ctx, command, byId(canvas.elements, id));
      break;
    case 'proposeEdge':
    case 'proposeGraph':
      entry.proposalId = stageCanvasProposal(ctx, command);
      break;
  }
  if (Object.keys(canvas.elements).length > MAX_ELEMENTS || Object.keys(canvas.positions).length > MAX_POSITIONS) fail(422, 'canvas_capacity');
  canvas.revision = next;
  canvas.history = [...canvas.history.slice(1 - MAX_HISTORY), entry];
  // Large removes/arranges have correspondingly large inverse patches. Bound
  // their aggregate independently of the number of history records.
  let remaining = MAX_HISTORY_BYTES;
  let start = canvas.history.length;
  while (start && (remaining -= Buffer.byteLength(JSON.stringify(canvas.history[start - 1]))) >= 0) start--;
  canvas.history = canvas.history.slice(start);
  ctx.state.canvas = canvas;
  const watermark = BigInt(ctx.watermark ?? '0') + 1n;
  ctx.emit('artifact.updated', 'canvas', next);
  return projection(ctx, caps, canvas, semantic, watermark);
}
