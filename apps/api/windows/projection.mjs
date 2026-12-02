import { id, liveAttempts, liveWindowClaims, own, planFor, policyIssue, statusAt, values } from './index.mjs';

const iso = ms => new Date(ms).toISOString();
const settled = card => ['accepted', 'integrated'].includes(card?.view.state);
const sorted = set => [...set].sort();
const counts = window => ({ used: window.claims.length, remaining: window.maxClaims - window.claims.length });
const report = (ctx, window) => ({ id: window.id, revision: window.revision, mode: window.mode, status: statusAt(window, ctx.now),
  authorizerId: window.authorizerId, policyVersion: window.policyVersion, planDigest: window.planDigest,
  packageIds: window.packages.map(p => p.packageId), agentIds: [...window.agentIds], repositoryIds: [...window.repositoryIds],
  startsAt: iso(window.startsAt), expiresAt: iso(window.expiresAt), asOf: iso(ctx.now),
  ...(typeof ctx.watermark === 'string' && { watermark: ctx.watermark }), maxClaims: window.maxClaims,
  maxParallel: window.maxParallel, claims: counts(window) });

// Plan order and blockers are projected from the frozen board, never request fields.
function runway(ctx, window) {
  const board = ctx.state.board;
  const plan = planFor(ctx.state, window);
  if (!plan) return [];
  const pkgs = new Map(plan.input.packages.map(pkg => [pkg.id, pkg]));
  const cards = new Map(values(board.cards).filter(c => c.view.planDigest === window.planDigest).map(c => [c.view.packageId, c]));
  const decisionIds = new Map();
  for (const { view } of values(board.decisions)) if (view.state !== 'answered') {
    for (const cardId of view.request.blockingCardIds) {
      if (!decisionIds.has(cardId)) decisionIds.set(cardId, []);
      decisionIds.get(cardId).push(view.id);
    }
  }
  const scope = new Map(window.packages.map(pkg => [pkg.packageId, pkg.repositoryId]));
  const rows = [];
  const gateIds = [];
  for (const wave of plan.view.manifest.waves) {
    for (const packageId of wave.packages) {
      if (!scope.has(packageId)) continue;
      const pkg = pkgs.get(packageId);
      const card = cards.get(packageId);
      const attempt = own(board.attempts, card?.view.activeAttemptId);
      const decisionList = sorted(new Set(decisionIds.get(card?.view.id)));
      const deps = pkg.dependsOn.filter(dep => !settled(cards.get(dep)));
      const reasons = [];
      let availability = 'ready';
      if (settled(card) || card?.view.state === 'canceled') availability = card.view.state;
      else if (card?.view.state === 'active' && attempt?.expiresAt > ctx.now) availability = 'active';
      else if (!card || !own(plan.batches, wave.index)) { availability = 'release-gated'; reasons.push('owner_release_required'); }
      else if (decisionList.length) { availability = 'decision-gated'; reasons.push('open_decisions'); }
      else if (deps.length || card.view.state === 'review') { availability = 'verification-gated'; reasons.push('unsettled_prerequisite_or_review'); }
      else if (card.view.state === 'merge_eligible') { availability = 'approval-gated'; reasons.push('manual_merge_required'); }
      else if (card.view.state === 'parked' && (!window.agentIds.includes(attempt?.actorId) || !attempt.checkpoints?.length)) {
        availability = 'resource-blocked'; reasons.push('reserved');
      } else if (!['ready', 'active', 'parked'].includes(card.view.state)) { availability = 'blocked'; reasons.push('board_not_claimable'); }
      if (deps.length && !reasons.includes('unsettled_prerequisite_or_review')) reasons.push('unsettled_prerequisite');
      if (decisionList.length && !reasons.includes('open_decisions')) reasons.push('open_decisions');
      rows.push({ packageId, cardId: card?.view.id ?? null, repositoryId: scope.get(packageId), wave: wave.index,
        availability, reasons, blockedByPackages: [...deps], decisionIds: decisionList,
        priorGateDecisionIds: availability === 'release-gated' ? sorted(gateIds).slice(0, 64) : [],
        reservedAgentId: card?.view.state === 'parked' ? attempt?.actorId ?? null : null, effortMinutes: pkg.effortMinutes });
    }
    const batch = own(board.batches, own(plan.batches, wave.index));
    if (batch) gateIds.push(...batch.gates.filter(gateId => own(board.decisions, gateId)?.answer?.choiceId !== 'pass'));
  }
  return rows;
}

function forecast(ctx, window, rows, issue) {
  const begin = Math.max(ctx.now, window.startsAt);
  const status = statusAt(window, ctx.now);
  const horizon = ['active', 'scheduled'].includes(status) ? Math.max(begin, window.expiresAt) : begin;
  const attemptHolds = liveAttempts(ctx);
  const busy = new Set(attemptHolds.map(a => a.actorId));
  const agents = window.agentIds.filter(a => !busy.has(a)).map(agentId => ({ agentId, next: begin }));
  const slots = Math.max(0, Math.min(window.maxParallel - liveWindowClaims(ctx, window).length,
    (planFor(ctx.state, window)?.input.maxParallel ?? 0) - attemptHolds.length, agents.length));
  const slotTimes = Array(slots).fill(begin);
  const projected = [];
  const ready = rows.filter(row => row.availability === 'ready');
  const claimLimit = counts(window).remaining;
  const enabled = !issue && window.mode === 'implementation-only' && horizon > begin && claimLimit > 0;
  for (const row of ready) {
    const eligible = agents.filter(a => row.reservedAgentId === null || a.agentId === row.reservedAgentId);
    if (!enabled) { row.availability = 'authorization-gated'; row.reasons.push(issue ?? (claimLimit ? 'window_not_active_for_agents' : 'claim_budget_exhausted')); }
    else if (!slots || !eligible.length) { row.availability = 'resource-blocked'; row.reasons.push('current_actor_or_slot_held'); }
    if (!enabled || projected.length >= claimLimit || !slots || !eligible.length || !Number.isSafeInteger(row.effortMinutes)) continue;
    const earliest = eligible.reduce((a, b) => a.next <= b.next ? a : b);
    const slot = slotTimes.indexOf(Math.min(...slotTimes));
    const finish = Math.max(earliest.next, slotTimes[slot]) + row.effortMinutes * 60_000;
    if (finish > horizon) continue;
    earliest.next = slotTimes[slot] = finish;
    projected.push(row.packageId);
  }
  return { confidence: 'low', from: iso(begin), until: iso(horizon),
    estimatedCardCount: { min: 0, max: projected.length }, projectedPackageIds: projected,
    unknownEffortPackageIds: rows.filter(row => row.effortMinutes === null && !['accepted', 'integrated', 'canceled'].includes(row.availability)).map(row => row.packageId),
    assumptions: ['estimates use plan effort, not observed duration; verification and downstream release are not predicted',
      'current leases hold slots throughout the estimate; selected agents still need live authorization and parked checkpoints',
      'only already released work is counted'] };
}

export function projectWindow(ctx, window) {
  const issue = policyIssue(ctx, window) ?? null;
  const rows = runway(ctx, window);
  return { window: report(ctx, window), policyIssue: issue, forecast: forecast(ctx, window, rows, issue), packages: rows };
}

function externalActions(ctx, window) {
  // Optional, provider-service-owned projection. This reducer neither writes it nor trusts it for authorization.
  const scope = new Set(window.repositoryIds);
  const actions = values(ctx.state.windowProviderActions).filter(action => action?.windowId === window.id &&
    action.workspaceId === ctx.actor.workspaceId && action.projectId === ctx.actor.projectId && id(action.id) &&
    scope.has(action.repositoryId) && ['dispatching', 'reconciling', 'merged', 'failed', 'invalidated'].includes(action.state));
  actions.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  function projection(action) {
    const confirmed = action.state === 'merged' && action.verified === true && typeof action.mergeSha === 'string' && /^[a-f0-9]{40}$/.test(action.mergeSha);
    return { id: action.id, repositoryId: action.repositoryId,
      ...(id(action.cardId) && { cardId: action.cardId }),
      state: confirmed ? 'merged' : action.state === 'merged' ? 'reconciling' : action.state,
      ...(confirmed && { mergeSha: action.mergeSha }) };
  }
  return { actions: actions.slice(0, 128).map(projection), truncated: actions.length > 128 };
}

export function handover(ctx, window) {
  // Keep availability consistent with preview and admission after a window
  // pauses or expires. Historical claims are still projected independently.
  const { window: summary, packages: upcoming } = projectWindow(ctx, window);
  const board = ctx.state.board;
  const claims = window.claims.map(claim => {
    const card = own(board?.cards, claim.cardId);
    const attempt = own(board?.attempts, claim.attemptId);
    const submission = card?.submissions.findLast(s => s.attemptId === claim.attemptId);
    const sameFence = attempt?.fence === claim.fence;
    let status = sameFence ? attempt.status : 'superseded';
    if (status === 'active' && attempt.expiresAt <= ctx.now) status = 'expired';
    return { ...claim, at: iso(claim.at), status,
      ...(submission && sameFence && { submissionRevision: submission.revision,
        evidence: { headSha: submission.evidence.headSha, evidenceDigest: submission.evidenceDigest,
        checks: submission.evidence.tests.slice(0, 32).map(t => ({ artifactId: t.artifactId, outcome: t.outcome })),
        checksTruncated: submission.evidence.tests.length > 32, hasFailedChecks: submission.evidence.tests.some(t => t.outcome === 'failed') } }) };
  });
  const claimedCardIds = new Set(window.claims.map(claim => claim.cardId));
  const observed = upcoming.filter(row => claimedCardIds.has(row.cardId) && settled(own(board.cards, row.cardId))).filter(row => {
    const submission = own(board.cards, row.cardId).submissions.at(-1);
    return submission && claims.some(claim => claim.cardId === row.cardId && claim.attemptId === submission.attemptId &&
      claim.submissionRevision === submission.revision);
  });
  const external = externalActions(ctx, window);
  return { window: summary, claims,
    integrated: observed.filter(row => row.availability === 'integrated').map(row => row.cardId),
    accepted: observed.filter(row => row.availability === 'accepted').map(row => row.cardId),
    failedChecks: sorted(new Set(claims.filter(claim => claim.evidence?.hasFailedChecks).map(claim => claim.cardId))),
    stoppedOrParked: sorted(new Set(claims.filter(claim => ['parked', 'expired', 'superseded'].includes(claim.status)).map(claim => claim.cardId))),
    humanNeeds: upcoming.filter(row => row.decisionIds.length || ['release-gated', 'verification-gated', 'approval-gated'].includes(row.availability)),
    upcoming: upcoming.filter(row => !['integrated', 'accepted', 'canceled'].includes(row.availability)),
    external, inFlight: external.actions.filter(action => ['dispatching', 'reconciling'].includes(action.state)) };
}
