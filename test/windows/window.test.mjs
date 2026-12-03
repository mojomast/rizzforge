import test from 'node:test';
import assert from 'node:assert/strict';
import { admitClaim, authorizeWindow, countClaim, windowOp } from '../../apps/api/windows/index.mjs';

const now = Date.parse('2026-01-01T02:00:00Z');
const planDigest = 'a'.repeat(64);
const approvedDigest = 'b'.repeat(64);
const project = { workspaceId: 'garden', projectId: 'path' };
const owner = { ...project, actorId: 'owner', actorType: 'human', role: 'owner', scopes: ['workspace:read', 'batch:release'] };
const agent = actorId => ({ ...project, actorId, actorType: 'agent', role: 'implementer', scopes: ['card:claim'] });
const config = { mode: 'implementation-only', planDigest, packageIds: ['paint', 'sign', 'walk'], agentIds: ['a1', 'a2'],
  repositoryIds: [], startsAt: '2026-01-01T02:00:00Z', expiresAt: '2026-01-01T02:05:00.000Z', maxClaims: 2, maxParallel: 1 };

function fixture() {
  const card = (packageId, view = {}) => ({ view: { id: `card_${packageId}`, packageId, planDigest,
    projectId: project.projectId, revision: 1, state: 'ready', activeAttemptId: null, ...view }, submissions: [] });
  const state = { approvedDigest, board: { plans: { [planDigest]: { input: { projectId: project.projectId, maxParallel: 2, packages: [
    { id: 'paint', dependsOn: [], effortMinutes: 3 }, { id: 'sign', dependsOn: [], effortMinutes: null },
    { id: 'walk', dependsOn: ['paint', 'sign'], effortMinutes: 2 },
  ] }, view: { specificationDigest: approvedDigest, manifest: { waves: [{ index: 1, packages: ['paint', 'sign'] },
    { index: 2, packages: ['walk'] }] } }, batches: { 1: 'batch_first' } } }, approvedPlans: { [approvedDigest]: planDigest },
    batches: { batch_first: { gates: ['gate_first'] } }, cards: { card_paint: card('paint'), card_sign: card('sign') }, attempts: {}, decisions: {} },
  windowPolicy: { ...project, enabled: true, version: 1, expiresAt: now + 600_000, allowLocal: true,
    packageRepositories: { [planDigest]: { paint: null, sign: null, walk: null } }, repositories: {} } };
  const events = [];
  const ctx = (op, extra = {}) => ({ actor: owner, op, params: { projectId: project.projectId, windowId: 'window_first' },
    state, now, emit: (...event) => events.push(event), ...extra });
  const open = (body = config) => windowOp(ctx('openWindow', { body }));
  const claimCtx = (pkg, actorId = 'a1', extra = {}) => ctx('claimCard', { actor: agent(actorId),
    params: { projectId: project.projectId, cardId: `card_${pkg}` }, ...extra });
  return { state, events, ctx, open, claimCtx, card };
}

function boardCommit(ctx, attemptId, fence) {
  const { state, actor, params } = ctx;
  const card = state.board.cards[params.cardId].view;
  Object.assign(card, { revision: card.revision + 1, state: 'active', activeAttemptId: attemptId });
  state.board.attempts[attemptId] = { id: attemptId, cardId: card.id, actorId: actor.actorId, status: 'active', expiresAt: ctx.now + 120_000, fence };
  ctx.emit('card.changed', card.id, card.revision);
  return { id: attemptId, cardId: card.id, cardRevision: card.revision, fence };
}

const error = (status, code) => ({ status, code });

test('preview reads overlapping blockers from board, bounds forecast, and does not release work', () => {
  const f = fixture();
  const { board } = f.state;
  const blocker = (id, blockingCardIds) => ({ view: { id, state: 'open', request: { blockingCardIds } } });
  board.decisions.block_one = blocker('block_one', ['card_paint', 'card_sign']);
  board.decisions.block_two = blocker('block_two', ['card_paint']);
  const draft = windowOp(f.ctx('previewWindow', { params: { projectId: project.projectId }, body: config }));
  assert.equal(f.state.windows, undefined);
  assert.deepEqual(f.events, []);
  assert.deepEqual(draft.packages[0].decisionIds, ['block_one', 'block_two']);
  assert.deepEqual(draft.packages[2].blockedByPackages, ['paint', 'sign']);
  assert.deepEqual(draft.packages[2].priorGateDecisionIds, ['gate_first']);
  assert.deepEqual(f.open().forecast.estimatedCardCount, { min: 0, max: 0 });
  board.decisions.block_one.view.state = 'answered';
  assert.equal(windowOp(f.ctx('previewWindow')).packages[0].availability, 'decision-gated');
  board.decisions.block_two.view.state = 'answered';
  const eligible = windowOp(f.ctx('previewWindow'));
  assert.deepEqual(eligible.forecast.projectedPackageIds, ['paint']);
  assert.deepEqual(eligible.forecast.unknownEffortPackageIds, ['sign']);
  assert.equal(eligible.packages[2].availability, 'release-gated');
  board.cards.card_paint.view.state = board.cards.card_sign.view.state = 'accepted';
  board.batches.batch_second = { gates: [] };
  board.decisions.gate_first = { ...blocker('gate_first', []), answer: { choiceId: 'pass' } };
  board.plans[planDigest].batches[2] = 'batch_second';
  board.cards.card_walk = f.card('walk');
  assert.deepEqual(windowOp(f.ctx('previewWindow')).forecast.projectedPackageIds, ['walk']);
});

test('fails closed, authorizes scoped humans, and refuses conditional and unverified repository grants', () => {
  const f = fixture();
  assert.throws(() => admitClaim(f.claimCtx('paint')), error(403, 'window_required'));
  assert.equal(admitClaim(f.claimCtx('paint', 'a1', { windowRequired: false })), null);
  assert.throws(() => authorizeWindow(f.ctx('openWindow', { actor: { ...owner, scopes: ['workspace:read'] } })), error(403, 'forbidden'));
  assert.throws(() => f.open({ ...config, mode: 'conditional-merge' }), error(422, 'unsupported_window_mode'));
  assert.throws(() => f.open({ ...config, expiresAt: '2026-02-30T02:05:00Z' }), error(422, 'invalid_window'));
  f.state.windowPolicy.packageRepositories[planDigest].paint = '101';
  const body = { ...config, repositoryIds: ['101'] };
  assert.throws(() => f.open(), error(403, 'window_package_not_verified'));
  assert.throws(() => f.open(body), error(403, 'window_repository_not_verified'));
  const repo = { ...project, repositoryId: '101', verified: true, implementationAllowed: true, expiresAt: now + 600_000 };
  f.state.windowPolicy.repositories['101'] = { ...repo, projectId: 'other' };
  assert.throws(() => f.open(body), error(403, 'window_repository_not_verified'));
  f.state.windowPolicy.repositories['101'] = { ...repo, expiresAt: now + 15_000 };
  assert.throws(() => f.open(body), error(403, 'window_repository_not_verified'));
  f.state.windowPolicy.repositories['101'] = repo;
  f.open(body);
  assert.throws(() => admitClaim(f.claimCtx('paint', 'unknown')), error(403, 'forbidden'));
  repo.verified = false;
  assert.throws(() => admitClaim(f.claimCtx('paint')), error(403, 'window_repository_not_verified'));
  repo.verified = true;
  f.state.approvedDigest = 'f'.repeat(64);
  assert.throws(() => admitClaim(f.claimCtx('paint')), error(403, 'window_plan_not_current'));
});

test('manual windows do not admit unattended work and cannot be silently replaced', () => {
  const f = fixture();
  f.open({ ...config, mode: 'manual', agentIds: [] });
  assert.throws(() => admitClaim(f.claimCtx('paint', 'a1', { windowRequired: false })), error(403, 'forbidden'));
  const params = { projectId: project.projectId, windowId: 'replacement' };
  assert.throws(() => windowOp(f.ctx('openWindow', { params, body: config })), error(409, 'window_already_configured'));
  const stopped = windowOp(f.ctx('stopWindow', { body: { expectedRevision: 1 } }));
  assert.equal(stopped.window.status, 'stopped');
  assert.equal(windowOp(f.ctx('openWindow', { params, body: config })).window.id, 'replacement');
});

test('claim and park/resume use per-fence budget; only first execution emits an event', () => {
  const f = fixture();
  f.open();
  const ctx = f.claimCtx('paint');
  const admission = admitClaim(ctx);
  const result = boardCommit(ctx, 'attempt_paint', '1');
  countClaim({ ...ctx, admission, result });
  countClaim({ ...ctx, admission, result });
  assert.equal(f.events.length, 3);
  assert.throws(() => admitClaim(f.claimCtx('sign', 'a2')), error(409, 'window_capacity_exhausted'));
  f.state.board.attempts.attempt_paint.status = 'parked';
  f.state.board.cards.card_paint.view.state = 'parked';
  const resumed = { ...ctx, body: { resumeAttemptId: 'attempt_paint' } };
  const resumeAdmission = admitClaim(resumed);
  countClaim({ ...resumed, admission: resumeAdmission, result: boardCommit(ctx, 'attempt_paint', '2') });
  assert.throws(() => admitClaim(f.claimCtx('sign', 'a2')), error(409, 'window_claim_budget_exhausted'));
  const stored = JSON.parse(JSON.stringify(f.state));
  assert.deepEqual(windowOp(f.ctx('windowHandover', { state: stored })).claims.map(c => [c.fence, c.status]), [['1', 'superseded'], ['2', 'active']]);
});

test('rechecks pause, expiry, and budget at count time; C0 rollback/replay keep the receipt distinct from authorization', () => {
  const f = fixture();
  f.open({ ...config, maxClaims: 1 });
  const committed = f.state;
  const staged = structuredClone(committed);
  const stagedEvents = [];
  const ctx = f.claimCtx('paint', 'a1', { state: staged, emit: (...e) => stagedEvents.push(e) });
  const admission = admitClaim(ctx);
  const result = boardCommit(ctx, 'attempt_paint', '1');
  assert.throws(() => countClaim({ ...ctx, admission, result, now: now + 300_000 }), error(403, 'window_not_active'));
  windowOp(f.ctx('pauseWindow', { state: staged, emit: ctx.emit, body: { expectedRevision: 1 } }));
  assert.throws(() => countClaim({ ...ctx, admission, result }), error(403, 'window_not_active'));
  windowOp(f.ctx('resumeWindow', { state: staged, emit: ctx.emit, body: { expectedRevision: 2 } }));
  const other = f.claimCtx('sign', 'a2', { state: staged, emit: ctx.emit });
  const otherAdmission = admitClaim(other);
  countClaim({ ...other, admission: otherAdmission, result: boardCommit(other, 'attempt_sign', '1') });
  assert.throws(() => countClaim({ ...ctx, admission, result }), error(409, 'window_claim_budget_exhausted'));
  assert.deepEqual(committed.board.attempts, {});
  assert.equal(f.events.length, 1);

  const live = f.claimCtx('paint');
  const first = admitClaim(live);
  const receipt = boardCommit(live, 'attempt_paint', '1');
  countClaim({ ...live, admission: first, result: receipt });
  windowOp(f.ctx('pauseWindow', { body: { expectedRevision: 2 } }));
  assert.throws(() => admitClaim(live), error(403, 'window_not_active'));
  // C0 serves the original successful response after current identity/target checks, without either claim hook.
  const replayResult = structuredClone(receipt);
  assert.equal(replayResult.id, 'attempt_paint');
  assert.equal(windowOp(f.ctx('windowHandover')).window.claims.used, 1);
  const expired = windowOp(f.ctx('windowHandover', { now: now + 300_000 }));
  assert.equal(expired.window.status, 'expired');
  assert.equal(expired.claims[0].status, 'expired');
  assert.equal(f.events.length, 4);
});

test('handover links stored evidence and preserves uncertain provider actions through pause', () => {
  const f = fixture();
  f.state.windowPolicy.packageRepositories[planDigest].paint = '101';
  f.state.windowPolicy.repositories['101'] = { ...project, repositoryId: '101', verified: true, implementationAllowed: true, expiresAt: now + 600_000 };
  f.open({ ...config, repositoryIds: ['101'] });
  const ctx = f.claimCtx('paint');
  const admission = admitClaim(ctx);
  countClaim({ ...ctx, admission, result: boardCommit(ctx, 'attempt_paint', '1') });
  const card = f.state.board.cards.card_paint;
  card.view.state = 'review';
  f.state.board.attempts.attempt_paint.status = 'submitted';
  card.submissions.push({ attemptId: 'attempt_paint', revision: 3, evidenceDigest: 'c'.repeat(64), evidence: {
    headSha: 'd'.repeat(40), tests: [{ artifactId: 'artifact_report', outcome: 'failed', command: 'private' }],
  } });
  const pending = { ...project, id: 'intent_unknown', windowId: 'window_first', cardId: card.view.id, repositoryId: '101', state: 'reconciling', secret: 'ignore' };
  f.state.windowProviderActions = { forged: { ...pending, state: 'merged', verified: true, mergeSha: 'e'.repeat(40) } };
  const providerActions = [pending, { ...pending, id: 'other_project', projectId: 'other' },
    { ...pending, id: 'intent_unverified', state: 'merged', mergeSha: null }];
  windowOp(f.ctx('pauseWindow', { body: { expectedRevision: 2 } }));
  assert.deepEqual(windowOp(f.ctx('windowHandover')).external.actions, []);
  const result = windowOp(f.ctx('windowHandover', { watermark: '8', providerActions }));
  assert.equal(result.window.watermark, '8');
  assert.deepEqual(result.failedChecks, ['card_paint']);
  assert.deepEqual(result.claims[0].evidence.checks, [{ artifactId: 'artifact_report', outcome: 'failed' }]);
  assert.deepEqual(result.inFlight.map(a => [a.id, a.state]), [['intent_unknown', 'reconciling'], ['intent_unverified', 'reconciling']]);
  assert.deepEqual(result.integrated, []);
  assert.equal(Object.hasOwn(result.inFlight[0], 'secret'), false);
  pending.state = 'merged'; pending.verified = true; pending.mergeSha = 'a'.repeat(40);
  card.view.state = 'integrated';
  const reconciled = windowOp(f.ctx('windowHandover', { providerActions }));
  assert.deepEqual(reconciled.integrated, ['card_paint']);
  assert.equal(reconciled.external.actions[0].mergeSha, pending.mergeSha);
  assert.equal(reconciled.inFlight.length, 1);
});
