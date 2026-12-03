import { projectWindow, handover } from './projection.mjs';

const maxDuration = 12 * 60 * 60_000;
const windowOps = new Set(['previewWindow', 'openWindow', 'pauseWindow', 'resumeWindow', 'stopWindow', 'windowHandover']);
const writes = new Set(['openWindow', 'pauseWindow', 'resumeWindow', 'stopWindow']);
const agentRoles = new Set(['agent', 'implementer', 'contributor', 'planner', 'reviewer']);
export const own = (object, key) => object && Object.hasOwn(object, key) ? object[key] : undefined;
export const values = object => Object.values(object ?? {});
export const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(value);
const repositoryId = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const hasScope = (actor, scope) => Array.isArray(actor?.scopes) && actor.scopes.includes(scope);
const sameProject = (record, actor) => record?.projectId === actor.projectId && record?.workspaceId === actor.workspaceId;

function fail(status, code) {
  throw Object.assign(new Error(code), { status, code });
}
const invalid = () => fail(422, 'invalid_window');
const conflict = code => fail(409, code);
const deny = () => fail(403, 'forbidden');
const notFound = () => fail(404, 'not_found');

function authorizeTarget({ actor, params }) {
  if (!actor?.projectId || !actor?.workspaceId || params.projectId !== actor.projectId) notFound();
  if (!id(actor.actorId)) deny();
}

// Call before looking up a C0 receipt. Do not re-run first-execution checks on replay.
export function authorizeWindow(ctx) {
  if (!windowOps.has(ctx.op)) return undefined;
  authorizeTarget(ctx);
  const { actor, op, params } = ctx;
  if (actor.actorType !== 'human' || !['owner', 'director'].includes(actor.role) || !hasScope(actor, 'workspace:read') ||
      ((writes.has(op) || (op === 'previewWindow' && params.windowId === undefined)) && !hasScope(actor, 'batch:release'))) deny();
  if (!(op === 'previewWindow' && params.windowId === undefined) && !id(params.windowId)) fail(400, 'invalid_parameter');
  return true;
}

function utc(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) invalid();
  const time = Date.parse(value);
  const canonical = value.length === 20 ? `${value.slice(0, -1)}.000Z` : value;
  if (!Number.isFinite(time) || new Date(time).toISOString() !== canonical) invalid();
  return time;
}

function exactKeys(body, keys) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== keys.length ||
      keys.some(key => !Object.hasOwn(body, key))) invalid();
}

function selection(list, predicate, min, max) {
  if (!Array.isArray(list) || list.length < min || list.length > max || !list.every(predicate) || new Set(list).size !== list.length) invalid();
  return [...list].sort();
}

export function statusAt(window, now) {
  if (window.status === 'stopped') return 'stopped';
  if (now >= window.expiresAt) return 'expired';
  if (window.status === 'paused') return 'paused';
  return now < window.startsAt ? 'scheduled' : 'active';
}

export function planFor(state, window) {
  return own(state.board?.plans, window.planDigest);
}

export function policyIssue(ctx, window) {
  const { state, actor } = ctx;
  const through = window.expiresAt;
  const policy = state.windowPolicy;
  const plan = planFor(state, window);
  if (!sameProject(policy, actor) || policy.enabled !== true || policy.version !== window.policyVersion ||
      !Number.isSafeInteger(policy.expiresAt) || ctx.now >= policy.expiresAt || through > policy.expiresAt) return 'window_policy_not_live';
  if (!plan || plan.input.projectId !== actor.projectId || plan.view.specificationDigest !== state.approvedDigest ||
      (own(state.board.approvedPlans, state.approvedDigest) ?? window.planDigest) !== window.planDigest) return 'window_plan_not_current';
  for (const { packageId, repositoryId: repoId } of window.packages) {
    const binding = own(own(policy.packageRepositories, window.planDigest), packageId);
    if (binding !== repoId || (repoId === null && policy.allowLocal !== true)) return 'window_package_not_verified';
    if (repoId !== null) {
      const repo = own(policy.repositories, repoId);
      if (!sameProject(repo, actor) || repo.repositoryId !== repoId || repo.verified !== true || repo.implementationAllowed !== true ||
          !Number.isSafeInteger(repo.expiresAt) || ctx.now >= repo.expiresAt || through > repo.expiresAt) return 'window_repository_not_verified';
    }
  }
}

function draft(ctx) {
  const { actor, state, body, now, params } = ctx;
  exactKeys(body, ['mode', 'planDigest', 'packageIds', 'agentIds', 'repositoryIds', 'startsAt', 'expiresAt', 'maxClaims', 'maxParallel']);
  if (!['manual', 'implementation-only'].includes(body.mode)) fail(422, 'unsupported_window_mode');
  if (!hash(body.planDigest) || !integer(body.maxClaims, 1, 128) || !integer(body.maxParallel, 1, body.maxClaims)) invalid();
  const packageIds = selection(body.packageIds, id, 1, 64);
  const agentIds = selection(body.agentIds, id, body.mode === 'manual' ? 0 : 1, 32);
  if (body.mode === 'manual' && agentIds.length) invalid();
  const repositoryIds = selection(body.repositoryIds, repositoryId, 0, 32);
  const startsAt = utc(body.startsAt);
  const expiresAt = utc(body.expiresAt);
  if (expiresAt <= now || expiresAt <= startsAt || expiresAt - Math.min(startsAt, now) > maxDuration) invalid();
  const plan = own(state.board?.plans, body.planDigest);
  if (!plan || plan.input.projectId !== actor.projectId) notFound();
  if (body.maxParallel > plan.input.maxParallel || (body.mode === 'implementation-only' && body.maxParallel > agentIds.length)) invalid();
  const policyVersion = state.windowPolicy?.version;
  if (!integer(policyVersion, 1, Number.MAX_SAFE_INTEGER)) deny();
  const planPackages = new Set(plan.input.packages.map(pkg => pkg.id));
  const bindings = own(state.windowPolicy.packageRepositories, body.planDigest);
  const packages = packageIds.map(packageId => {
    if (!planPackages.has(packageId)) invalid();
    const repoId = own(bindings, packageId);
    if (repoId !== null && !repositoryIds.includes(repoId)) fail(403, 'window_package_not_verified');
    return { packageId, repositoryId: repoId };
  });
  if (repositoryIds.some(repoId => !packages.some(pkg => pkg.repositoryId === repoId))) invalid();
  const window = { id: params.windowId ?? null, authorizerId: actor.actorId, policyVersion, mode: body.mode,
    planDigest: body.planDigest, packages, agentIds, repositoryIds, startsAt, expiresAt, maxClaims: body.maxClaims,
    maxParallel: body.maxParallel, revision: 1, status: 'open', claims: [] };
  const issue = policyIssue(ctx, window);
  if (issue) fail(403, issue);
  return window;
}

export function windowOp(ctx) {
  if (!authorizeWindow(ctx)) return undefined;
  const { state, op, params, body, now, emit } = ctx;
  const store = state.windows;
  const window = own(store?.byId, params.windowId);
  if (op === 'previewWindow' && params.windowId === undefined) return projectWindow(ctx, draft(ctx));
  if (op === 'openWindow') {
    const next = draft(ctx);
    if (window) conflict('window_id_used');
    const current = own(store?.byId, store?.currentId);
    if (current && !['expired', 'stopped'].includes(statusAt(current, now))) conflict('window_already_configured');
    if (values(store?.byId).length >= 32) fail(422, 'window_history_capacity');
    state.windows ??= { byId: {} };
    // Computed keys avoid triggering the legacy __proto__ setter.
    state.windows.byId = { ...state.windows.byId, [next.id]: next };
    state.windows.currentId = next.id;
    emit('authorization.changed', next.id, next.revision);
    return projectWindow(ctx, next);
  }
  if (!window) notFound();
  if (op === 'previewWindow') return projectWindow(ctx, window);
  if (op === 'windowHandover') return handover(ctx, window);
  exactKeys(body, ['expectedRevision']);
  if (!integer(body.expectedRevision, 1, Number.MAX_SAFE_INTEGER)) invalid();
  if (window.revision !== body.expectedRevision) conflict('revision_conflict');
  const status = statusAt(window, now);
  const allowed = op === 'pauseWindow' ? ['active', 'scheduled'] : op === 'resumeWindow' ? ['paused'] : ['active', 'scheduled', 'paused'];
  if (store.currentId !== window.id || !allowed.includes(status)) conflict('window_transition_denied');
  if (op === 'resumeWindow') {
    const issue = policyIssue(ctx, window);
    if (issue) fail(403, issue);
  }
  window.status = op === 'pauseWindow' ? 'paused' : op === 'stopWindow' ? 'stopped' : 'open';
  window.revision++;
  emit('authorization.changed', window.id, window.revision);
  return projectWindow(ctx, window);
}

const admissionBrand = Symbol('server-created claim admission');

function claimScope(ctx) {
  authorizeTarget(ctx);
  if (!agentRoles.has(ctx.actor.role) || !hasScope(ctx.actor, 'card:claim')) deny();
  const store = ctx.state.windows;
  const window = own(store?.byId, store?.currentId);
  if (!window && (store || ctx.windowRequired !== false)) fail(403, 'window_required');
  return window;
}

function claimCardInWindow(ctx, window) {
  if (statusAt(window, ctx.now) !== 'active') fail(403, 'window_not_active');
  if (window.mode !== 'implementation-only' || !window.agentIds.includes(ctx.actor.actorId)) deny();
  const issue = policyIssue(ctx, window);
  if (issue) fail(403, issue);
  const card = own(ctx.state.board?.cards, ctx.params.cardId);
  if (!card || card.view.projectId !== ctx.actor.projectId) notFound();
  if (card.view.planDigest !== window.planDigest || !window.packages.some(pkg => pkg.packageId === card.view.packageId)) deny();
  return card;
}

export const liveAttempts = ({ state, now }) => values(state.board?.attempts).filter(a => a.status === 'active' && a.expiresAt > now);
export const liveWindowClaims = (ctx, window) => {
  const attempts = ctx.state.board?.attempts;
  return window.claims.filter(claim => {
    const attempt = own(attempts, claim.attemptId);
    return attempt?.fence === claim.fence && attempt.status === 'active' && attempt.expiresAt > ctx.now;
  });
};

// Only for first execution of claimCard, after replay lookup and before board(ctx).
export function admitClaim(ctx) {
  if (ctx.op !== 'claimCard' || ctx.actor?.actorType !== 'agent') return null;
  const window = claimScope(ctx);
  if (!window) return null;
  const card = claimCardInWindow(ctx, window);
  if (window.claims.length >= window.maxClaims) conflict('window_claim_budget_exhausted');
  if (liveWindowClaims(ctx, window).length >= window.maxParallel) conflict('window_capacity_exhausted');
  return Object.freeze({ [admissionBrand]: true, state: ctx.state, windowId: window.id, actorId: ctx.actor.actorId,
    cardId: card.view.id, revision: card.view.revision, requestedResume: ctx.body?.resumeAttemptId });
}

// Run before commit, only after board succeeds; a throw rolls back the board too.
export function countClaim(ctx) {
  if (ctx.op !== 'claimCard' || ctx.actor?.actorType !== 'agent') return;
  const window = claimScope(ctx);
  if (!window && ctx.admission == null) return;
  const admission = ctx.admission;
  const { result, actor, state, params, now } = ctx;
  if (!admission?.[admissionBrand] || admission.state !== state || admission.windowId !== window?.id || admission.actorId !== actor.actorId ||
      admission.cardId !== params.cardId) conflict('window_admission_required');
  const prior = window.claims.find(c => c.attemptId === result?.id && c.fence === result?.fence);
  if (prior && prior.cardId === admission.cardId && prior.actorId === actor.actorId &&
      prior.cardRevision === result.cardRevision && result.cardRevision === admission.revision + 1) return;
  const card = claimCardInWindow(ctx, window);
  const attempt = own(state.board.attempts, result?.id);
  if (!attempt || result.cardId !== card.view.id || attempt.cardId !== card.view.id || attempt.actorId !== actor.actorId ||
      card.view.activeAttemptId !== result.id || card.view.state !== 'active' || result.cardRevision !== admission.revision + 1 ||
      card.view.revision !== result.cardRevision || attempt.status !== 'active' || attempt.expiresAt <= now ||
      attempt.fence !== result.fence || (admission.requestedResume && admission.requestedResume !== result.id)) conflict('window_claim_mismatch');
  if (window.claims.length >= window.maxClaims) conflict('window_claim_budget_exhausted');
  if (liveWindowClaims(ctx, window).length >= window.maxParallel) conflict('window_capacity_exhausted');
  window.claims.push({ attemptId: result.id, fence: result.fence, cardId: result.cardId, cardRevision: result.cardRevision,
    actorId: actor.actorId, at: now });
  window.revision++;
  ctx.emit('authorization.changed', window.id, window.revision);
}
