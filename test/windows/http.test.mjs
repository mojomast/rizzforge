import test from 'node:test';
import assert from 'node:assert/strict';
import { board } from '../../apps/api/board/index.mjs';
import { resolve } from '../../apps/api/http.mjs';
import { runDomain } from '../../apps/api/store.mjs';
import { authorizeWindowHttp, resolveWindowHttp, windowHttp } from '../../apps/api/windows/http.mjs';

const now = Date.parse('2026-01-01T02:00:00Z');
const planDigest = 'a'.repeat(64);
const approvedDigest = 'b'.repeat(64);
const project = { workspaceId: 'garden', projectId: 'path' };
const owner = { ...project, actorId: 'owner', actorType: 'human', role: 'owner',
  scopes: ['workspace:read', 'batch:release', 'window:authorize'] };
const agent = actorId => ({ ...project, actorId, actorType: 'agent', role: 'implementer', scopes: ['workspace:read', 'card:claim'] });
const api = `/api/v1/projects/${project.projectId}`;
const base = { startsAt: '2026-01-01T03:00:00+01:00', endsAt: '2026-01-01T02:05:00Z',
  agentIds: ['a2', 'a1'], repositoryIds: [], batchIds: ['batch_two'], maxClaims: 1, mergeMode: 'manual', policyVersion: 1 };
const error = (status, code) => ({ status, code });

function fixture() {
  const packages = [{ id: 'path', dependsOn: [], effortMinutes: 2 }, { id: 'paint', dependsOn: ['path'], effortMinutes: 3 },
    { id: 'sign', dependsOn: ['path'], effortMinutes: null }];
  const manifest = { waves: [{ index: 1, packages: ['path'], gates: [] }, { index: 2, packages: ['paint', 'sign'], gates: [] }] };
  const state = { approvedDigest, board: { plans: { [planDigest]: { input: { projectId: project.projectId, maxParallel: 2, packages },
    view: { id: 'plan_one', revision: 1, specificationDigest: approvedDigest, manifest }, batches: {} } },
    approvedPlans: {}, batches: {}, cards: {}, attempts: {}, decisions: {} } };
  function release(wave, batchId) {
    return board({ state, now, actor: owner, emit() {}, op: 'releaseBatch',
      params: { projectId: project.projectId, planId: 'plan_one', batchId }, body: { planDigest, wave, expectedRevision: 1 } });
  }
  const [previous] = release(1, 'batch_one').cardIds;
  state.board.cards[previous].view.state = 'accepted';
  const [paint, sign] = release(2, 'batch_two').cardIds;

  const f = { state, now, paint, sign, previous, events: [], receipts: new Map(), lookups: [], eligible: new Set(['a1', 'a2']) };
  let request = 0;
  f.send = async (path, { body, actor = owner, method = body === undefined ? 'GET' : 'POST',
    key = `synthetic-key-${String(++request).padStart(4, '0')}`, abort = false } = {}) => {
    const req = { method, headers: { 'idempotency-key': key } };
    const url = new URL(path, 'http://localhost');
    const hit = resolveWindowHttp(req, url) ?? resolve(req, url);
    assert.ok(hit.op, path);
    if (!actor.scopes.includes(hit.route.scope)) throw error(403, 'scope_required');
    const staged = { state: structuredClone(f.state), events: structuredClone(f.events), receipts: new Map(f.receipts) };
    const client = { async query(sql, args) {
      if (sql.startsWith('SELECT set_config') || sql.startsWith('INSERT INTO rf_project') || sql.startsWith('DELETE FROM rf_')) return {};
      if (sql.startsWith('SELECT value,seq')) {
        assert.equal(sql.endsWith('FOR UPDATE'), method === 'POST');
        return { rows: [{ value: staged.state, seq: String(staged.events.length) }] };
      }
      if (sql.includes('clock_timestamp()')) return { rows: [{ ms: String(f.now) }] };
      if (sql.startsWith('SELECT digest,result')) return { rows: [staged.receipts.get(JSON.stringify(args))].filter(Boolean) };
      if (sql.includes('FROM identity_actors')) {
        assert.match(sql, /a\.actor_type='agent'.*'implementer', 'contributor'.*a\.revoked_at IS NULL/);
        assert.match(sql, /d\.activated_at IS NOT NULL AND d\.revoked_at IS NULL\s+FOR SHARE OF a,d/);
        assert.deepEqual(args.slice(0, 2), [project.workspaceId, project.projectId]);
        f.lookups.push(args[2]);
        return { rows: args[2].filter(id => f.eligible.has(id)).map(id => ({ id })) };
      }
      if (sql.startsWith('UPDATE rf_project')) {
        if (abort) throw Error('fixture abort');
        assert.equal(args[2], staged.state);
        return {};
      }
      if (sql.startsWith('INSERT INTO rf_event')) { staged.events.push(args[3]); return {}; }
      if (sql.startsWith('INSERT INTO rf_receipt')) {
        staged.receipts.set(JSON.stringify(args.slice(0, 5)), { digest: args[5], result: args[6] });
        return {};
      }
      throw Error(`Unexpected fake DB query: ${sql}`);
    } };
    const ctx = { ...hit, req, path: url.pathname, method, body, actor, client, requestId: 'fixture' };
    const response = await runDomain(ctx, async c => await windowHttp(c) ?? board(c), authorizeWindowHttp);
    if (hit.route.output) assert.equal(hit.route.output(response), true);
    Object.assign(f, staged);
    return response;
  };
  f.open = (body = base, extra) => f.send(`${api}/windows`, { body, ...extra });
  f.pause = (id, expectedRevision, extra) => f.send(`${api}/windows/${id}/pause`, { body: { expectedRevision }, ...extra });
  f.read = (id, kind, extra) => f.send(`/internal/projects/path/windows/${id}/${kind}`, extra);
  f.claim = (cardId = paint, actor = agent('a1'), extra) => f.send(`${api}/cards/${cardId}/claim`,
    { body: { expectedRevision: 1 }, actor, ...extra });
  return f;
}

test('public create selects released batches and live agents; private GETs project the authorized window', async () => {
  const f = fixture();
  const w = await f.open(base, { key: 'window-create-key' });
  assert.deepEqual(w, { id: w.id, revision: 1, state: 'active', startsAt: '2026-01-01T02:00:00.000Z',
    endsAt: '2026-01-01T02:05:00.000Z', batchIds: ['batch_two'], agentIds: ['a1', 'a2'], repositoryIds: [], maxClaims: 1, mergeMode: 'manual' });
  assert.deepEqual(f.lookups, [['a2', 'a1']]);
  assert.equal(f.state.windowPolicy, undefined);
  const preview = await f.read(w.id, 'preview');
  assert.deepEqual(preview.packages.map(p => p.packageId), ['paint', 'sign']);
  assert.deepEqual(preview.forecast.unknownEffortPackageIds, ['sign']);
  assert.deepEqual(preview.forecast.estimatedCardCount, { min: 0, max: 1 });
  const handover = await f.read(w.id, 'handover');
  assert.equal(handover.window.watermark, '1');
  assert.deepEqual(handover.external, { actions: [], truncated: false });
  await assert.rejects(f.read(w.id, 'preview', { actor: agent('a1') }), error(403, 'forbidden'));
  await assert.rejects(f.read(w.id, 'handover', { actor: { ...owner, projectId: 'other' } }), error(404, 'not_found'));
  await assert.rejects(f.read('missing', 'preview'), error(404, 'not_found'));
  f.eligible.clear();
  assert.deepEqual(await f.open(base, { key: 'window-create-key' }), w);
  await assert.rejects(f.open({ ...base, maxClaims: 2 }, { key: 'window-create-key' }), error(409, 'idempotency_conflict'));
  assert.equal(f.lookups.length, 1);
  assert.equal(f.events.length, 1);
});

test('public mutations reject missing grants, malformed scope, stale policy and provider modes', async () => {
  const f = fixture();
  const open = (patch, extra) => f.open({ ...base, ...patch }, extra);
  await assert.rejects(open({}, { actor: { ...agent('a1'), scopes: owner.scopes } }), error(403, 'forbidden'));
  await assert.rejects(open({}, { actor: { ...owner, scopes: ['window:authorize', 'workspace:read'] } }), error(403, 'forbidden'));
  await assert.rejects(open({ maxParallel: 2 }), error(422, 'invalid_input'));
  await assert.rejects(open({ repositoryIds: ['123'] }), error(403, 'window_repository_not_registered'));
  await assert.rejects(open({ mergeMode: 'conditional' }), error(422, 'unsupported_window_mode'));
  await assert.rejects(open({ policyVersion: 2 }), error(403, 'window_policy_not_live'));
  await assert.rejects(open({ batchIds: ['not_released'] }), error(404, 'released_batch_not_found'));
  await assert.rejects(open({ batchIds: [] }), error(422, 'invalid_window'));
  await assert.rejects(open({ batchIds: ['batch_two', 'batch_two'] }), error(422, 'invalid_window'));
  await assert.rejects(open({ agentIds: ['a1', 'a1'] }), error(422, 'invalid_window'));
  f.eligible.delete('a2');
  await assert.rejects(f.open(), error(422, 'ineligible_window_agent'));
  assert.equal(f.state.windows, undefined);
  assert.deepEqual(f.events, []);
});

test('claims use first-execution board admission and accounting, preserve receipts and handover on pause', async () => {
  const f = fixture();
  const w = await f.open();
  await assert.rejects(f.claim(f.previous), error(403, 'forbidden'));
  await assert.rejects(f.claim(f.paint, agent('not_selected')), error(403, 'forbidden'));
  await assert.rejects(f.claim(f.paint, agent('a1'), { key: 'claim-receipt-key', abort: true }), /fixture abort/);
  assert.equal(f.state.board.cards[f.paint].view.state, 'ready');
  assert.deepEqual(f.state.windows.byId[w.id].claims, []);
  const lease = await f.claim(f.paint, agent('a1'), { key: 'claim-receipt-key' });
  await assert.rejects(f.claim(f.sign, agent('a2')), error(409, 'window_claim_budget_exhausted'));
  await assert.rejects(f.pause(w.id, 1), error(409, 'revision_conflict'));
  const paused = await f.pause(w.id, 2, { key: 'pause-receipt-key' });
  assert.deepEqual(paused, { ...w, state: 'paused', revision: 3 });
  await assert.rejects(f.claim(f.sign, agent('a2')), error(403, 'window_not_active'));
  assert.deepEqual(await f.claim(f.paint, agent('a1'), { key: 'claim-receipt-key' }), lease);
  await assert.rejects(f.claim(f.paint, { ...agent('a1'), scopes: ['workspace:read'] }, { key: 'claim-receipt-key' }), error(403, 'scope_required'));
  assert.deepEqual(await f.pause(w.id, 2, { key: 'pause-receipt-key' }), paused);
  const h = await f.read(w.id, 'handover');
  assert.equal(h.window.watermark, '4');
  assert.equal(h.window.claims.used, 1);
  assert.equal(h.claims[0].attemptId, lease.id);
  assert.equal(h.claims[0].status, 'active');
  assert.deepEqual(f.events.map(e => [e.type, e.subjectRevision]), [
    ['authorization.changed', 1], ['card.changed', 2], ['authorization.changed', 2], ['authorization.changed', 3],
  ]);
});

test('supervised local default ends at first configuration, including expired and missing current authority', async () => {
  const f = fixture();
  assert.equal((await f.claim()).cardId, f.paint);
  assert.equal(f.state.windows, undefined);
  const w = await f.open({ ...base, startsAt: '2026-01-01T02:01:00Z', agentIds: [], mergeMode: 'none' });
  assert.equal(w.state, 'scheduled');
  await assert.rejects(f.claim(f.sign, agent('a2')), error(403, 'window_not_active'));
  f.now += 60_000;
  await assert.rejects(f.claim(f.sign, agent('a2')), error(403, 'forbidden'));
  f.now = Date.parse(w.endsAt);
  await assert.rejects(f.claim(f.sign, agent('a2')), error(403, 'window_not_active'));
  delete f.state.windows.currentId;
  await assert.rejects(f.claim(f.sign, agent('a2')), error(403, 'window_required'));
  const provider = fixture();
  provider.state.windowProviderActions = {};
  await assert.rejects(provider.claim(), error(403, 'window_required'));
});

test('removing an operator policy does not substitute the built-in policy for an existing grant', async () => {
  const f = fixture();
  f.state.windowPolicy = { ...project, version: 1, enabled: true, expiresAt: now + 300_000,
    allowLocal: true, packageRepositories: { [planDigest]: { paint: null, sign: null } } };
  const w = await f.open();
  delete f.state.windowPolicy;
  await assert.rejects(f.claim(), error(403, 'window_policy_not_live'));
  assert.equal((await f.read(w.id, 'preview')).policyIssue, 'window_policy_not_live');
  assert.equal((await f.pause(w.id, 1)).state, 'paused');
});
