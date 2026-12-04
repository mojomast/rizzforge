import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {mutateConversation} from '../../apps/api/contributor/conversation.mjs';
import {verifyGraphPlanSources} from '../../apps/api/pi/graph-plan-context.mjs';
import {previewGoPlan} from '../../apps/api/pi/go-plan-preview.mjs';

const ref = {id: 'selected', revision: 2};
const selection = {text: 'Add a review requirement.', artifactIds: [ref], expectedGraphRevision: 3};
const owner = {actorId: 'owner', actorType: 'human', role: 'owner', workspaceId: 'workspace', projectId: 'project', scopes: ['workspace:read']};
const rejection = {kind: 'rejectGraphPlan', proposalId: 'bundle', expectedRevision: 1, reason: 'Keep the useful part and shorten the review.'};
const fixture = () => ({revision: 3, artifacts: {
  selected: {...ref, type: 'requirement', title: 'Chosen source', content: {text: 'Use the selected source only.', other: 'hidden metadata'}},
  omitted: {id: 'omitted', revision: 1, type: 'requirement', title: 'hidden title', content: {text: 'hidden artifact'}},
}, edges: [], approvedDigest: 'snapshot', proposals: {
  bundle: {kind: 'graph_plan', id: 'bundle', actorId: owner.actorId, revision: 1, state: 'open', baseRevision: 3,
    operations: [], summary: 'Original bundle'},
}, conversation: {revision: 1, messages: [{id: 'history', seq: 1, text: 'hidden conversation'}], history: [], turn: null, interview: null}});

async function preview(state, body, actor = owner) {
  const client = {query: async sql => {
    if (sql.includes('set_config')) return {rows: []};
    if (sql.includes('FROM rf_project')) return {rows: [{value: state}]};
    if (sql.includes('FROM rf_pi_settings')) return {rows: [{id: 'profile', config_revision: 6, revision: 1,
      provider_id: 'opencode-go', model_id: 'deepseek-v4.1-flash'}]};
    assert.fail(`Preview did unexpected work: ${sql}`);
  }};
  return previewGoPlan({state, actor, params: {projectId: 'project'}, client, body});
}

function reject(state, body = rejection, actor = owner, emit = () => {}) {
  return mutateConversation({state, actor, params: {projectId: 'project'}, method: 'POST', now: 0, body,
    emit, client: {query: () => assert.fail('Reject must never enqueue/dispatch')}});
}

test('graph Plan preview composes only explicit canonical source excerpts and has an exact local digest', async () => {
  const state = fixture();
  const result = await preview(state, selection);
  assert.match(result.text, /Add a review requirement\./);
  assert.match(result.text, /Use the selected source only\./);
  assert.match(result.text, /"selected",2/);
  assert.match(result.text, /"summary".*"ops"/);
  assert.doesNotMatch(result.text, /hidden|Original bundle/);
  assert.equal(result.promptSha256, createHash('sha256').update(result.text).digest('hex'));
  assert.deepEqual(result.sourceIds, ['selected']);
  assert.equal(result.configRevision, 6);
  assert.ok(Buffer.byteLength(result.text) <= 1024);
  await assert.rejects(preview(state, {...selection, expectedConfigRevision: 6}), {code: 'invalid_fields'});
  await assert.rejects(preview(state, {...selection, artifactIds: [{...ref, revision: 1}]}), {code: 'stale_revision'});
  await assert.rejects(preview(state, {...selection, expectedGraphRevision: 2}), {code: 'stale_graph_revision'});
  await assert.rejects(preview(state, {...selection, text: '📎'.repeat(256)}), {code: 'pi_budget_exceeded'});
});

test('legacy requirement Plan preview retains the statement prompt and selected source ids', async () => {
  const state = fixture(), acceptance = {id: 'criterion', revision: 1};
  state.artifacts.criterion = {...acceptance, type: 'acceptance', title: 'Review evidence', content: {text: 'One review recorded'}};
  const result = await preview(state, {requirement: ref, acceptance: [acceptance]});
  assert.match(result.text, /^Write one actionable requirement statement/);
  assert.match(result.text, /One review recorded/);
  assert.deepEqual(result.sourceIds, ['selected', 'criterion']);
});

test('#10: owner Reject preserves the graph and record; only next explicit Plan selects the exact repair reason', async () => {
  const state = fixture(), before = structuredClone(state), events = [];
  await assert.rejects(preview(state, {...selection, repairProposalId: 'bundle'}), {code: 'stale_proposal'});
  await assert.rejects(reject(state, rejection, {...owner, role: 'director'}), {code: 'owner_required'});
  await assert.rejects(reject(state, {...rejection, expectedRevision: 2}), {code: 'stale_revision'});
  assert.deepEqual(state, before);
  await reject(state, rejection, owner, (...event) => events.push(event));
  assert.deepEqual(state.artifacts, before.artifacts);
  assert.deepEqual(state.edges, before.edges);
  assert.equal(state.revision, before.revision);
  assert.equal(state.approvedDigest, before.approvedDigest);
  assert.equal(state.conversation.turn, null);
  assert.deepEqual(events, [['artifact.updated', 'bundle', 2], ['artifact.updated', 'conversation', 2]]);
  assert.equal(state.proposals.bundle.state, 'rejected');
  assert.equal(state.proposals.bundle.id, before.proposals.bundle.id);
  assert.deepEqual(state.proposals.bundle.operations, before.proposals.bundle.operations);
  await assert.rejects(reject(state, {...rejection, expectedRevision: 2}), {code: 'stale_proposal'});
  assert.ok(!(await preview(state, selection)).text.includes(rejection.reason));
  state.proposals.other = {...structuredClone(state.proposals.bundle), id: 'other', actorId: 'other-owner'};
  await assert.rejects(preview(state, {...selection, repairProposalId: 'other'}), {code: 'stale_proposal'});
  const {text} = await preview(state, {...selection, repairProposalId: 'bundle'});
  assert.ok(text.includes(rejection.reason));
  assert.match(text, /"bundle"/);
  assert.doesNotMatch(text, /Original bundle|hidden/);
});

test('explicit repair Plan admits the exact previewed prompt and CAS binding; a stale config reserves nothing', async t => {
  const state = fixture();
  await reject(state);
  const input = {...selection, repairProposalId: 'bundle'};
  const previewed = await preview(state, input);
  const oldGrant = process.env.RIZZFORGE_GO_GRANT_ID, oldSelector = process.env.RIZZFORGE_GO_SELECTOR;
  process.env.RIZZFORGE_GO_GRANT_ID = 'synthetic-fixture';
  delete process.env.RIZZFORGE_GO_SELECTOR;
  t.after(() => {
    if (oldGrant === undefined) delete process.env.RIZZFORGE_GO_GRANT_ID; else process.env.RIZZFORGE_GO_GRANT_ID = oldGrant;
    if (oldSelector !== undefined) process.env.RIZZFORGE_GO_SELECTOR = oldSelector;
  });
  let queued, reserved;
  const client = {query: async (sql, params) => {
    if (sql.includes('identity_credentials')) return {rows: [{role: 'owner', actor_generation: 1, device_generation: 1}]};
    if (sql.includes('identity_installation')) return {rows: [{owner_id: 'owner', owner_generation: 1}]};
    if (sql.startsWith('SELECT 1 FROM rf_pi_settings')) return {rows: [{}], rowCount: 1};
    if (sql.includes('FROM rf_pi_settings s JOIN')) return {rows: [{id: 'profile', config_revision: 6, revision: 1,
      provider_id: 'opencode-go', model_id: 'deepseek-v4.1-flash'}]};
    if (sql.includes('INSERT INTO rf_pi_chat_turn')) {
      queued = {id: params[2], model_id: params[13], profile: JSON.parse(params[14]), source_ids: JSON.parse(params[16]),
        prompt: params[17], plan_binding: JSON.parse(params[20])};
      return {rows: [queued]};
    }
    if (sql.includes('INSERT INTO rf_pi_go_allowance')) reserved = true;
    else if (!/SELECT 1 FROM rf_pi_chat_turn|pg_advisory_xact_lock|rf_pi_chat_candidates|rf_pi_chat_locator|SELECT 1 FROM rf_pi_go_allowance/.test(sql)) assert.fail(`Unexpected SQL: ${sql}`);
    return {rows: []};
  }};
  const start = body => mutateConversation({body, client, state, actor: {...owner, deviceId: 'device'}, params: {projectId: 'project'},
    method: 'POST', req: {headers: {cookie: `rizzforge_session=${'a'.repeat(43)}`}}, requestId: 'request', now: 0, emit() {}});
  const plan = {kind: 'plan', ...input};
  await assert.rejects(start(plan), {code: 'invalid_fields'});
  await assert.rejects(start({...plan, expectedConfigRevision: 5}), {code: 'pi_config_changed'});
  assert.equal(queued, undefined);
  assert.equal(reserved, undefined);
  const {turn, messages} = await start({...plan, expectedConfigRevision: 6});
  assert.ok(reserved);
  assert.equal(turn.state, 'queued');
  assert.equal(turn.kind, 'plan');
  assert.equal(queued.prompt, previewed.text);
  assert.deepEqual(queued.source_ids, previewed.sourceIds);
  assert.equal(messages.at(-1).text, selection.text);
  assert.equal(queued.plan_binding.kind, 'graph_plan');
  assert.equal(queued.plan_binding.baseRevision, 3);
  assert.deepEqual(queued.plan_binding.refs, [ref]);
  verifyGraphPlanSources(state, owner, queued.plan_binding);
  state.proposals.bundle.rejection.reason = 'Unexpected edit';
  assert.throws(() => verifyGraphPlanSources(state, owner, queued.plan_binding), {code: 'stale_revision'});
  state.revision++;
  assert.throws(() => verifyGraphPlanSources(state, owner, queued.plan_binding), {code: 'stale_graph_revision'});
});
