import { randomUUID } from 'node:crypto';
import { routes, schemas } from '../../../packages/contracts/index.mjs';
import { authorizeBoard, board } from '../board/index.mjs';
import { fail } from '../store.mjs';
import { admitClaim, authorizeWindow, countClaim, own, windowOp } from './index.mjs';

export const LOCAL_WINDOW_POLICY_VERSION = 1;
const publicOps = new Map([
  ['createAuthorizationWindow', 'openWindow'], ['pauseAuthorizationWindow', 'pauseWindow'],
]);
const publicRoutes = new Map(routes.filter(r => publicOps.has(r.op)).map(r => [r.op, r]));
const reads = new Set(['previewWindow', 'windowHandover']);
const internalPath = /^\/internal\/projects\/([A-Za-z0-9][A-Za-z0-9_-]{0,95})\/windows\/([A-Za-z0-9][A-Za-z0-9_-]{0,95})\/(preview|handover)$/;

export function resolveWindowHttp(req, url) {
  const match = internalPath.exec(url.pathname);
  if (!match) return undefined;
  if (req.method !== 'GET') fail(405, 'method_not_allowed');
  if (url.search) fail(400, 'invalid_query');
  const [, projectId, windowId, view] = match;
  return { params: { projectId, windowId }, op: view === 'preview' ? 'previewWindow' : 'windowHandover',
    route: { scope: 'workspace:read', status: 200 } };
}

const agentClaim = ctx => ctx.op === 'claimCard' && ctx.actor?.actorType === 'agent';

// Run before C0 receipt lookup, after live identity and CSRF checks. The window
// state, budgets and selection are first-execution checks, not replay checks.
export function authorizeWindowHttp(ctx) {
  const { op, actor, params, state } = ctx;
  if (agentClaim(ctx)) {
    authorizeBoard(ctx);
    if (own(state.board?.cards, params.cardId)?.view.projectId !== actor.projectId) fail(404, 'not_found');
    return true;
  }
  if (!publicOps.has(op) && !reads.has(op)) return undefined;
  if (params.projectId !== actor?.projectId) fail(404, 'not_found');
  if (publicOps.has(op) && !actor?.scopes?.includes('window:authorize')) fail(403, 'forbidden');
  if (reads.has(op) && params.windowId === undefined) fail(400, 'invalid_parameter');
  // The public create route has no ID; generate it only on first execution.
  return authorizeWindow({ ...ctx, op: publicOps.get(op) ?? op,
    params: op === 'createAuthorizationWindow' ? { ...params, windowId: 'new' } : params });
}

function currentPlan({ state }) {
  const digest = own(state.board?.approvedPlans, state.approvedDigest);
  return { digest, plan: own(state.board?.plans, digest) };
}

const policySource = state => Object.hasOwn(state, 'windowPolicy') ? 'operator' : 'local';

function policyContext(ctx) {
  const { actor, state } = ctx;
  const targetId = ctx.params.windowId ?? (agentClaim(ctx) ? state.windows?.currentId : undefined);
  const target = own(state.windows?.byId, targetId);
  if (target?.policySource && target.policySource !== policySource(state)) {
    return { ...ctx, state: { ...state, windowPolicy: null } };
  }
  // A stored operator policy (including a disabled policy) takes precedence.
  // The built-in version is for the local board profile: no repository registry
  // or provider action is enabled. It is derived, never installed by a request.
  if (Object.hasOwn(state, 'windowPolicy') || Object.hasOwn(state, 'windowProviderActions')) return ctx;
  const { digest, plan } = currentPlan(ctx);
  const packageRepositories = plan?.input.projectId === actor.projectId
    ? { [digest]: Object.fromEntries(plan.input.packages.map(pkg => [pkg.id, null])) } : {};
  return { ...ctx, state: { ...state, windowPolicy: { version: LOCAL_WINDOW_POLICY_VERSION,
    workspaceId: actor.workspaceId, projectId: actor.projectId, enabled: true,
    expiresAt: 8_640_000_000_000_000, allowLocal: true, repositories: {}, packageRepositories } } };
}

function releasedBatch(ctx, plan, digest, batchId) {
  const batch = own(ctx.state.board?.batches, batchId);
  if (!batch || batch.id !== batchId || batch.receipt?.batchId !== batchId || batch.receipt.planDigest !== digest ||
      own(plan?.batches, batch.wave) !== batchId) fail(404, 'released_batch_not_found');
  return batch;
}

function selectPackages(ctx, batchIds) {
  const { digest, plan } = currentPlan(ctx);
  if (!plan || plan.input.projectId !== ctx.actor.projectId || plan.view.specificationDigest !== ctx.state.approvedDigest) {
    fail(409, 'approved_plan_required');
  }
  const packageIds = batchIds.flatMap(batchId => releasedBatch(ctx, plan, digest, batchId).receipt.cardIds.map(cardId => {
    const card = own(ctx.state.board.cards, cardId);
    if (card?.batchId !== batchId || card.view.projectId !== ctx.actor.projectId || card.view.planDigest !== digest) {
      fail(404, 'released_batch_not_found');
    }
    return card.view.packageId;
  }));
  return { digest, plan, packageIds };
}

async function validateAgents({ client, actor }, agentIds) {
  if (agentIds.length === 0) return;
  // These are the identity roles with card:claim. An enrolled device may
  // refresh its short-lived credential later; each claim authenticates anew.
  const { rows } = await client.query(`SELECT a.id FROM identity_actors a
    JOIN identity_devices d ON d.workspace_id=a.workspace_id AND d.actor_id=a.id
    WHERE a.workspace_id=$1 AND a.project_id=$2 AND a.id=ANY($3::text[])
      AND a.actor_type='agent' AND a.role IN ('implementer', 'contributor') AND a.revoked_at IS NULL
      AND d.activated_at IS NOT NULL AND d.revoked_at IS NULL
    FOR SHARE OF a,d`, [actor.workspaceId, actor.projectId, agentIds]);
  const eligible = new Set(rows.map(row => row.id));
  if (agentIds.some(id => !eligible.has(id))) fail(422, 'ineligible_window_agent');
}

function utc(value) {
  const instant = Date.parse(value);
  if (!Number.isFinite(instant) || /\.\d{3}\d*[1-9]\d*(?=Z|[+-])/i.test(value)) fail(422, 'invalid_window');
  return new Date(instant).toISOString();
}

function publicWindow(report, { batchIds, mergeMode }) {
  const w = report.window;
  const body = { id: w.id, revision: w.revision, state: w.status === 'stopped' ? 'revoked' : w.status,
    startsAt: w.startsAt, endsAt: w.expiresAt, agentIds: w.agentIds, repositoryIds: w.repositoryIds,
    batchIds: [...batchIds], maxClaims: w.maxClaims, mergeMode };
  if (!schemas.AuthorizationWindow(body)) throw Error('Window response violates contract');
  return body;
}

async function create(ctx) {
  const { body } = ctx;
  const { batchIds, agentIds } = body;
  if (body.repositoryIds.length) fail(403, 'window_repository_not_registered');
  if (body.mergeMode === 'conditional') fail(422, 'unsupported_window_mode');
  if (!Number.isSafeInteger(body.policyVersion) || body.policyVersion !== ctx.state.windowPolicy?.version) {
    fail(403, 'window_policy_not_live');
  }
  if (!batchIds.length || batchIds.length > 64 || new Set(batchIds).size !== batchIds.length ||
      agentIds.length > 32 || new Set(agentIds).size !== agentIds.length) fail(422, 'invalid_window');
  const { digest, plan, packageIds } = selectPackages(ctx, batchIds);
  await validateAgents(ctx, agentIds);
  const windowId = randomUUID();
  const report = windowOp({ ...ctx, op: 'openWindow', params: { ...ctx.params, windowId }, body: {
    mode: agentIds.length ? 'implementation-only' : 'manual', planDigest: digest, packageIds, agentIds,
    repositoryIds: [], startsAt: utc(body.startsAt), expiresAt: utc(body.endsAt), maxClaims: body.maxClaims,
    maxParallel: Math.min(plan.input.maxParallel, body.maxClaims, agentIds.length || 1),
  } });
  const window = own(ctx.state.windows.byId, windowId);
  Object.assign(window, { batchIds: [...batchIds].sort(), mergeMode: body.mergeMode });
  return publicWindow(report, window);
}

function claim(ctx) {
  const scoped = policyContext(ctx);
  // Legacy supervised local board flow is available only before any window
  // state or explicit/provider policy exists. Never inherit a request flag.
  const claimCtx = { ...scoped,
    windowRequired: ['windows', 'windowPolicy', 'windowProviderActions'].some(k => Object.hasOwn(ctx.state, k)) };
  const admission = admitClaim(claimCtx);
  if (admission) {
    const window = own(scoped.state.windows.byId, admission.windowId);
    const card = own(scoped.state.board.cards, admission.cardId);
    const plan = own(scoped.state.board.plans, window.planDigest);
    if (window.repositoryIds.length || window.packages.some(pkg => pkg.repositoryId !== null) ||
        !['none', 'manual'].includes(window.mergeMode) || !window.batchIds?.includes(card.batchId) ||
        !releasedBatch(scoped, plan, window.planDigest, card.batchId).receipt.cardIds.includes(admission.cardId)) {
      fail(403, 'window_claim_not_local');
    }
  }
  const result = board(ctx);
  countClaim({ ...claimCtx, admission, result });
  return result;
}

// Place in the C0 first-execution handler ahead of board. Agent claims are
// handled here as one admission -> board -> accounting operation.
export async function windowHttp(ctx) {
  if (!authorizeWindowHttp(ctx)) return undefined;
  if (agentClaim(ctx)) return claim(ctx);
  const route = publicRoutes.get(ctx.op);
  if (route && !route.input(ctx.body)) fail(422, 'invalid_input');
  const scoped = policyContext(ctx);
  if (ctx.op === 'createAuthorizationWindow') {
    const result = await create(scoped);
    scoped.state.windows.byId[result.id].policySource = policySource(ctx.state);
    ctx.state.windows = scoped.state.windows;
    return result;
  }
  if (ctx.op === 'pauseAuthorizationWindow') {
    const window = own(scoped.state.windows?.byId, ctx.params.windowId);
    if (!window || !Array.isArray(window.batchIds)) fail(404, 'not_found');
    return publicWindow(windowOp({ ...scoped, op: 'pauseWindow' }), window);
  }
  if (ctx.op === 'windowHandover') {
    const window = own(scoped.state.windows?.byId, ctx.params.windowId);
    if (!window) fail(404, 'not_found');
    // Only a worker-linked, repo-scoped claim can populate this history.
    // The preview's public API creates local-only windows, so it skips SQL.
    const providerActions = window.repositoryIds.length ? (await ctx.client.query(`SELECT w AS "workspaceId",p AS "projectId",
      window_id AS "windowId",id,card_id AS "cardId",target->>'repositoryId' AS "repositoryId",state,receipt_sha AS "mergeSha"
      FROM rf_merge_intent WHERE w=$1 AND p=$2 AND window_id=$3 AND target->>'repositoryId'=ANY($4::text[]) AND state<>'authorized'
      ORDER BY (state IN ('dispatching','reconciling') OR (state='merged' AND receipt_sha IS NULL)) DESC,id COLLATE "C" LIMIT 129`,
      [ctx.actor.workspaceId, ctx.actor.projectId, window.id, window.repositoryIds])).rows : [];
    return windowOp({ ...scoped, providerActions });
  }
  return windowOp(scoped);
}
