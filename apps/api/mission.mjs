import { pendingReview } from './board/index.mjs';
import { digest, fail } from './store.mjs';
import { LOCAL_WINDOW_POLICY_VERSION } from './windows/http.mjs';
import { own, statusAt, values } from './windows/index.mjs';

const reviewerRoles = ['owner', 'director', 'reviewer'];

// Like the owner device list, but restricted to active devices in this project.
// Return actor choices, not device identifiers, fingerprints, or credentials.
async function activeActors({ actor, client }) {
  const { rows } = await client.query(`SELECT a.id, a.display_name AS name, a.actor_type AS type, a.role
    FROM identity_actors a WHERE a.workspace_id=$1 AND a.project_id=$2 AND a.revoked_at IS NULL
    AND ((a.actor_type='human' AND a.role IN ('owner','director','reviewer')) OR
      (a.actor_type='agent' AND a.role IN ('implementer','contributor')))
    AND EXISTS (SELECT 1 FROM identity_devices d WHERE d.actor_id=a.id AND d.workspace_id=a.workspace_id
      AND d.activated_at IS NOT NULL AND d.revoked_at IS NULL)
    ORDER BY a.display_name, a.id`, [actor.workspaceId, actor.projectId]);
  return rows;
}

function evidenceView(e) {
  return { headSha: e.headSha, artifactIds: [...e.artifactIds], requirements: [...e.requirements], risks: [...e.risks],
    tests: e.tests.map(({ command, outcome, artifactId }) => ({ command, outcome, artifactId })),
    repository: e.repositoryId ? { id: e.repositoryId, baseRef: e.baseRef, pullNumber: e.pullNumber } : null };
}

function cardView(ctx, card, assignments, owner, devices, blockerIds) {
  const { actor, state } = ctx;
  const { id, title, packageId, revision, state: status, planDigest } = card.view;
  const current = card.submissions.at(-1);
  const awaiting = status === 'review' && !!current;
  const distinct = current?.actorId !== actor.actorId;
  const hasReviewGrant = actor.scopes.includes('card:review') && assignments.includes(actor.actorId) && distinct;
  const authorized = awaiting && hasReviewGrant;
  const plan = own(state.board.plans, planDigest);
  const stale = !plan || plan.view.specificationDigest !== state.approvedDigest;
  let pending = null;
  if (authorized) {
    const { cardId, headSha, evidenceDigest, expectedRevision } = pendingReview({ ...ctx, params: { ...ctx.params, cardId: id } });
    if (!stale) pending = { cardId, headSha, evidenceDigest, expectedRevision };
  }
  const evidenceChanged = awaiting && Object.entries(current.refs).some(([id, frozen]) => {
    const artifact = own(state.artifacts, id) ?? own(state.checkpoints, id);
    return !artifact || (artifact.workspaceId !== undefined && artifact.workspaceId !== actor.workspaceId) ||
      (artifact.projectId !== undefined && artifact.projectId !== actor.projectId) || digest(artifact) !== frozen;
  });
  const acceptBlockers = [
    ...(stale ? ['The reviewed plan is not the current approved plan.'] : []),
    ...(blockerIds.length ? ['Resolve the open decisions in Studio before accepting.'] : []),
    ...(evidenceChanged ? ['A submitted attachment changed or is unavailable.'] : []),
    ...(awaiting && current.evidence.tests.some(t => t.outcome !== 'passed') ? ['Every submitted test must pass before acceptance.'] : []),
  ];
  const reviewed = new Map(card.reviews.map(r => [r.submissionRevision, r]));
  const submissions = card.submissions.slice().reverse().map(s => {
    const r = reviewed.get(s.revision);
    return { revision: s.revision, submittedBy: s.actorId, submittedAt: new Date(s.at).toISOString(),
      evidence: evidenceView(s.evidence), review: r ? { verdict: r.verdict, findings: [...r.findings],
        reviewerId: r.actorId, reviewedAt: new Date(r.at).toISOString() } : null };
  });
  const reviewReason = !awaiting || pending ? null : stale ? 'stale_plan'
    : !actor.scopes.includes('card:review') ? 'missing_scope'
    : !distinct ? 'submitter_cannot_self_review'
    : !assignments.includes(actor.actorId) ? 'not_assigned' : 'unavailable';
  return { id, title, packageId, revision, state: status, awaiting, blockerIds, submissions, pending, acceptBlockers, stale, reviewReason,
    ...(owner && { assignments: assignments.map(id => ({ id, name: devices.find(d => d.id === id)?.name ?? id,
      eligible: current?.actorId !== id && devices.some(d => d.id === id) })) }) };
}

function windowView(ctx, devices) {
  const { actor, state, now } = ctx;
  if (!['owner', 'director'].includes(actor.role)) return null;
  const localPolicy = !Object.hasOwn(state, 'windowPolicy') && !Object.hasOwn(state, 'windowProviderActions');
  const canAuthorize = ['window:authorize', 'batch:release'].every(scope => actor.scopes.includes(scope));
  const planDigest = own(state.board?.approvedPlans, state.approvedDigest);
  const plan = own(state.board?.plans, planDigest);
  const batches = [];
  if (localPolicy && canAuthorize && plan?.input.projectId === actor.projectId && plan.view.specificationDigest === state.approvedDigest) {
    for (const [key, id] of Object.entries(plan.batches)) {
      const b = own(state.board.batches, id);
      if (!b || b.id !== id || b.receipt?.batchId !== id || b.receipt.planDigest !== planDigest || String(b.wave) !== key) continue;
      const cards = b.receipt.cardIds.map(cardId => own(state.board.cards, cardId));
      if (!cards.length || cards.some(c => c?.batchId !== id || c.view.projectId !== actor.projectId || c.view.planDigest !== planDigest)) continue;
      batches.push({ id, wave: b.wave, cards: cards.map(c => ({ id: c.view.id, title: c.view.title })) });
    }
  }
  const windows = values(state.windows?.byId).filter(w => Array.isArray(w.batchIds) && !w.repositoryIds.length &&
    own(state.board?.plans, w.planDigest)?.input.projectId === actor.projectId);
  return { policyVersion: localPolicy && canAuthorize ? LOCAL_WINDOW_POLICY_VERSION : null, canAuthorize, batches,
    agents: canAuthorize ? devices.filter(d => d.type === 'agent').map(({ id, name }) => ({ id, name })) : [],
    items: windows.sort((a, b) => b.startsAt - a.startsAt || a.id.localeCompare(b.id)).map(w => ({ id: w.id,
      state: statusAt(w, now), mode: w.mode, revision: w.revision, current: state.windows.currentId === w.id,
      startsAt: new Date(w.startsAt).toISOString(), endsAt: new Date(w.expiresAt).toISOString(),
      maxClaims: w.maxClaims, claimsUsed: w.claims.length, maxParallel: w.maxParallel,
      agentIds: [...w.agentIds], batchIds: [...w.batchIds] })) };
}

export async function mission(ctx) {
  if (ctx.op !== 'studioMission') return undefined;
  const { actor, params, state } = ctx;
  if (!actor?.projectId || !actor.workspaceId || params.projectId !== actor.projectId) fail(404, 'not_found');
  if (ctx.method !== 'GET') fail(405, 'method_not_allowed');
  if (actor.actorType !== 'human' || !actor.scopes.includes('workspace:read') || !reviewerRoles.includes(actor.role)) fail(403, 'forbidden');
  const owner = actor.role === 'owner';
  const devices = owner || (actor.role === 'director' && actor.scopes.includes('window:authorize')) ? await activeActors(ctx) : [];
  const decisions = new Map();
  for (const { view } of values(state.board?.decisions)) if (view.state !== 'answered') {
    for (const id of view.request.blockingCardIds) {
      if (!decisions.has(id)) decisions.set(id, []);
      decisions.get(id).push(view.id);
    }
  }
  const cards = [];
  for (const card of values(state.board?.cards)) {
    const { id } = card.view;
    if (card.view.projectId !== actor.projectId || !card.submissions.length ||
        (!card.reviews.length && card.view.state !== 'review')) continue;
    const assignments = own(state.reviewAssignments, id) ?? [];
    if (!owner && (!actor.scopes.includes('card:review') || !assignments.includes(actor.actorId))) continue;
    cards.push(cardView(ctx, card, assignments, owner, devices, decisions.get(id) ?? []));
  }
  return { projectId: actor.projectId, watermark: ctx.watermark, asOf: new Date(ctx.now).toISOString(), fixture: state.fixture === true,
    ...(owner && { reviewers: devices.filter(d => d.type === 'human').map(({ id, name }) => ({ id, name })) }),
    cards: cards.sort((a, b) => Number(b.awaiting) - Number(a.awaiting) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id)),
    windows: windowView(ctx, devices) };
}
