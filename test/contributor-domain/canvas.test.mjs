import assert from 'node:assert/strict';
import test from 'node:test';
import {board} from '../../apps/api/board/index.mjs';
import {studio} from '../../apps/api/studio.mjs';
import {authorizeCanvas, applyCanvasProposal, mutateCanvas, readCanvas} from '../../apps/api/contributor/canvas.mjs';
import {MAX_UNDO_PREVIEW_BYTES} from '../../apps/api/contributor/canvas-input.mjs';

const scopes = ['workspace:read', 'spec:approve', 'plan:edit', 'proposal:apply', 'batch:release', 'card:claim', 'decision:request', 'decision:answer'];
function context() {
  const events = [];
  return {state: {}, params: {projectId: 'synthetic_project'}, actor: {actorId: 'leader', actorType: 'human',
    role: 'owner', deviceId: 'synthetic_device', workspaceId: 'synthetic_workspace', projectId: 'synthetic_project', scopes},
    now: Date.parse('2026-01-01T00:00:00Z'), watermark: '0', events, emit(...event) { events.push(event); }};
}
const command = (ctx, value, via = 'human', expectedRevision = readCanvas(ctx).revision) =>
  mutateCanvas({...ctx, body: {expectedRevision, via, command: value}});
const add = (text = 'Synthetic note', type = 'note') => ({kind: 'add', type, text, x: 1, y: -2, width: 120, height: 80});
const actor = (ctx, role, actorId = role, permissions = ['workspace:read']) =>
  ({...ctx, actor: {...ctx.actor, role, actorId, scopes: permissions}});
const spec = ctx => studio({...ctx, op: 'listSpecifications'}).items[0];
const piUndo = ({revision, graphRevision, undoPreview: {historyId, inverseDigest}}) => ({
  expectedRevision: revision, expectedGraphRevision: graphRevision, via: 'pi', command: {kind: 'undo', historyId, inverseDigest},
});
function approve(ctx) {
  const draft = spec(ctx);
  return studio({...ctx, op: 'approveSpecification', params: {...ctx.params, specificationId: 'brief'},
    body: {expectedRevision: draft.revision, snapshotDigest: draft.digest}});
}

test('normalized sketch commands, cross-editor CAS, attribution, cascades, and undo restores with a new revision', () => {
  const ctx = context();
  const initial = readCanvas(ctx);
  assert.equal(initial.revision, 1);
  assert.equal(ctx.state.canvas, undefined);
  ctx.watermark = '20';
  const contributor = actor(ctx, 'contributor');
  const first = command(contributor, add('Synthetic note'), 'pi');
  const [note] = first.elements;
  assert.equal(first.watermark, '21');
  assert.deepEqual(ctx.events.at(-1), ['artifact.updated', 'canvas', 2]);
  assert.equal(first.history[0].actorId, 'contributor');
  assert.equal(first.history[0].via, 'pi');
  assert.equal(ctx.state.canvas.history[0].at, ctx.now);
  assert.throws(() => command(ctx, add(), 'human', 1), {status: 409, code: 'stale_revision'});
  const second = command(ctx, add('', 'ellipse'));
  const ellipse = second.elements.find(e => e.type === 'ellipse');
  const third = command(ctx, {...add('', 'arrow'), from: note.id, to: ellipse.id});
  assert.equal(readCanvas(contributor).history[0].undoable, false, 'foreign arrow protects endpoint from an inverse delete');
  const fourth = command(contributor, {kind: 'update', id: note.id, patch: {text: 'edited', group: 'batch_1', width: 92}});
  assert.equal(fourth.elements.find(e => e.id === note.id).group, 'batch_1');
  const removed = command(ctx, {kind: 'remove', id: note.id});
  assert.deepEqual(removed.elements.map(e => e.id), [ellipse.id]);
  assert.throws(() => command(contributor, {kind: 'update', id: note.id, patch: {x: 21}}), {status: 404});
  assert.throws(() => command(contributor, {kind: 'undo', historyId: removed.history.at(-1).id}), {status: 403});
  const restored = command(ctx, {kind: 'undo', historyId: removed.history.at(-1).id});
  assert.equal(restored.elements.length, third.elements.length);
  assert.ok(restored.elements.find(e => e.id === note.id).revision > fourth.elements.find(e => e.id === note.id).revision);
  const ownUndo = command(contributor, {kind: 'undo', historyId: fourth.history.at(-1).id});
  assert.equal(ownUndo.elements.find(e => e.id === note.id).text, note.text);
  assert.equal(ownUndo.graphRevision, initial.graphRevision);
});

test('strict commands, scoped roles, pinned layout and independent positions', () => {
  const ctx = context(), initial = readCanvas(ctx);
  const [a, b] = initial.nodes.map(n => n.id);
  const pin = command(ctx, {kind: 'position', id: a, x: 100, y: 150, pinned: true});
  const result = command(ctx, {kind: 'arrange', positions: [{id: a, x: -10, y: 20}, {id: b, x: 3, y: 4}]}, 'pi');
  assert.deepEqual(result.positions.find(p => p.id === a), pin.positions.find(p => p.id === a));
  assert.deepEqual(result.positions.find(p => p.id === b), {id: b, x: 3, y: 4, pinned: false});
  const candidates = [{...add(), x: 0.5}, {...add(), width: Infinity}, {...add(), height: 0},
    {...add(), appState: {}}, add('<img>'), add('Resource: https://example.invalid/'), add('See //example.invalid'),
    {kind: 'update', id: '__proto__', patch: {x: 0}}, {kind: 'update', id: 'missing', patch: {}},
    {kind: 'update', id: a, patch: JSON.parse('{"__proto__": {}}')},
    {kind: 'arrange', positions: [{id: a, x: 1, y: 1}, {id: a, x: 2, y: 1}]}];
  const saved = structuredClone(ctx.state);
  for (const proposal of candidates) assert.throws(() => command(ctx, proposal, 'pi'), {status: 422});
  assert.throws(() => command(ctx, {kind: 'position', id: 'missing', x: 1, y: 2, pinned: false}), {status: 404});
  assert.throws(() => command(ctx, {...add('', 'arrow'), from: a, to: b}), {status: 404});
  assert.deepEqual(ctx.state, saved);
  for (const role of ['reviewer', 'observer']) {
    const session = actor(ctx, role);
    assert.deepEqual(readCanvas(session).capabilities, {edit: false, facilitate: false});
    assert.throws(() => command(session, add()), {status: 403});
  }
  assert.throws(() => readCanvas({...ctx, actor: {...ctx.actor, actorType: 'agent'}}), {status: 403});
  assert.throws(() => readCanvas({...ctx, actor: {...ctx.actor, deviceId: null}}), {status: 403});
  assert.throws(() => readCanvas({...ctx, params: {projectId: 'different_project'}}), {status: 404});
  const inv = command(ctx, {kind: 'undo', historyId: result.history.at(-1).id});
  assert.deepEqual(inv.positions, pin.positions);
  for (const restricted of [actor(ctx, 'contributor'), actor(ctx, 'director', 'director', ['workspace:read', 'proposal:apply'])]) {
    assert.throws(() => authorizeCanvas({...restricted, body: {expectedRevision: 1, via: 'pi', command: {kind: 'promote', id: 'not_real'}}}, true), {status: 403});
    assert.throws(() => authorizeCanvas({...restricted, body: {expectedRevision: 1, via: 'pi', command: {kind: 'proposeEdge', from: a, to: b, type: 'decorative', graphRevision: 1}}}, true), {status: 403});
    assert.throws(() => authorizeCanvas({...restricted, body: {expectedRevision: 1, expectedGraphRevision: initial.graphRevision,
      via: 'pi', command: {kind: 'undo', historyId: result.history.at(-1).id, inverseDigest: '0'.repeat(64)}}}, true), {status: 403});
  }
});

test('a graph edit between preview and send invalidates the reviewed promotion even if the sketch is unchanged', () => {
  const ctx = context();
  const scene = command(ctx, add('Confirmed later'));
  const body = {expectedRevision:scene.revision, expectedGraphRevision:scene.graphRevision, via:'pi', command:{kind:'promote', id:scene.elements[0].id}};
  studio({...ctx, op:'studioSample', body:{}});
  assert.equal(readCanvas(ctx).revision, scene.revision);
  const before = structuredClone(ctx.state);
  assert.throws(() => mutateCanvas({...ctx, body}), {status:409, code:'stale_revision'});
  assert.deepEqual(ctx.state, before);
});

test('Pi Undo previews exact transitive arrow restores and authorizes and binds the reviewed inverse independently', () => {
  const ctx = context(), contributor = actor(ctx, 'contributor');
  const [note] = command(ctx, add('Private historical label')).elements;
  const rect = command(ctx, add('Other', 'rectangle')).elements.find(e => e.type === 'rectangle');
  const link = command(ctx, {...add('Link', 'arrow'), from: note.id, to: rect.id}).elements.find(e => e.type === 'arrow');
  const intact = command(ctx, {...add('Nested link', 'arrow'), from: link.id, to: rect.id});
  const nested = intact.elements.find(e => e.from === link.id);
  const removed = command(contributor, {kind: 'remove', id: note.id});
  assert.equal(removed.undoPreview, undefined, 'private changes are never stored in command receipts');
  const viewed = readCanvas(ctx), body = piUndo(viewed);
  const expected = intact.elements.filter(e => [note.id, link.id, nested.id].includes(e.id)).map(e =>
    ({map: 'elements', id: e.id, before: null, after: {...e, revision: removed.revision + 1}}));
  assert.deepEqual(viewed.undoPreview.changes, expected);
  for (const reader of [actor(ctx, 'observer', ctx.actor.actorId), actor(ctx, 'reviewer'), actor(ctx, 'contributor', 'unrelated')]) {
    const scene = readCanvas(reader);
    assert.equal(scene.undoPreview, undefined);
    assert.ok(!JSON.stringify(scene).includes(note.text));
    assert.throws(() => authorizeCanvas({...reader, body}, true), {status: 403});
    assert.throws(() => mutateCanvas({...reader, body}), {status: 403});
  }
  assert.throws(() => mutateCanvas({...contributor, body}), {status: 409, code: 'stale_undo'}, 'a different actor needs their own review');
  assert.throws(() => mutateCanvas({...ctx, body: {...body, expectedGraphRevision: body.expectedGraphRevision + 1}}), {status: 409, code: 'stale_revision'});
  assert.throws(() => mutateCanvas({...ctx, body: {...body, expectedRevision: body.expectedRevision - 1}}), {status: 409, code: 'stale_revision'});
  assert.throws(() => mutateCanvas({...ctx, body: {...body, command: {...body.command, inverseDigest: '0'.repeat(64)}}}), {status: 409, code: 'stale_undo'});
  assert.throws(() => mutateCanvas({...ctx, body: {...body, command: {kind: 'undo', historyId: body.command.historyId}}}), {status: 422});
  const restored = mutateCanvas({...ctx, body});
  assert.deepEqual(ctx.state.canvas.history.at(-1).delta, expected);
  assert.deepEqual(restored.elements.filter(e => e.id !== rect.id), expected.map(c => c.after));
  assert.equal(restored.undoPreview, undefined);
  const arrowUndo = readCanvas(ctx);
  assert.deepEqual(arrowUndo.undoPreview.changes, [{map: 'elements', id: nested.id,
    before: expected.find(c => c.id === nested.id).after, after: null}], 'shows actual current record, not the historical add revision');
  assert.ok(!mutateCanvas({...ctx, body: piUndo(arrowUndo)}).elements.some(e => e.id === nested.id));
});

test('Pi Undo previews saved positions and fallback coordinates and rejects a concurrent graph revision', () => {
  const ctx = context();
  const baseline = readCanvas(ctx);
  const [a, b] = baseline.positions;
  command(ctx, {kind: 'position', id: a.id, x: 100, y: 150, pinned: false});
  const before = readCanvas(ctx);
  const arranged = command(ctx, {kind: 'arrange', positions: [{id: a.id, x: -10, y: 20}, {id: b.id, x: 3, y: 4}]});
  const preview = readCanvas(ctx);
  assert.deepEqual(preview.undoPreview.changes, [
    {map: 'positions', id: a.id, before: arranged.positions[0], after: before.positions[0]},
    {map: 'positions', id: b.id, before: arranged.positions[1], after: null, defaultPosition: b},
  ]);
  studio({...ctx, op: 'studioSample', body: {}});
  assert.equal(readCanvas(ctx).revision, preview.revision);
  assert.throws(() => mutateCanvas({...ctx, body: piUndo(preview)}), {status: 409, code: 'stale_revision'});
  const current = readCanvas(ctx);
  const inverse = mutateCanvas({...ctx, body: piUndo(current)});
  assert.deepEqual(inverse.positions.filter(p => [a.id, b.id].includes(p.id)), before.positions);
  assert.equal(Object.hasOwn(ctx.state.canvas.positions, b.id), false);
});

test('Undo exposes one bounded preview and refuses an oversized inverse without partially applying it', () => {
  const ctx = context();
  const p = command(ctx, add());
  const candidate = ctx.state.canvas.history.at(-1);
  assert.ok(Buffer.byteLength(JSON.stringify(readCanvas(ctx).undoPreview)) < MAX_UNDO_PREVIEW_BYTES);
  // Simulate a historical oversized record (today's input/history limits make this unreachable).
  candidate.delta[0].before = {...p.elements[0], text: 'x'.repeat(MAX_UNDO_PREVIEW_BYTES)};
  assert.equal(readCanvas(ctx).undoPreview, undefined);
  assert.throws(() => mutateCanvas({...ctx, body: {expectedRevision: p.revision, expectedGraphRevision: p.graphRevision,
    via: 'pi', command: {kind: 'undo', historyId: candidate.id, inverseDigest: '0'.repeat(64)}}}), {status: 409, code: 'stale_undo'});
  assert.equal(ctx.state.canvas.history.at(-1).id, candidate.id);
  assert.equal(ctx.state.canvas.revision, p.revision);
});

test('real board, approval and decision states project coherently; membership and ordering never reflow old nodes', () => {
  const ctx = context();
  studio({...ctx, op: 'studioSample', body: {}});
  const draft = readCanvas(ctx), node = (v, id) => v.nodes.find(n => n.id === id);
  assert.equal(node(draft, 'marker').status, 'draft');
  assert.equal(draft.nodes.find(n => n.type === 'decision').status, 'open');
  const approved = approve(ctx);
  const approvedCanvas = readCanvas(ctx);
  assert.equal(node(approvedCanvas, 'marker').status, 'approved');
  assert.equal(node(approvedCanvas, 'brief').status, 'approved');
  assert.equal(approvedCanvas.approvedDigest, approved.digest);
  assert.deepEqual(approvedCanvas.positions.filter(p => draft.nodes.some(n => n.id === p.id)), draft.positions);
  const plan = studio({...ctx, op: 'studioPlan', body: {}});
  const batch = board({...ctx, op: 'releaseBatch', params: {...ctx.params, planId: `plan_${plan.planDigest}`, batchId: 'batch_fixture'},
    body: {planDigest: plan.planDigest, expectedRevision: 1, wave: 1}});
  const [cardId] = batch.cardIds;
  const ready = readCanvas(ctx);
  assert.equal(node(ready, cardId).status, 'ready');
  assert.ok(ready.edges.some(e => e.type === 'materializes' && e.to === cardId));
  const decision = board({...ctx, op: 'createDecision', body: {kind: 'product', title: 'Synthetic question', context: 'Wait for a decision.',
    affected: [{type: 'card', id: cardId, revision: 1}], blockingCardIds: [cardId], evidenceIds: [], ownerRole: 'owner',
    options: [{id: 'answer', label: 'Continue', consequence: 'Resume the waiting card.'}]}});
  const blocked = readCanvas(ctx);
  assert.equal(node(blocked, cardId).status, 'blocked');
  assert.ok(blocked.edges.some(e => e.type === 'blocks' && e.from === decision.id && e.to === cardId));
  board({...ctx, op: 'answerDecision', params: {...ctx.params, decisionId: decision.id},
    body: {expectedRevision: 1, choiceId: 'answer', scope: 'card', direction: 'Synthetic decision.'}});
  const again = readCanvas(ctx);
  assert.equal(node(again, cardId).status, 'ready');
  assert.equal(node(again, decision.id).status, 'answered');
  assert.ok(!again.edges.some(e => e.type === 'blocks' && e.from === decision.id));
  assert.deepEqual(again.positions, blocked.positions);
  const attempt = board({...ctx, op: 'claimCard', params: {...ctx.params, cardId},
    body: {expectedRevision: node(again, cardId).revision}});
  const claimed = readCanvas(ctx);
  assert.equal(node(claimed, cardId).status, 'active');
  assert.deepEqual(claimed.positions, again.positions);
  const expired = readCanvas({...ctx, now: Date.parse(attempt.leaseExpiresAt) + 1});
  assert.equal(node(expired, cardId).status, 'ready');
  assert.deepEqual(expired.positions, claimed.positions);
  ctx.state.artifacts = Object.fromEntries(Object.entries(ctx.state.artifacts).reverse());
  ctx.state.edges.reverse();
  assert.deepEqual(readCanvas(ctx), claimed);
  delete ctx.state.artifacts.field_check;
  const less = readCanvas(ctx);
  assert.deepEqual(less.positions, claimed.positions.filter(p => p.id !== 'field_check'));
  assert.ok(!less.edges.some(e => e.from === 'field_check' || e.to === 'field_check'));
});

test('staged edges and sketches apply separately; stale sources, cycles and graph revisions are rejected', () => {
  const ctx = context();
  studio({...ctx, op: 'studioSample', body: {}});
  const approved = approve(ctx);
  const immutable = structuredClone(ctx.state.snapshots);
  const edge = {kind: 'proposeEdge', from: 'guide', to: 'marker', type: 'depends_on', graphRevision: approved.revision};
  const edgeStaged = command(ctx, edge, 'pi');
  const [ep] = Object.values(ctx.state.proposals);
  assert.deepEqual(ep.changes, [{type: 'propose_edge', from: edge.from, to: edge.to, relation: edge.type, graphRevision: approved.revision}]);
  assert.ok(!edgeStaged.edges.some(e => e.from === 'guide' && e.to === 'marker'));
  assert.throws(() => command(ctx, {...edge, from: 'marker', to: 'pilot'}), {status: 422, code: 'dependency_cycle'});
  assert.throws(() => command(ctx, {...edge, from: 'field_note'}), {status: 422, code: 'invalid_edge_endpoints'});
  assert.throws(() => applyCanvasProposal(actor(ctx, 'contributor'), ep), {status: 403});
  applyCanvasProposal(ctx, ep);
  assert.equal(ep.state, 'accepted');
  assert.ok(ctx.state.edges.some(e => e.from === 'guide' && e.to === 'marker' && e.type === 'depends_on'));
  assert.throws(() => command(ctx, edge), {status: 409, code: 'stale_revision'});
  const sketch = command(ctx, add('New requirement')).elements[0];
  command(ctx, {kind: 'promote', id: sketch.id});
  const stale = Object.values(ctx.state.proposals).at(-1);
  assert.deepEqual(stale.sourceIds, [sketch.id]);
  assert.equal(stale.changes[0].sourceRevision, sketch.revision);
  command(ctx, {kind: 'update', id: sketch.id, patch: {text: 'Rephrased'}});
  assert.throws(() => applyCanvasProposal(ctx, stale), {status: 409, code: 'stale_proposal_source'});
  command(ctx, {kind: 'promote', id: sketch.id});
  const p = Object.values(ctx.state.proposals).at(-1);
  applyCanvasProposal(ctx, p);
  const created = Object.values(ctx.state.artifacts).find(a => a.title === 'Rephrased');
  assert.deepEqual(created.provenanceIds, [sketch.id]);
  assert.equal(created.content.source.proposalId, p.id);
  assert.ok(!ctx.state.edges.some(e => e.to === sketch.id));
  assert.deepEqual(ctx.state.snapshots, immutable);
  assert.equal(ctx.state.approvedDigest, approved.digest);
});

for (const via of ['human', 'pi']) test(`typed legacy graph operations stage with ${via} attribution and require separate apply`, () => {
  const ctx = context();
  studio({...ctx, op: 'studioSample', body: {}});
  const approved = approve(ctx);
  const snapshots = structuredClone(ctx.state.snapshots);
  const work = {priority: 10, verification: 'Verify the label.', handoff: 'Attach the report.', ownedPaths: ['report/'],
    resources: ['room/map'], capabilities: ['documentation'], effortMinutes: 30, gate: null};
  const payload = action => ({kind: 'proposeGraph', action: {expectedRevision: ctx.state.revision, ...action}});
  const propose = action => {
    const oldGraph = structuredClone([ctx.state.revision, ctx.state.artifacts, ctx.state.edges]);
    const result = command(ctx, payload(action), via);
    assert.deepEqual([ctx.state.revision, ctx.state.artifacts, ctx.state.edges], oldGraph);
    assert.equal(result.history.at(-1).via, via);
    assert.equal(result.history.at(-1).undoable, false);
    assert.deepEqual(ctx.state.snapshots, snapshots);
    return Object.values(ctx.state.proposals).at(-1);
  };
  const create = {action: 'createArtifact', type: 'work_package', title: 'Publish synthetic report', text: 'Report the findings.', work};
  const createProposal = propose(create);
  const [planned] = createProposal.changes;
  assert.equal(planned.type, 'graph_operation');
  assert.equal(planned.graphRevision, approved.revision);
  assert.deepEqual(planned.action, {expectedRevision: approved.revision, ...create});
  assert.deepEqual(planned.affectedIds, []);
  assert.equal(planned.before.artifact, null);
  assert.equal(planned.after.artifact.id, null);
  assert.deepEqual(planned.after.artifact.work, {...work, requirements: [], acceptance: []});
  assert.throws(() => applyCanvasProposal(actor(ctx, 'contributor'), createProposal), {status: 403});
  applyCanvasProposal(ctx, createProposal);
  const art = Object.values(ctx.state.artifacts).find(a => a.title === create.title);

  const update = {action: 'updateArtifact', artifactId: art.id, title: 'Publish revised report', text: 'Include the accessible labels.',
    work: {...work, priority: 1, gate: 'check_report'}};
  const updateProposal = propose(update);
  const staleUpdate = propose(update);
  assert.deepEqual(updateProposal.sourceIds, [art.id]);
  assert.equal(updateProposal.changes[0].before.artifact.title, create.title);
  assert.equal(updateProposal.changes[0].after.artifact.work.gate, 'check_report');
  const differentEffect = structuredClone(updateProposal);
  differentEffect.changes[0].action.title = 'Never reviewed';
  assert.throws(() => applyCanvasProposal(ctx, differentEffect), {status: 409, code: 'stale_proposal'});
  const differentSources = {...updateProposal, sourceIds: []};
  assert.throws(() => applyCanvasProposal(ctx, differentSources), {status: 409, code: 'stale_proposal'});
  assert.equal(ctx.state.artifacts[art.id].title, create.title);
  applyCanvasProposal(ctx, updateProposal);
  assert.equal(ctx.state.artifacts[art.id].title, update.title);
  assert.throws(() => applyCanvasProposal(ctx, staleUpdate), {status: 409, code: 'stale_proposal'});

  const edge = {from: art.id, to: 'quiet_path', type: 'implements'};
  const addition = propose({action: 'addEdge', ...edge});
  assert.deepEqual(addition.changes[0].affectedIds, [art.id, 'quiet_path'].sort());
  assert.equal(addition.changes[0].before.edge, null);
  assert.deepEqual(addition.changes[0].after.edge, edge);
  assert.deepEqual(addition.changes[0].after.artifacts[0].requirements, ['quiet_path']);
  applyCanvasProposal(ctx, addition);
  assert.deepEqual(ctx.state.artifacts[art.id].content.work.requirements, ['quiet_path']);

  const deletion = propose({action: 'removeEdge', ...edge});
  assert.deepEqual(deletion.changes[0].before.edge, edge);
  assert.equal(deletion.changes[0].after.edge, null);
  assert.deepEqual(deletion.changes[0].after.artifacts[0].requirements, []);
  applyCanvasProposal(ctx, deletion);
  assert.deepEqual(ctx.state.artifacts[art.id].content.work.requirements, []);
  assert.ok(!ctx.state.edges.some(e => e.from === art.id));
  assert.deepEqual(ctx.state.snapshots, snapshots);

  const saved = structuredClone(ctx.state);
  assert.throws(() => command(ctx, payload({action: 'addEdge', from: 'marker', to: 'pilot', type: 'depends_on'}), via),
    {status: 422, code: 'dependency_cycle'});
  assert.throws(() => command(ctx, payload({action: 'removeEdge', ...edge}), via), {status: 404});
  assert.throws(() => command(ctx, payload({...update, patch: {title: 'No raw patch'}}), via), {status: 422});
  assert.throws(() => command(ctx, payload({...update, work: {...work, requirements: ['quiet_path']}}), via), {status: 422});
  assert.equal(readCanvas(ctx).approvedDigest, approved.digest);
  assert.deepEqual(ctx.state, saved);
  assert.throws(() => authorizeCanvas({...actor(ctx, 'contributor'), body: {expectedRevision: 1, via, command: payload(create)}}, true),
    {status: 403, code: 'facilitator_required'});
});
