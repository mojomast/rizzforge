import assert from 'node:assert/strict';
import test from 'node:test';
import {graph, authorizeGraph} from '../../apps/api/graph.mjs';
import {board} from '../../apps/api/board/index.mjs';
import {studio, verifyRelease} from '../../apps/api/studio.mjs';
import {digest} from '../../apps/api/store.mjs';

const params = {projectId: 'graph_project'};
const actor = {actorId: 'planner', actorType: 'human', workspaceId: 'workspace', projectId: params.projectId,
  role: 'owner', scopes: ['workspace:read', 'plan:edit', 'spec:approve', 'batch:release']};
const work = {priority: 10, verification: 'Check the accessible label.', handoff: 'Attach observations.',
  ownedPaths: ['guide/'], resources: ['review/audio'], capabilities: ['documentation'], effortMinutes: 30, gate: null};

function harness() {
  const state = {}, events = [];
  const emit = (...args) => events.push(args);
  const ctx = {state, actor, params, emit, now: 1700000000000, op: 'studioGraph'};
  const edit = body => graph({...ctx, body: {expectedRevision: state.revision ?? 1, ...body}});
  const create = (type, title, extra) => edit({action: 'createArtifact', type, title, text: 'Human-written description.', ...extra}).artifact;
  const link = (type, from, to, action = 'addEdge') => edit({action, type, from: from.id, to: to.id});
  const call = (op, body, more) => {
    const c = {...ctx, op, body, params: {...params, ...more}};
    verifyRelease(c);
    return studio(c) ?? board(c);
  };
  const approve = () => {
    const spec = call('studioView').specification;
    return call('approveSpecification', {expectedRevision: spec.revision, snapshotDigest: spec.digest}, {specificationId: spec.id});
  };
  return {state, ctx, events, edit, create, link, call, approve};
}

test('an ordinary empty project can author, approve, compile and release its own work', () => {
  const {state, create, link, edit, call, approve} = harness();
  assert.deepEqual(call('studioView').artifacts, []);
  const source = create('note', 'Library study');
  const requirement = create('requirement', 'Label every map');
  const acceptance = create('acceptance', 'Read each map label by keyboard');
  const first = create('work_package', 'Write the labels', {work});
  const second = create('work_package', 'Document the labels', {work: {...work, ownedPaths: ['docs/'], gate: 'review_docs'}});
  assert.match(first.id, /^[a-f0-9-]{36}$/);
  assert.notEqual(first.id, second.id);
  link('derived_from', requirement, source);
  link('verifies', acceptance, requirement);
  for (const a of [first, second]) link('implements', a, requirement);
  link('depends_on', second, first);
  const updated = edit({action: 'updateArtifact', artifactId: first.id, title: 'Publish labels', text: 'New text.', work: {...work, priority: 1}}).artifact;
  assert.equal(updated.id, first.id);
  assert.deepEqual(updated.content.work.requirements, [requirement.id]);
  assert.deepEqual(updated.content.work.acceptance, [acceptance.id]);
  assert.deepEqual(state.artifacts[requirement.id].provenanceIds, [source.id]);
  assert.throws(() => call('studioPlan', {}), {status: 409, code: 'approval_required'});

  const old = approve();
  const oldSnap = call('studioHistory', undefined, {digest: old.digest});
  const oldBytes = JSON.stringify(oldSnap);
  const before = call('studioPlan', {});
  assert.deepEqual(before.waves, [{index: 1, packages: [first.id], gates: []}, {index: 2, packages: [second.id], gates: ['review_docs']}]);

  // The backwards decorative arrow neither creates a cycle nor affects wave order.
  link('decorative', first, second);
  assert.equal(call('studioView').specification.state, 'draft');
  assert.throws(() => link('depends_on', first, second), {status: 422, code: 'dependency_cycle'});
  link('verifies', acceptance, requirement, 'removeEdge');
  assert.deepEqual(state.artifacts[first.id].content.work.acceptance, []);
  link('verifies', acceptance, requirement);
  link('implements', first, requirement, 'removeEdge');
  assert.deepEqual(state.artifacts[first.id].content.work.requirements, []);
  link('implements', first, requirement);
  assert.equal(JSON.stringify(call('studioHistory', undefined, {digest: old.digest})), oldBytes);
  assert.notEqual(approve().digest, old.digest);
  const after = call('studioPlan', {});
  assert.deepEqual(after.waves, before.waves);
  const plan = call('listPlans').items.find(p => p.manifest.planDigest === after.planDigest);
  assert.ok(plan);
  const release = {expectedRevision: plan.revision, planDigest: after.planDigest, wave: 1};
  const target = {planId: plan.id, batchId: 'wave_1'};
  const materialized = call('releaseBatch', release, target);
  assert.equal(materialized.cardIds.length, 1);
  assert.deepEqual(call('releaseBatch', release, target), materialized);
  assert.throws(() => call('releaseBatch', {...release, wave: 2}, {...target, batchId: 'wave_2'}), {status: 409, code: 'wave_blocked'});
  assert.equal(call('studioView').fixture, false);
  assert.deepEqual(call('listReadyCards').items.map(c => c.id), materialized.cardIds);
});

test('rejects stale, foreign, malformed and unauthorized mutations without side effects', () => {
  const {ctx, state, events, create, edit, link} = harness();
  const r = create('requirement', 'Read labels'), a = create('acceptance', 'Observe reader');
  const s = digest(state), n = events.length;
  for (const [body, error] of [
    [{action: 'createArtifact', expectedRevision: 1, type: 'requirement', title: 'Unused', text: 'Unused'}, {status: 409, code: 'stale_revision'}],
    [{action: 'createArtifact', type: 'note', title: 'Untrusted', text: 'Test', id: 'x'}, {status: 422}],
    [{action: 'createArtifact', type: 'requirement', title: 'a'.repeat(257), text: 'Test'}, {status: 422}],
    [{action: 'updateArtifact', artifactId: a.id, type: 'requirement', title: 'Type swap', text: 'Test'}, {status: 422}],
    [{action: 'addEdge', type: 'verifies', from: a.id, to: 'external'}, {status: 404}],
    [{action: 'addEdge', type: 'verifies', from: a.id, to: 'constructor'}, {status: 404}],
    [{action: 'addEdge', type: 'verifies', from: r.id, to: a.id}, {status: 422, code: 'invalid_edge_endpoints'}],
    [{action: 'addEdge', type: 'toString', from: r.id, to: a.id}, {status: 422}],
    [{action: 'removeEdge', type: 'verifies', from: a.id, to: r.id}, {status: 404}],
    [{action: 'createArtifact', type: 'work_package', title: 'Package', text: 'Test', work: {...work, requirements: [r.id]}}, {status: 422}],
    [{action: 'createArtifact', type: 'work_package', title: 'Package', text: 'Test', work: {...work, ownedPaths: ['repo/../escape']}}, {status: 422}],
    [{action: 'createArtifact', type: 'work_package', title: 'Package', text: 'Test', work: {...work, resources: ['db', 'DB/migrate']}}, {status: 422}],
    [{action: 'createArtifact', type: 'work_package', title: 'Package', text: 'Test', work: {...work, capabilities: Array.from({length: 129}, (_, i) => `c${i}`)}}, {status: 422}],
  ]) assert.throws(() => edit(body), error);
  const body = {action: 'addEdge', type: 'verifies', from: a.id, to: r.id, expectedRevision: state.revision};
  for (const [testCtx, status] of [
    [{...ctx, params: {projectId: 'other'}}, 404],
    [{...ctx, actor: {...actor, role: 'observer'}}, 403],
    [{...ctx, actor: {...actor, actorType: 'agent'}}, 403],
    [{...ctx, actor: {...actor, scopes: ['workspace:read']}}, 403],
  ]) {
    assert.throws(() => graph({...testCtx, body}), {status});
    assert.throws(() => authorizeGraph(testCtx), {status});
  }
  assert.equal(digest(state), s);
  assert.equal(events.length, n);
  link('verifies', a, r);
  assert.throws(() => link('verifies', a, r), {status: 409, code: 'duplicate_edge'});
});

test('validates multi-hop dependencies, but removal permits a new direction', () => {
  const {create, link, events, state} = harness();
  const [a, b, c] = ['A', 'B', 'C'].map(title => create('work_package', title, {work}));
  link('depends_on', a, b);
  link('depends_on', b, c);
  const checkpoint = digest(state), n = events.length;
  assert.throws(() => link('depends_on', c, a), {status: 422, code: 'dependency_cycle'});
  assert.throws(() => link('depends_on', a, a), {status: 422, code: 'dependency_cycle'});
  assert.equal(digest(state), checkpoint);
  assert.equal(events.length, n);
  link('depends_on', b, c, 'removeEdge');
  assert.doesNotThrow(() => link('depends_on', c, a));
});
