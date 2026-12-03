import {randomUUID} from 'node:crypto';
import {fail} from './store.mjs';

const types = new Set(['note', 'requirement', 'acceptance', 'work_package']);
export const MAX_GRAPH_EDGES = 8000;
const relations = new Map([
  ['depends_on', ['work_package', 'work_package']],
  ['implements', ['work_package', 'requirement']],
  ['verifies', ['acceptance', 'requirement']],
  ['derived_from', ['requirement', 'note']],
  ['decorative', null],
]);
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const metadataKeys = ['priority', 'verification', 'handoff', 'ownedPaths', 'resources', 'capabilities', 'effortMinutes', 'gate'];

// Also called by the transaction before it can replay a durable receipt.
export function authorizeGraph({op, actor, params}) {
  if (op !== 'studioGraph') return;
  if (!actor?.projectId || !actor.workspaceId || params?.projectId !== actor.projectId) fail(404, 'not_found');
  if (!actor.actorId || actor.actorType !== 'human' || !['owner', 'director'].includes(actor.role)) fail(403, 'editor_required');
  if (!Array.isArray(actor.scopes) || !['workspace:read', 'plan:edit'].every(s => actor.scopes.includes(s))) fail(403, 'scope_required');
}

function fields(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || !keys.every(k => Object.hasOwn(value, k))) fail(422, 'invalid_fields');
}

const invalid = () => fail(422, 'invalid_value');
function text(value, max) {
  if (typeof value !== 'string' || value.length > max || /[\u0000\uD800-\uDFFF]/u.test(value) || !value.trim()) invalid();
  return value.trim();
}
function identifier(value) {
  if (typeof value !== 'string' || !idPattern.test(value)) invalid();
  return value;
}
function integer(value, min, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) invalid();
  return value;
}
function list(value, parse) {
  if (!Array.isArray(value) || value.length > 128) invalid();
  const parsed = Array.from(value, parse);
  if (new Set(parsed).size !== parsed.length) invalid();
  return parsed;
}
function scopes(value, directory) {
  const paths = list(value, item => {
    if (typeof item !== 'string' || !item.length || item.length > 256) invalid();
    const path = directory ? item.replace(/\/$/, '') : item;
    if (path.toLowerCase().split('/').some(p => !/^[a-z0-9_.-]+$/.test(p) || p.endsWith('.') || p === '.git')) invalid();
    return item;
  });
  const keys = paths.map(p => p.toLowerCase().replace(/\/$/, ''));
  if (keys.some((p, i) => keys.some((q, j) => j !== i && (p === q || p.startsWith(`${q}/`))))) invalid();
  return paths;
}
function metadata(work) {
  fields(work, metadataKeys);
  return {
    priority: integer(work.priority, 0, 9999),
    verification: text(work.verification, 16000),
    handoff: text(work.handoff, 16000),
    ownedPaths: scopes(work.ownedPaths, true),
    resources: scopes(work.resources, false),
    capabilities: list(work.capabilities, identifier),
    effortMinutes: work.effortMinutes === null ? null : integer(work.effortMinutes, 1),
    gate: work.gate === null ? null : identifier(work.gate),
  };
}
function artifactIn(artifacts, id, actor) {
  identifier(id);
  const a = Object.hasOwn(artifacts, id) && artifacts[id];
  if (!a || (a.projectId !== undefined && a.projectId !== actor.projectId) ||
      (a.workspaceId !== undefined && a.workspaceId !== actor.workspaceId)) fail(404, 'not_found');
  return a;
}
function wouldCycle(edges, from, to) {
  const outgoing = new Map();
  for (const e of edges) {
    if (e.type !== 'depends_on') continue;
    if (!outgoing.has(e.from)) outgoing.set(e.from, []);
    outgoing.get(e.from).push(e.to);
  }
  const seen = new Set([to]), pending = [to];
  while (pending.length) {
    const id = pending.pop();
    if (id === from) return true;
    for (const next of outgoing.get(id) ?? []) if (!seen.has(next)) {
      seen.add(next);
      pending.push(next);
    }
  }
  return false;
}

// Studio's existing snapshot compiler reads work.requirements and work.acceptance.
// Project those fields from semantic edges for authored packages; retain the
// explicit trace in legacy packages (including fixture packages without arrows).
export function updateTrace(artifacts, edges, changed) {
  const requirements = new Map(), checks = new Map();
  for (const {type, from, to} of edges) {
    const [map, key, value] = type === 'implements' ? [requirements, from, to] : [checks, to, from];
    if (type !== 'implements' && type !== 'verifies') continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(value);
  }
  for (const a of Object.values(artifacts)) {
    if (a.type !== 'work_package' || a.content.traceFromEdges !== true) continue;
    const reqs = (requirements.get(a.id) ?? []).sort();
    const acceptance = new Set();
    for (const req of reqs) for (const check of checks.get(req) ?? []) acceptance.add(check);
    const criteria = [...acceptance].sort();
    const work = a.content.work;
    if (reqs.join(',') === work.requirements.join(',') && criteria.join(',') === work.acceptance.join(',')) continue;
    changed.set(a.id, {...a, revision: a.revision + 1, content: {...a.content, work: {...work, requirements: reqs, acceptance: criteria}}});
  }
}

export function graph(ctx) {
  if (ctx.op !== 'studioGraph') return;
  authorizeGraph(ctx);
  return mutateGraph(ctx);
}

// Internal graph primitive. Callers own authorization, transaction and events.
// A reviewed batch supplies a server-assigned ID and preserves existing work
// metadata when updating only the plain text of a package.
export function mutateGraph(ctx, {createId, preserveWork = false} = {}) {
  const {state, actor, body, emit} = ctx;
  const revision = state.revision ?? 1;
  if (!body || typeof body !== 'object') fail(422, 'invalid_fields');
  if (integer(body.expectedRevision, 1) !== revision) fail(409, 'stale_revision');
  const artifacts = state.artifacts ?? {};
  let edges = state.edges ?? [];
  let artifact, edge;
  const changed = new Map();
  switch (body.action) {
    case 'createArtifact':
    case 'updateArtifact': {
      const creating = body.action === 'createArtifact';
      const old = creating ? undefined : artifactIn(artifacts, body.artifactId, actor);
      const type = creating ? body.type : old.type;
      if (!types.has(type)) fail(422, 'invalid_artifact_type');
      const setWork = type === 'work_package' && (creating || !preserveWork);
      fields(body, ['action', 'expectedRevision', creating ? 'type' : 'artifactId', 'title', 'text',
        ...(setWork ? ['work'] : [])]);
      if (creating && Object.keys(artifacts).length >= 2000) fail(422, 'graph_capacity');
      const id = old?.id ?? createId ?? randomUUID();
      if (creating && Object.hasOwn(artifacts, id)) fail(409, 'duplicate_artifact');
      const content = {...old?.content, text: text(body.text, 12000), author: old?.content.author ?? actor.actorId};
      if (setWork) {
        content.work = {...metadata(body.work), requirements: old?.content.work?.requirements ?? [], acceptance: old?.content.work?.acceptance ?? []};
        if (creating || !old.content.work) content.traceFromEdges = true;
      }
      artifact = {...old, id, type, title: text(body.title, 256), revision: (old?.revision ?? 0) + 1,
        provenanceIds: old?.provenanceIds ?? [], content};
      changed.set(id, artifact);
      if (!creating && setWork && !old.content.work) {
        // A preexisting node without work metadata may already have graph edges.
        updateTrace({...artifacts, [id]: {...artifact, revision: old.revision}}, edges, changed);
        artifact = changed.get(id);
      }
      break;
    }
    case 'addEdge':
    case 'removeEdge': {
      fields(body, ['action', 'expectedRevision', 'type', 'from', 'to']);
      if (!relations.has(body.type)) fail(422, 'invalid_edge_type');
      const from = artifactIn(artifacts, body.from, actor), to = artifactIn(artifacts, body.to, actor);
      const pair = relations.get(body.type);
      if (pair && (pair[0] !== from.type || pair[1] !== to.type)) fail(422, 'invalid_edge_endpoints');
      edge = {from: from.id, to: to.id, type: body.type};
      const index = edges.findIndex(e => e.from === edge.from && e.to === edge.to && e.type === edge.type);
      if (body.action === 'addEdge') {
        if (index !== -1) fail(409, 'duplicate_edge');
        if (edge.type === 'depends_on' && wouldCycle(edges, edge.from, edge.to)) fail(422, 'dependency_cycle');
        if (edge.from === edge.to) fail(422, 'invalid_edge_endpoints');
        if (edges.length >= MAX_GRAPH_EDGES) fail(422, 'graph_capacity');
        edges = [...edges, edge];
      } else {
        if (index === -1) fail(404, 'not_found');
        edges = edges.filter((_, i) => i !== index);
      }
      if (edge.type === 'implements' || edge.type === 'verifies') updateTrace(artifacts, edges, changed);
      if (edge.type === 'derived_from') {
        const ids = new Set(from.provenanceIds);
        if (body.action === 'addEdge') ids.add(to.id);
        else ids.delete(to.id);
        changed.set(from.id, {...from, revision: from.revision + 1, provenanceIds: [...ids]});
      }
      break;
    }
    default: fail(422, 'invalid_graph_action');
  }
  // Replace records/arrays so graph edits cannot modify an approved snapshot by alias.
  state.artifacts = {...artifacts, ...Object.fromEntries(changed)};
  state.edges = edges;
  state.revision = revision + 1;
  for (const a of changed.values()) emit('artifact.updated', a.id, a.revision);
  if (edge) emit('artifact.updated', 'brief', state.revision);
  return structuredClone({revision: state.revision, ...(artifact ? {artifact} : {edge})});
}
