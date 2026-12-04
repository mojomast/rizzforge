import assert from 'node:assert/strict';

// The fixtures review proposals created on a Go-prepared installation.
process.env.RIZZFORGE_GO_GRANT_ID = 'relations-fixture';
delete process.env.RIZZFORGE_GO_SELECTOR;
import test from 'node:test';
import { graph, MAX_GRAPH_EDGES } from '../../apps/api/graph.mjs';
import { actor, fixture, verifies } from './fixture.mjs';

test('Go rejects a drifted graph even when all selected artifact revisions still match', async () => {
  const { state, proposal, body, apply } = fixture();
  const expectedGraphRevision = state.revision;
  graph({ op: 'studioGraph', state, actor, params: { projectId: actor.projectId }, emit() {},
    body: { ...verifies('already'), action: 'removeEdge', expectedRevision: state.revision } });
  const afterEdit = structuredClone(state);
  await assert.rejects(apply({ ...body, expectedGraphRevision }), { status: 409, code: 'stale_graph_revision' });
  assert.deepEqual(state, afterEdit);
  await apply({ ...body, expectedGraphRevision: state.revision });
  assert.equal(proposal.state, 'accepted');
  assert.deepEqual(state.edges, [...afterEdit.edges, verifies('already'), verifies('new_check')]);
});

function fillGraph(state, length) {
  // Unique decorative edges, none of which count as a verifies link.
  const from = Array.from({ length: 90 }, (_, i) => `node_${i}`);
  for (const id of from) state.artifacts[id] = { id, type: 'note', revision: 1, title: id, content: { text: id } };
  for (const a of from) for (const b of from) {
    if (state.edges.length === length) return;
    if (a !== b) state.edges.push({ type: 'decorative', from: a, to: b });
  }
}

test('capacity uses only genuinely new verifies edges and leaves history untouched', async () => {
  assert.equal(MAX_GRAPH_EDGES, 8000);
  const { state, body, apply } = fixture();
  fillGraph(state, MAX_GRAPH_EDGES - 1);
  state.artifacts.work = { id: 'work', type: 'work_package', revision: 1, content: { traceFromEdges: true,
    work: { requirements: ['path'], acceptance: ['already', 'human'] } } };
  state.edges[4] = { type: 'implements', from: 'work', to: 'path' };
  const snapshot = { artifacts: Object.values(state.artifacts), edges: state.edges };
  const before = structuredClone(snapshot);
  await apply({ ...body, expectedGraphRevision: state.revision });
  assert.equal(state.edges.length, MAX_GRAPH_EDGES);
  assert.deepEqual(state.edges.filter(edge => edge.type === 'verifies'), [...before.edges.slice(0, 3), verifies('new_check')]);
  assert.deepEqual(state.artifacts.work.content.work.acceptance, ['already', 'human', 'new_check']);
  assert.deepEqual(snapshot, before);
});

test('at 8000 edges, new links are denied atomically but duplicates-only legacy Apply works', async () => {
  const denied = fixture();
  fillGraph(denied.state, MAX_GRAPH_EDGES);
  const before = structuredClone(denied.state);
  await assert.rejects(denied.apply({ ...denied.body, expectedGraphRevision: denied.state.revision }), { status: 422, code: 'graph_capacity' });
  assert.deepEqual(denied.state, before);
  const legacy = fixture(['already']);
  fillGraph(legacy.state, MAX_GRAPH_EDGES);
  const beforeEdges = structuredClone(legacy.state.edges);
  await legacy.apply(legacy.body);
  assert.equal(legacy.proposal.state, 'accepted');
  assert.equal(legacy.state.artifacts.path.content.text, 'Mark every turn.');
  assert.deepEqual(legacy.state.edges, beforeEdges);
});
