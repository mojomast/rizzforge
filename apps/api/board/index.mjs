import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { ascii, digest, preparePlan } from '../../../packages/planner/index.mjs';
import { validate } from '../../../packages/planner/schema.mjs';

const api = JSON.parse(readFileSync(new URL('../../../contracts/openapi.json', import.meta.url), 'utf8'));
const roleSets = {
  read: ['owner', 'contributor', 'reviewer', 'agent', 'observer'],
  plan: ['owner', 'contributor', 'agent'],
  owner: ['owner'],
  work: ['owner', 'contributor', 'agent'],
  discuss: ['owner', 'contributor', 'reviewer', 'agent'],
  answer: ['owner', 'director', 'reviewer', 'contributor'],
  review: ['owner', 'reviewer'],
};
const roleFor = new Map(Object.entries({
  listPlans: 'read', compilePlan: 'plan', releaseBatch: 'owner', getCard: 'read', listReadyCards: 'read',
  claimCard: 'work', heartbeatCard: 'work', checkpointCard: 'work', parkCard: 'work', commentOnCard: 'discuss', submitCard: 'work',
  reviewCard: 'review', listDecisions: 'read', getDecision: 'read', createDecision: 'discuss', answerDecision: 'answer',
}));
const operations = new Map(Object.values(api.paths).flatMap(path => Object.values(path))
  .filter(operation => roleFor.has(operation.operationId)).map(operation => [operation.operationId, operation]));
const resolve = ref => api.components.schemas[ref.split('/').at(-1)];
const id = prefix => `${prefix}_${randomUUID()}`;
const own = (dict, key) => dict && Object.hasOwn(dict, key) ? dict[key] : undefined;
const values = dict => Object.values(dict ?? {});
const requireItem = item => item ?? fail(404, 'not_found', 'Object not found.');
const terminal = card => card?.view.state === 'integrated' || card?.view.state === 'accepted';
const at = ms => new Date(ms).toISOString();
const leaseLength = 120_000;
const agentRoles = new Set(['agent', 'implementer', 'contributor', 'planner', 'reviewer', 'observer']);

function fail(status, code, message, extras) {
  throw Object.assign(new Error(message), { status, code }, extras);
}
const conflict = (code, message) => fail(409, code, message);
const deny = () => fail(403, 'forbidden', 'Operation not granted.');
const invalid = (code, message, ...paths) => fail(422, code, message, { fields: paths.map(path => ({ path, code, hint: message })) });
const lookupCard = (store, cardId) => requireItem(own(store.cards, cardId));
const lookupDecision = (store, decisionId) => requireItem(own(store.decisions, decisionId));

function rev(view, expected) {
  if (view.revision !== expected) conflict('revision_conflict', 'Refresh the object revision.');
}

function isCurrent(state, plan) {
  return state.approvedDigest === plan.view.specificationDigest;
}

function demandCurrent(state, plan) {
  if (!isCurrent(state, plan)) conflict('specification_not_current', 'Plan must reference the current approved specification.');
}

// Safe to call before idempotency lookup. Target grants must still be live in
// the enclosing transaction; state preconditions are for first execution only.
export function authorizeBoard({ op, params, actor, state, body }) {
  const operation = operations.get(op);
  if (!operation) return undefined;
  if (!actor?.projectId || params.projectId !== actor.projectId) fail(404, 'not_found', 'Object not found.');
  const role = actor.actorType === 'agent' && agentRoles.has(actor.role) ? (actor.role === 'observer' ? 'observer' : 'agent')
    : actor.actorType === 'human' && actor.role !== 'agent' ? (actor.role === 'director' ? 'owner' : actor.role) : null;
  if (!actor.actorId || !actor.workspaceId || !roleSets[roleFor.get(op)].includes(role) || !Array.isArray(actor.scopes) ||
      !actor.scopes.includes(operation['x-required-scope'])) deny();
  if (op === 'reviewCard') {
    lookupCard(state.board ?? {}, params.cardId);
    const assignments = own(state.reviewAssignments, params.cardId);
    if (!Array.isArray(assignments) || !assignments.includes(actor.actorId)) deny();
  }
  if (op === 'checkpointCard') {
    const store = state.board ?? {};
    lookupCard(store, params.cardId);
    // Ownership remains true after the lease advances. Check it before a receipt replay;
    // live revision and fence are checked only when actually creating a checkpoint.
    const attempt = own(store.attempts, body?.attemptId);
    if (!attempt || attempt.cardId !== params.cardId || attempt.actorId !== actor.actorId) deny();
  }
  if (op === 'answerDecision' && (actor.actorType !== 'human' || lookupDecision(state.board ?? {}, params.decisionId).view.request.ownerRole !== actor.role)) deny();
  return true;
}

function paginate(op, params, actor, store, entries) {
  // Cursors are signed with a durable project-local key, scoped to actor and collection.
  const sign = payload => createHmac('sha256', store.cursorKey).update(JSON.stringify([
    actor.workspaceId, actor.projectId, actor.actorId, op, payload,
  ])).digest();
  const cursor = params.cursor;
  let after = '';
  if (cursor !== undefined) {
    const match = typeof cursor === 'string' && /^([A-Za-z0-9_-]{1,1500})\.([A-Za-z0-9_-]{43})$/.exec(cursor);
    if (!store.cursorKey || !match || !timingSafeEqual(sign(match[1]), Buffer.from(match[2], 'base64url'))) {
      fail(400, 'invalid_cursor', 'Invalid list cursor.');
    }
    after = Buffer.from(match[1], 'base64url').toString('utf8');
  }
  const limit = params.limit === undefined ? 50 : Number(params.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) fail(400, 'invalid_limit', 'Invalid list limit.');
  const page = entries.sort(([a], [b]) => ascii(a, b)).filter(([key]) => key > after).slice(0, limit + 1);
  const next = page.length > limit;
  if (next) page.pop();
  const payload = next ? Buffer.from(page.at(-1)[0]).toString('base64url') : null;
  return { items: page.map(([, view]) => view), nextCursor: payload ? `${payload}.${sign(payload).toString('base64url')}` : null };
}

function loadArtifact(state, actor, artifactId) {
  const record = requireItem(own(state.artifacts, artifactId) ?? own(state.checkpoints, artifactId));
  if ((record.workspaceId !== undefined && record.workspaceId !== actor.workspaceId) ||
      (record.projectId !== undefined && record.projectId !== actor.projectId)) fail(404, 'not_found', 'Object not found.');
  return record;
}

function frozenWork(state, actor, plan, pkg) {
  const specificationDigest = plan.input.specificationDigest;
  const snapshot = own(state.snapshots, specificationDigest);
  if (!Array.isArray(snapshot?.artifacts)) return undefined;
  // Only approved graph content belongs in the work packet. Do not resolve
  // these IDs through current graph records or the restricted checkpoint store.
  const artifacts = new Map(snapshot.artifacts.map(a => [a.id, a]));
  const lookup = (id, type) => {
    const a = artifacts.get(id);
    if (a?.type !== type || typeof a.content?.text !== 'string' || !a.content.text.trim() ||
        (a.workspaceId !== undefined && a.workspaceId !== actor.workspaceId) ||
        (a.projectId !== undefined && a.projectId !== actor.projectId)) return undefined;
    return { id: a.id, revision: a.revision, title: a.title, text: a.content.text };
  };
  const goal = lookup(pkg.id, 'work_package');
  const requirements = pkg.requirements.map(id => lookup(id, 'requirement'));
  const acceptance = pkg.acceptance.map(id => lookup(id, 'acceptance'));
  if (!goal || requirements.some(a => !a) || acceptance.some(a => !a)) return undefined;
  return { specificationDigest, goal: goal.text, requirements, acceptance, verification: pkg.verification, handoff: pkg.handoff };
}

function currentAttempt(store, card) {
  return own(store.attempts, card.view.activeAttemptId);
}

function blockers(store, card) {
  return values(store.decisions).filter(d => d.view.request.blockingCardIds.includes(card.view.id) && d.view.state !== 'answered');
}

const activeAt = (store, now) => values(store.attempts).filter(a => a.status === 'active' && a.expiresAt > now);

function hasCapacity(active, plan, actor) {
  return active.length < plan.input.maxParallel && !active.some(a => a.actorId === actor.actorId);
}

function visibleCard(state, store, card, actor, now, forReady = false) {
  const plan = store.plans[card.view.planDigest];
  const attempt = currentAttempt(store, card);
  const view = { ...card.view };
  if (view.state === 'active' && attempt.expiresAt <= now) {
    view.state = 'ready';
    view.activeAttemptId = null;
  }
  if (view.state === 'ready' && (!isCurrent(state, plan) || blockers(store, card).length)) view.state = 'waiting';
  if (view.state === 'parked' && forReady && attempt.actorId === actor.actorId && isCurrent(state, plan) &&
      !blockers(store, card).length) view.state = 'ready'; // Retains reservation ID for claim.resumeAttemptId.
  return view;
}

function touch(card, emit) {
  card.view.revision++;
  emit('card.changed', card.view.id, card.view.revision);
}

// This retires a local reservation under the caller's project lock. It does not
// settle a prerequisite, modify checkpoint history, or make a provider call.
export function retireSupersededCard(ctx) {
  const { actor, body, emit, now, params, state } = ctx;
  const card = authorizeCardRetirement(ctx);
  rev(card.view, body.expectedRevision);
  const plan = own(state.board.plans, card.view.planDigest);
  if (!state.approvedDigest || !plan || isCurrent(state, plan)) {
    conflict('plan_not_superseded', 'Only work from a superseded plan can be retired.');
  }
  const attempt = currentAttempt(state.board, card);
  if (!attempt || !['active', 'parked'].includes(card.view.state) || attempt.status !== card.view.state) {
    conflict('reservation_not_open', 'The card has no open reservation to retire.');
  }

  attempt.status = 'superseded';
  card.retirement = { actorId: actor.actorId, attemptId: attempt.id, reason: body.reason.trim(), at: now };
  card.view.state = 'canceled';
  card.view.activeAttemptId = null;
  touch(card, emit);
  return { ...card.view };
}

export function authorizeCardRetirement({ actor, params, state }) {
  if (actor?.actorType !== 'human' || !['owner', 'director'].includes(actor.role) ||
      !actor.scopes?.includes('batch:release')) deny();
  const card = lookupCard(state.board ?? {}, params.cardId);
  if (params.projectId !== actor.projectId || card.view.projectId !== actor.projectId) {
    fail(404, 'not_found', 'Object not found.');
  }
  return card;
}

function liveAttempt(ctx, store, card) {
  const { body, actor, now, state } = ctx;
  const attempt = currentAttempt(store, card);
  if (card.view.state !== 'active' || !attempt || attempt.status !== 'active' || attempt.id !== body.attemptId || attempt.fence !== body.fence ||
      attempt.expiresAt <= now) conflict('stale_lease', 'Lease is no longer current.');
  if (attempt.actorId !== actor.actorId) deny();
  rev(card.view, body.expectedRevision);
  demandCurrent(state, store.plans[card.view.planDigest]);
  return attempt;
}

function attemptView(attempt, card) {
  return { id: attempt.id, cardId: card.view.id, leaseExpiresAt: at(attempt.expiresAt), fence: attempt.fence, cardRevision: card.view.revision };
}

function addDecision(store, request, actor, now, group, emit, gate) {
  const decisionId = id('decision');
  const view = { id: decisionId, revision: 1, state: 'open', request: structuredClone(request) };
  store.decisions[decisionId] = { view, createdAt: now, sourceActorId: actor.actorId, group, ...(gate && { gate }) };
  emit('decision.changed', decisionId, 1);
  return view;
}

function createGate(store, batch, gateId, ctx) {
  const group = digest(['batch_release', batch.id, gateId]);
  return addDecision(store, {
    kind: 'batch_release', title: `Wave gate: ${gateId}`, context: 'Confirm this wave before releasing the next wave.',
    affected: [{ type: 'batch', id: batch.id, revision: 1 }], blockingCardIds: [], evidenceIds: [], ownerRole: 'owner',
    options: [
      { id: 'pass', label: 'Pass gate', consequence: 'Allows the next wave if all prerequisites and gates pass.' },
      { id: 'block', label: 'Block gate', consequence: 'Keeps subsequent waves blocked.' },
    ],
  }, ctx.actor, ctx.now, group, ctx.emit, { batchId: batch.id, gateId }).id;
}

function release(ctx, store) {
  const { params, body, state, actor, emit } = ctx;
  const plan = requireItem(own(store.plans, body.planDigest));
  if (plan.view.id !== params.planId) fail(404, 'not_found', 'Object not found.');
  rev(plan.view, body.expectedRevision);
  demandCurrent(state, plan);
  const wave = plan.view.manifest.waves[body.wave - 1];
  if (!wave) invalid('invalid_wave', 'Unknown wave for this manifest.');
  const prior = own(plan.batches, wave.index);
  if (prior !== undefined) {
    if (prior !== params.batchId) conflict('batch_already_released', 'Wave already has a materialized batch.');
    return store.batches[prior].receipt;
  }
  if (own(store.batches, params.batchId)) conflict('batch_id_conflict', 'Batch ID has already been used.');
  const selected = own(store.approvedPlans, state.approvedDigest);
  if (selected && selected !== body.planDigest) conflict('plan_already_selected', 'An approved plan is already released for this specification.');
  if (values(store.attempts).some(a => store.cards[a.cardId].view.planDigest !== body.planDigest &&
      (a.status === 'parked' || (a.status === 'active' && a.expiresAt > ctx.now)))) {
    conflict('prior_work_reserved', 'Reconcile prior live or parked work before releasing another plan.');
  }
  if (wave.index > 1) {
    const previous = own(store.batches, own(plan.batches, wave.index - 1));
    if (!previous || previous.receipt.cardIds.some(cardId => !terminal(own(store.cards, cardId))) ||
        previous.gates.some(decisionId => own(store.decisions, decisionId)?.answer?.choiceId !== 'pass')) {
      conflict('wave_blocked', 'Earlier wave work or gates have not passed.');
    }
  }
  const packages = new Map(plan.input.packages.map(pkg => [pkg.id, pkg]));
  const cardIdFor = pkgId => `card_${digest([actor.workspaceId, actor.projectId, body.planDigest, pkgId])}`;
  if (wave.packages.some(pkgId => packages.get(pkgId).dependsOn.some(dep => !terminal(own(store.cards, cardIdFor(dep)))))) {
    conflict('wave_blocked', 'Prerequisite package is not settled.');
  }
  const cardIds = wave.packages.map(cardIdFor);
  const receipt = { batchId: params.batchId, planDigest: body.planDigest, cardIds };
  const batch = { id: params.batchId, wave: wave.index, receipt, gates: [] };
  for (let i = 0; i < cardIds.length; i++) {
    const pkg = packages.get(wave.packages[i]);
    const view = { id: cardIds[i], projectId: actor.projectId, packageId: pkg.id, revision: 1, state: 'ready',
      title: pkg.title, planDigest: body.planDigest, activeAttemptId: null };
    store.cards[view.id] = { view, batchId: batch.id, lastFence: '0', comments: [], submissions: [], reviews: [] };
  }
  store.approvedPlans[state.approvedDigest] = body.planDigest;
  store.batches[batch.id] = batch;
  plan.batches[wave.index] = batch.id;
  emit('batch.released', batch.id, 1);
  batch.gates = wave.gates.map(gateId => createGate(store, batch, gateId, ctx));
  return receipt;
}

function claim(ctx, store, card) {
  const { body, actor, state, now, emit } = ctx;
  rev(card.view, body.expectedRevision);
  const plan = store.plans[card.view.planDigest];
  demandCurrent(state, plan);
  if (blockers(store, card).length) conflict('decision_pending', 'The card is waiting for a decision.');
  const prior = currentAttempt(store, card);
  let resume = false;
  if (card.view.state === 'parked') {
    if (prior.actorId !== actor.actorId) deny();
    if (body.resumeAttemptId !== prior.id) conflict('reservation_required', 'Use the parked attempt ID to resume.');
    const saved = prior.checkpoints.at(-1);
    if (digest(loadArtifact(state, actor, saved.id)) !== saved.digest) conflict('checkpoint_changed', 'The parked checkpoint changed.');
    resume = true;
  } else if (body.resumeAttemptId || (card.view.state !== 'ready' && !(card.view.state === 'active' && prior.expiresAt <= now))) {
    conflict('card_not_claimable', 'The card is not claimable.');
  }
  if (!hasCapacity(activeAt(store, now), plan, actor)) conflict('capacity_exhausted', 'No active slot is available.');
  const attempt = resume ? prior : { id: id('attempt'), cardId: card.view.id, actorId: actor.actorId };
  if (!resume) {
    if (prior) prior.status = 'expired';
    attempt.branch = `rizzforge/${attempt.id}`;
    store.attempts[attempt.id] = attempt;
  }
  attempt.status = 'active';
  attempt.expiresAt = now + leaseLength;
  attempt.fence = card.lastFence = (BigInt(card.lastFence) + 1n).toString();
  card.view.activeAttemptId = attempt.id;
  card.view.state = 'active';
  touch(card, emit);
  return attemptView(attempt, card);
}

function park(ctx, store, card) {
  const { body, actor, state, now, emit } = ctx;
  const attempt = liveAttempt(ctx, store, card);
  const checkpoint = loadArtifact(state, actor, body.checkpointId);
  const binding = checkpoint.content ?? checkpoint;
  if (checkpoint.type !== 'checkpoint' || binding.cardId !== card.view.id || binding.attemptId !== attempt.id || binding.fence !== attempt.fence) {
    invalid('invalid_checkpoint', 'Checkpoint must belong to the current attempt and fence.');
  }
  const decision = lookupDecision(store, body.decisionId);
  if (!['open', 'snoozed'].includes(decision.view.state) || !decision.view.request.blockingCardIds.includes(card.view.id)) {
    conflict('decision_not_blocking', 'Use an unresolved decision that blocks the card.');
  }
  attempt.checkpoints = [...(attempt.checkpoints ?? []), { id: body.checkpointId, digest: digest(checkpoint), decisionId: body.decisionId, fence: attempt.fence, parkedAt: now }];
  attempt.status = 'parked';
  card.view.state = 'parked';
  touch(card, emit);
  return card.view;
}

function submit(ctx, store, card) {
  const { body, state, actor, emit, now } = ctx;
  const attempt = liveAttempt(ctx, store, card);
  if (blockers(store, card).length) conflict('decision_pending', 'The card is waiting for a decision.');
  const evidence = body.evidence;
  const local = evidence.mode === 'local-only';
  const providerFields = ['repositoryId', 'baseRef', 'pullNumber'].filter(key => Object.hasOwn(evidence, key));
  if (local) {
    const forbidden = [...providerFields, ...(Object.hasOwn(evidence, 'headSha') ? ['headSha'] : [])];
    if (forbidden.length) invalid('local_evidence_only', 'Remove commit and repository fields from local-only evidence.', ...forbidden.map(key => `$/evidence/${key}`));
  } else {
    if (!evidence.headSha) invalid('exact_head_required', 'Use the exact 40-character lowercase commit SHA, or explicitly choose local-only with no repository fields.', '$/evidence/headSha');
    if (providerFields.length !== 0 && providerFields.length !== 3) invalid('incomplete_repository_tuple', 'Supply repositoryId, baseRef and pullNumber together for repository-backed evidence.', ...['repositoryId', 'baseRef', 'pullNumber'].filter(key => !providerFields.includes(key)).map(key => `$/evidence/${key}`));
  }
  const pkg = store.plans[card.view.planDigest].input.packages.find(p => p.id === card.view.packageId);
  const requirements = new Set(evidence.requirements);
  if (requirements.size !== evidence.requirements.length || requirements.size !== pkg.requirements.length || !pkg.requirements.every(req => requirements.has(req))) {
    invalid('requirements_mismatch', 'Copy requirementIds from card show; include each exactly once.', '$/evidence/requirements');
  }
  if (!evidence.artifactIds.length || new Set(evidence.artifactIds).size !== evidence.artifactIds.length) invalid('evidence_required', 'Attach at least one distinct evidence artifact ID, such as a verification checkpoint.', '$/evidence/artifactIds');
  if (!evidence.tests.length) invalid('evidence_required', 'Provide at least one test entry with its actual outcome and evidence artifact.', '$/evidence/tests');
  const refs = Object.fromEntries(evidence.artifactIds.map(artifactId => {
    const artifact = loadArtifact(state, actor, artifactId);
    const bound = artifact.type === 'checkpoint' && own(state.checkpoints, artifactId) && artifact.content;
    if (bound && (bound.cardId !== card.view.id || bound.attemptId !== attempt.id || bound.actorId !== actor.actorId)) {
      fail(404, 'not_found', 'Object not found.');
    }
    return [artifactId, digest(artifact)];
  }));
  const unattachedTest = evidence.tests.findIndex(test => !Object.hasOwn(refs, test.artifactId));
  if (unattachedTest !== -1) invalid('missing_test_artifact', 'Reference an ID included in evidence.artifactIds.', `$/evidence/tests/${unattachedTest}/artifactId`);
  card.submissions.push({ attemptId: attempt.id, actorId: actor.actorId, at: now, revision: card.view.revision + 1,
    evidence: structuredClone(evidence), evidenceDigest: digest({ evidence, artifacts: refs }), refs });
  attempt.status = 'submitted';
  card.view.state = local ? 'local_submitted' : 'review';
  card.view.activeAttemptId = null;
  touch(card, emit);
  return card.view;
}

function review(ctx, store, card) {
  const { state, body, actor, now, emit } = ctx;
  rev(card.view, body.expectedRevision);
  demandCurrent(state, store.plans[card.view.planDigest]);
  const submission = card.submissions.at(-1);
  if (card.view.state !== 'review' || !submission) conflict('not_in_review', 'The card has no current submission in review.');
  if (submission.actorId === actor.actorId) deny();
  if (submission.evidence.headSha !== body.headSha || submission.evidenceDigest !== body.evidenceDigest) {
    conflict('submission_mismatch', 'Review must match the submitted exact head and evidence digest.');
  }
  if (body.verdict === 'accept') {
    if (blockers(store, card).length) conflict('decision_pending', 'The card is waiting for a decision.');
    for (const [artifactId, frozenDigest] of Object.entries(submission.refs)) {
      if (digest(loadArtifact(state, actor, artifactId)) !== frozenDigest) conflict('evidence_changed', 'A submitted evidence artifact changed.');
    }
    if (submission.evidence.tests.some(test => test.outcome !== 'passed')) conflict('verification_incomplete', 'Passing evidence is required for fixture acceptance.');
  }
  card.reviews.push({ ...structuredClone(body), at: now, actorId: actor.actorId, deviceId: actor.deviceId ?? null, attemptId: submission.attemptId, submissionRevision: submission.revision });
  card.view.state = body.verdict === 'rework' ? 'ready' : submission.evidence.repositoryId ? 'merge_eligible' : 'accepted';
  touch(card, emit);
  return card.view;
}

function createDecision(ctx, store) {
  const { body, state, actor, emit, now } = ctx;
  const optionIds = new Set(body.options.map(o => o.id));
  if (!optionIds.size || optionIds.size !== body.options.length || (body.recommendationId && !optionIds.has(body.recommendationId))) {
    if (!optionIds.size || optionIds.size !== body.options.length) invalid('invalid_options', 'Provide at least one option with a distinct ID, label and consequence.', '$/options');
    invalid('invalid_options', 'Use an ID in options, or omit the recommendation.', '$/recommendationId');
  }
  if (!roleSets.answer.includes(body.ownerRole)) invalid('invalid_owner_role', 'Choose the eligible human role that owns this decision.', '$/ownerRole');
  if (!body.affected.length && !body.blockingCardIds.length) invalid('target_required', 'Include a target with its current revision or a card that this decision blocks.', '$/affected', '$/blockingCardIds');
  const blockingCards = [...new Set(body.blockingCardIds)].map(cardId => lookupCard(store, cardId));
  if (blockingCards.length !== body.blockingCardIds.length) invalid('invalid_blockers', 'List each blocking card once.', '$/blockingCardIds');
  for (const card of blockingCards) {
    const attempt = currentAttempt(store, card);
    if (actor.role !== 'owner' && (attempt?.actorId !== actor.actorId || attempt.status !== 'active' || attempt.expiresAt <= now)) deny();
    if (terminal(card) || ['canceled', 'local_submitted', 'merge_eligible'].includes(card.view.state)) conflict('card_not_blockable', 'Card is no longer blockable.');
  }
  const targets = new Set();
  for (const target of body.affected) {
    const { type, id, revision } = target;
    const key = `${type}:${id}`;
    if (targets.has(key)) invalid('duplicate_target', 'List each target once.', '$/affected');
    targets.add(key);
    if (type === 'card') {
      rev(lookupCard(store, id).view, revision);
    } else if (type === 'attempt') {
      const attempt = requireItem(own(store.attempts, id));
      const card = lookupCard(store, attempt.cardId);
      if (actor.role !== 'owner' && attempt.actorId !== actor.actorId) deny();
      if (currentAttempt(store, card)?.id !== id) conflict('attempt_not_current', 'Attempt is no longer current.');
      rev(card.view, revision);
    } else if (type === 'batch') {
      requireItem(own(store.batches, id));
      rev({ revision: 1 }, revision);
    } else if (type === 'artifact') {
      rev(loadArtifact(state, actor, id), revision);
    } else {
      invalid('unsupported_target', 'Use a card, attempt, batch or artifact target.', '$/affected');
    }
  }
  for (const artifactId of body.evidenceIds) loadArtifact(state, actor, artifactId);
  const group = digest([body.kind, [...targets].sort(), [...body.blockingCardIds].sort()]);
  const decision = addDecision(store, body, actor, now, group, emit);
  for (const card of blockingCards) touch(card, emit);
  return decision;
}

function answerDecision(ctx, store) {
  const { params, body, state, actor, now, emit } = ctx;
  const decision = lookupDecision(store, params.decisionId);
  const { view } = decision;
  rev(view, body.expectedRevision);
  if (!['open', 'snoozed'].includes(view.state)) conflict('decision_closed', 'Decision is no longer open.');
  if (!view.request.options.some(option => option.id === body.choiceId)) invalid('unknown_choice', 'Use a choiceId from request.options on the decision.', '$/choiceId');
  const sameScope = view.request.affected.some(target => target.type === body.scope) ||
    (body.scope === 'card' && view.request.blockingCardIds.length > 0) ||
    (body.scope === 'attempt' && view.request.blockingCardIds.length === 1 &&
      currentAttempt(store, lookupCard(store, view.request.blockingCardIds[0]))?.checkpoints?.at(-1)?.decisionId === view.id);
  if (['project', 'workspace'].includes(body.scope)) invalid('scope_promotion_required', 'Use work scope; broader policy needs separate authorization.', '$/scope');
  if (!sameScope) invalid('scope_mismatch', 'Match the scope to the affected work.', '$/scope');
  if (body.scope === 'attempt' && view.request.blockingCardIds.some(cardId => {
    const attempt = currentAttempt(store, lookupCard(store, cardId));
    return !attempt || !(attempt.checkpoints?.at(-1)?.decisionId === view.id ||
      view.request.affected.some(target => target.type === 'attempt' && target.id === attempt.id));
  })) invalid('scope_mismatch', 'Attempt answers must refer to the current attempt for each blocking card.', '$/scope');
  if (body.scope === 'batch' && view.request.blockingCardIds.some(cardId =>
    !view.request.affected.some(target => target.type === 'batch' && target.id === lookupCard(store, cardId).batchId))) {
    invalid('scope_mismatch', 'A batch answer can only resolve blockers in that batch.', '$/scope');
  }
  if (decision.gate) {
    if (body.scope !== 'batch') invalid('scope_mismatch', 'Wave gates require a batch answer.', '$/scope');
    const batch = store.batches[decision.gate.batchId];
    demandCurrent(state, store.plans[batch.receipt.planDigest]);
    if (body.choiceId === 'pass' && batch.receipt.cardIds.some(cardId => !terminal(own(store.cards, cardId)))) {
      conflict('wave_blocked', 'Settle all wave cards before passing its gate.');
    }
  }
  decision.answer = { ...structuredClone(body), actorId: actor.actorId, at: now };
  view.state = 'answered';
  view.revision++;
  emit('decision.changed', view.id, view.revision);
  for (const cardId of view.request.blockingCardIds) touch(lookupCard(store, cardId), emit);
  return view;
}

function handle(ctx, store) {
  const { op, params, body, state, actor, now, emit } = ctx;
  if (op === 'compilePlan') {
    const compiled = preparePlan(body);
    if (compiled.input.projectId !== actor.projectId) fail(404, 'not_found', 'Object not found.');
    const { manifest, input } = compiled;
    const key = manifest.planDigest;
    if (!own(store.plans, key)) {
      store.plans[key] = { view: { id: `plan_${key}`, revision: 1, specificationDigest: input.specificationDigest, manifest }, input, batches: {} };
    }
    return manifest;
  }
  if (op === 'listPlans') return paginate(op, params, actor, store, values(store.plans).map(p => [p.view.id, p.view]));
  if (op === 'releaseBatch') return release(ctx, store);
  if (op === 'listReadyCards') {
    const active = activeAt(store, now);
    const ready = values(store.cards).filter(card => hasCapacity(active, store.plans[card.view.planDigest], actor))
      .map(card => visibleCard(state, store, card, actor, now, true)).filter(card => card.state === 'ready');
    return paginate(op, params, actor, store, ready.map(card => [card.id, card]));
  }
  if (op === 'listDecisions') {
    const entries = values(store.decisions).map(({ view, createdAt }) => {
      const actionable = ['open', 'snoozed'].includes(view.state);
      const due = view.request.deadline ? at(Date.parse(view.request.deadline)) : '~';
      return [`${actionable ? 0 : 1}|${due}|${at(createdAt)}|${view.id}`, view];
    });
    return paginate(op, params, actor, store, entries);
  }
  if (op === 'getDecision') {
    const { view, answer } = lookupDecision(store, params.decisionId);
    // Project readers can find the chosen option and accountable human; never expose the stored write body or internal inbox metadata.
    return { ...view, ...(view.state === 'answered' && answer && {
      answer: { choiceId: answer.choiceId, actorId: answer.actorId, answeredAt: at(answer.at) },
    }) };
  }
  if (op === 'createDecision') return createDecision(ctx, store);
  if (op === 'answerDecision') return answerDecision(ctx, store);

  const card = lookupCard(store, params.cardId);
  switch (op) {
    case 'getCard': {
      const plan = store.plans[card.view.planDigest];
      const pkg = plan.input.packages.find(p => p.id === card.view.packageId);
      // The Studio aggregate also calls getCard internally; keep its rows
      // lightweight. The detail route returns the full packet once per read.
      const work = pkg && (!ctx.route || ctx.route.op === 'getCard') && frozenWork(state, actor, plan, pkg);
      return { ...visibleCard(state, store, card, actor, now), ...(pkg && { requirementIds: pkg.requirements }), ...(work && { work }) };
    }
    case 'checkpointCard': {
      const attempt = liveAttempt(ctx, store, card);
      if (!body.text.trim() || body.text.includes('\0')) invalid('invalid_checkpoint', 'Provide nonblank checkpoint text without NUL characters.', '$/text');
      const checkpointId = id('checkpoint');
      (state.checkpoints ??= {})[checkpointId] = { id: checkpointId, type: 'checkpoint', title: 'Work checkpoint', revision: 1,
        provenanceIds: [], content: { cardId: card.view.id, attemptId: attempt.id, fence: attempt.fence, text: body.text, actorId: actor.actorId } };
      emit('card.changed', card.view.id, card.view.revision);
      return { checkpointId };
    }
    case 'claimCard': return claim(ctx, store, card);
    case 'heartbeatCard': {
      const attempt = liveAttempt(ctx, store, card);
      attempt.expiresAt = now + leaseLength;
      touch(card, emit);
      return attemptView(attempt, card);
    }
    case 'parkCard': return park(ctx, store, card);
    case 'submitCard': return submit(ctx, store, card);
    case 'reviewCard': return review(ctx, store, card);
    case 'commentOnCard': {
      const comment = { id: id('comment'), actorId: actor.actorId, body: body.body, createdAt: at(now) };
      card.comments.push(comment);
      emit('card.changed', card.view.id, card.view.revision);
      return comment;
    }
  }
}

export function board(ctx) {
  const { op, params, body, state } = ctx;
  if (!authorizeBoard(ctx)) return undefined;
  const operation = operations.get(op);
  for (const parameter of operation.parameters.filter(p => p.in === 'path')) {
    if (validate(parameter.schema, params[parameter.name])) fail(400, 'invalid_parameter', 'Invalid path parameter.');
  }
  const requestSchema = operation.requestBody?.content['application/json'].schema;
  if (requestSchema && op !== 'compilePlan') {
    const issue = validate(requestSchema, body, resolve);
    if (issue) fail(422, 'invalid_input', 'Invalid request body.', { fields: [{ path: issue, code: 'invalid_input' }] });
  }
  const store = state.board ?? {
    plans: {}, approvedPlans: {}, batches: {}, cards: {}, attempts: {}, decisions: {},
  };
  const result = handle(ctx, store);
  if (requestSchema && !state.board) {
    store.cursorKey = randomBytes(32).toString('hex');
    state.board = store;
  }
  return structuredClone(result);
}

// Optional authenticated read projection for the internal UI. No public v1
// endpoint exposes the pending submission's evidence digest or exact head.
export function pendingReview(ctx) {
  authorizeBoard({ ...ctx, op: 'reviewCard' });
  if (!ctx.actor.scopes.includes('workspace:read')) deny();
  const card = lookupCard(ctx.state.board, ctx.params.cardId);
  const submission = card.submissions.at(-1);
  if (card.view.state !== 'review' || !submission) conflict('not_in_review', 'The card has no current submission in review.');
  if (submission.actorId === ctx.actor.actorId) deny();
  return structuredClone({ cardId: card.view.id, expectedRevision: card.view.revision,
    headSha: submission.evidence.headSha, evidenceDigest: submission.evidenceDigest, evidence: submission.evidence });
}
