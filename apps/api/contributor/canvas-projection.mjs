import {createHash} from 'node:crypto';
import {board} from '../board/index.mjs';
import {compare, own, values} from './canvas-input.mjs';

export const inScope = (record, actor) =>
  (record.workspaceId === undefined || record.workspaceId === actor.workspaceId) &&
  (record.projectId === undefined || record.projectId === actor.projectId);

const byNode = (a, b) => compare(a.id, b.id);
const byEdge = (a, b) => compare(a.from, b.from) || compare(a.to, b.to) || compare(a.type, b.type);
const hash = text => createHash('sha256').update(text).digest();

export function projectCanvasGraph(ctx) {
  const {state, actor, now} = ctx;
  const graphRevision = state.revision ?? 1;
  const baseline = own(state.snapshots, state.approvedDigest);
  const approved = new Map((baseline?.artifacts ?? []).filter(a => inScope(a, actor)).map(a => [a.id, a.revision]));
  const nodes = new Map();
  const edges = [];
  const add = (id, type, title, status, revision) => {
    if (!nodes.has(id)) nodes.set(id, {id, type, title, status, revision});
  };
  const connect = (from, to, type) => edges.push({from, to, type});
  for (const artifact of values(state.artifacts).filter(a => inScope(a, actor))) {
    const {id, type, title, revision} = artifact;
    add(id, type, title, approved.get(id) === revision ? 'approved' : 'draft', revision);
  }
  for (const {from, to, type} of state.edges ?? []) if (nodes.has(from) && nodes.has(to)) connect(from, to, type);

  const projectId = actor.projectId;
  // Use real IDs for links back to Studio. The scope-qualified synthetic root
  // is separate from the project's editable artifact and specification IDs.
  const root = `project_${hash(JSON.stringify([actor.workspaceId, projectId])).toString('hex')}`;
  add(root, 'project', actor.projectName || state.projectName || 'Workspace project', 'active', graphRevision);
  add('brief', 'specification', 'Specification', baseline?.revision === graphRevision ? 'approved' : 'draft', graphRevision);
  connect(root, 'brief', 'contains');
  for (const {id, type} of nodes.values()) if (type === 'requirement' || type === 'work_package') connect('brief', id, 'contains');
  if (baseline) {
    const id = `approval_${state.approvedDigest}`;
    add(id, 'approval', 'Approved baseline', 'approved', baseline.revision);
    connect('brief', id, 'approved_as');
  }

  for (const plan of values(state.board?.plans)) {
    const {id, revision, specificationDigest} = plan.view;
    const current = Boolean(state.approvedDigest && specificationDigest === state.approvedDigest);
    add(id, 'plan', 'Execution plan', current ? (Object.keys(plan.batches ?? {}).length ? 'released' : 'planned') : 'superseded', revision);
    connect(current && baseline ? `approval_${state.approvedDigest}` : 'brief', id, 'plans');
  }
  const blocked = new Set();
  for (const {view} of values(state.board?.decisions)) if (view.state !== 'answered') {
    for (const id of view.request.blockingCardIds) blocked.add(id);
  }
  for (const card of values(state.board?.cards)) {
    if (card.view.projectId !== projectId) continue;
    const view = board({...ctx, op: 'getCard', params: {projectId, cardId: card.view.id}});
    add(view.id, 'card', view.title, blocked.has(view.id) && view.state === 'waiting' ? 'blocked' : view.state, view.revision);
    connect(view.packageId, view.id, 'materializes');
    const plan = own(state.board.plans, view.planDigest);
    if (plan) connect(plan.view.id, view.id, 'contains');
  }
  for (const item of values(state.board?.decisions)) {
    const {id, revision, request, state: status} = item.view;
    add(id, 'decision', request.title, status === 'snoozed' && item.snooze?.until <= now ? 'open' : status, revision);
    for (const target of request.affected) if (target.type === 'artifact' || target.type === 'card') connect(id, target.id, 'affects');
    for (const cardId of request.blockingCardIds) connect(id, cardId, status === 'answered' ? 'affects' : 'blocks');
  }
  const unique = new Map();
  for (const edge of edges) if (nodes.has(edge.from) && nodes.has(edge.to)) unique.set(JSON.stringify(edge), edge);
  return {nodes: [...nodes.values()].sort(byNode), edges: [...unique.values()].sort(byEdge), graphRevision};
}

// Deterministic initial positions for nodes without saved coordinates. Do not
// use a rank in the current node list or run the layout on GET: introducing a
// card or removing a node must never shift existing nodes. Explicit Arrange
// accepts quantized coordinates proposed by the shared client layout adapter.
const lanes = ['project', 'specification', 'approval', 'note', 'requirement', 'acceptance', 'work_package', 'plan', 'card', 'decision'];
export function baselinePosition(id, type) {
  const hashBytes = hash(id);
  const lane = lanes.indexOf(type) + 1;
  if (type === 'project' || type === 'specification') return {id, x: (lane - 1) * 320, y: 0, pinned: false};
  return {id, x: 640 + ((lane - 3) * 3 + hashBytes.readUInt16BE(0) % 3) * 280,
    y: (hashBytes.readUInt16BE(2) % 48) * 112, pinned: false};
}
