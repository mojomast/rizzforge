import assert from 'node:assert/strict';
import test from 'node:test';
import { prepareGoPlan, verifyGoPlanSources, buildGoProposal } from '../../apps/api/pi/go-plan.mjs';
import { suggestCanvasRequest } from '../../apps/planner/test-worker/chat-canvas.mjs';
import { authorizeConversation } from '../../apps/api/contributor/conversation.mjs';

const actor = { workspaceId: 'garden', projectId: 'evening' };
const sources = { requirement: { id: 'quiet_path', revision: 1 }, acceptance: [{ id: 'field_check', revision: 2 }] };
const record = (id, type, revision, title, text) => ({ id, type, revision, title, content: { text, internal: 'unselected metadata' } });
const garden = () => ({ artifacts: {
  quiet_path: record('quiet_path', 'requirement', 1, 'Dusk route', 'Provide a quiet route.'),
  field_check: record('field_check', 'acceptance', 2, 'Find the markers', 'Visitors can find every marker.'),
  private_note: record('private_note', 'note', 1, 'Unselected title', 'Unselected body.'),
}});

test('plan authorization requires an owner and runs before receipt replay', () => {
  const ctx = { method: 'POST', body: { kind: 'plan', ...sources }, params: { projectId: actor.projectId },
    actor: { ...actor, actorType: 'human', actorId: 'gardener', scopes: ['workspace:read'] } };
  for (const role of ['director', 'contributor', 'reviewer', 'observer']) {
    assert.throws(() => authorizeConversation({ ...ctx, actor: { ...ctx.actor, role } }), { code: 'owner_required' });
  }
  authorizeConversation({ ...ctx, actor: { ...ctx.actor, role: 'owner' } });
});

test('only selected canonical excerpts are sent, and every selected full source is bound', () => {
  const state = garden();
  const prepared = prepareGoPlan(state, actor, sources);
  assert.match(prepared.text, /Provide a quiet route/);
  assert.match(prepared.text, /Visitors can find every marker/);
  assert.doesNotMatch(prepared.text, /unselected/i);
  assert.equal(suggestCanvasRequest(prepared.text), undefined);
  state.artifacts.private_note.content.text = 'Unselected revision';
  verifyGoPlanSources(state, actor, prepared.binding);
  state.artifacts.field_check.content.text += ' An edit without advancing the revision must still fail the digest CAS.';
  assert.throws(() => verifyGoPlanSources(state, actor, prepared.binding), { code: 'stale_revision' });
  assert.throws(() => prepareGoPlan(state, actor, { ...sources, acceptance: [sources.requirement] }), { code: 'invalid_fields' });
  assert.throws(() => prepareGoPlan(state, actor, { ...sources, acceptance: [{ id: 'private_note', revision: 1 }] }), { code: 'invalid_fields' });
  assert.throws(() => prepareGoPlan(state, { ...actor, projectId: 'different' }, {
    ...sources, acceptance: [{ id: 'no_such_source', revision: 1 }],
  }), { code: 'stale_revision' });
});

test('prompt remains bounded for eight adversarially escaped, multibyte sources', () => {
  const state = garden();
  const text = '🪴"\\\t\u202e'.repeat(1_000);
  const acceptance = Array.from({ length: 8 }, (_, i) => ({ id: `check_${i}`, revision: 1 }));
  for (const { id, revision } of acceptance) state.artifacts[id] = record(id, 'acceptance', revision, id, text);
  const prepared = prepareGoPlan(state, actor, { ...sources, acceptance });
  assert.ok(Buffer.byteLength(prepared.text) <= 1024);
  assert.ok(prepared.text.isWellFormed());
  assert.doesNotMatch(prepared.text, /\u202e/u);
  assert.equal(JSON.parse(prepared.text.split('\n')[1]).length, 9);
});

test('plain output becomes only a typed change with server-bound target and links', () => {
  const state = garden(), prepared = prepareGoPlan(state, actor, sources);
  const row = { id: 'go-turn', plan_binding: prepared.binding, source_ids: prepared.sourceIds,
    config_revision: '7', profile: ['go-profile', 4, null, 'opencode-go', 'deepseek-v4.1-flash'] };
  for (const text of ['```json```', 'Line one\nLine two', '   ', '# title', '<p>markup</p>', 'a'.repeat(501)]) {
    assert.throws(() => buildGoProposal(state, row, { text }), { code: 'invalid_output' });
  }
  const proposal = buildGoProposal(state, row, { text: '  Mark the path so visitors can find every marker.  ' });
  assert.equal(proposal.state, 'open');
  assert.deepEqual(proposal.baseRevisions, [sources.requirement, ...sources.acceptance]);
  assert.deepEqual(proposal.sourceIds, ['quiet_path', 'field_check']);
  assert.deepEqual(proposal.changes, [{ type: 'set_requirement', id: 'quiet_path', value: {
    statement: 'Mark the path so visitors can find every marker.', acceptanceIds: ['field_check'],
  }, provenance: { mode: 'go', configRevision: 7, profileId: 'go-profile', profileRevision: 4,
    providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash', turnId: 'go-turn', sourceDigest: prepared.binding.sourceDigest } }]);
  assert.deepEqual(state, garden());
});
