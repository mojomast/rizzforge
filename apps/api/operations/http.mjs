// HTTP handlers for the observed operations domain. All mutations here affect
// only local Rizzforge shadow state / annotations; none call GitHub writes.

import { fail } from '../store.mjs';
import { loadConfig, listRepositories, loadEvidence, loadRawRecord } from './store.mjs';
import { loadEntities, loadFindings, loadFindingEvents, applyFindingAction, addIdentityCorrection, removeIdentityCorrection, listIdentityCorrections, enqueueSyncRequest, persistModel } from './persist.mjs';
import { buildDashboard } from './dashboard.mjs';
import { extractModel } from './extract.mjs';
import { reconcile } from './drift.mjs';
import { validateConfig } from './config.mjs';

const MUTATING = new Set(['operationsFindingAction', 'operationsIdentityCorrect', 'operationsIdentityRevoke', 'operationsSyncRequest']);

function isEditor(actor) {
  return actor?.actorType === 'human' && ['owner', 'director'].includes(actor.role);
}

export function authorizeOperations(ctx) {
  if (!ctx.op?.startsWith('operations')) return undefined;
  const { actor, params } = ctx;
  if (!actor?.projectId || !actor.workspaceId || params.projectId !== actor.projectId) fail(404, 'not_found');
  if (!Array.isArray(actor.scopes) || !actor.scopes.includes('workspace:read')) fail(403, 'forbidden');
  if (MUTATING.has(ctx.op) && !isEditor(actor)) fail(403, 'owner_or_director_required');
  return true;
}

function textField(body, key, { min = 1, max = 2000, optional = false } = {}) {
  const value = body?.[key];
  if (value === undefined || value === null) {
    if (optional) return null;
    fail(422, 'invalid_input');
  }
  if (typeof value !== 'string') fail(422, 'invalid_input');
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) fail(422, 'invalid_input');
  return trimmed;
}

async function reconcileInline(client, w, p, config, repoId, { now, corrections }) {
  const evidence = await loadEvidence(client, w, p, repoId, config);
  if (!evidence) return null;
  const model = extractModel(config, evidence, { corrections, now });
  const previous = await loadFindings(client, w, p);
  const result = reconcile(config, model, { now, sources: evidence.sources, previousFindings: previous });
  await persistModel(client, w, p, repoId, model, result.findings, result.events);
  return result;
}

export async function operationsHttp(ctx) {
  const { client, actor, params, op, body, now } = ctx;
  const w = actor.workspaceId;
  const p = actor.projectId;
  const config = await loadConfig(client, w, p);
  if (!config) {
    if (op === 'operationsDashboard') return await buildDashboard(client, w, p, { actor, now });
    fail(409, 'operations_not_configured');
  }

  if (op === 'operationsDashboard') {
    return await buildDashboard(client, w, p, { actor, now });
  }
  if (op === 'operationsFinding') {
    const findings = await loadFindings(client, w, p);
    const finding = findings.find((item) => item.id === params.findingId);
    if (!finding) fail(404, 'not_found');
    const history = await loadFindingEvents(client, w, p, finding.id);
    return { finding, history };
  }
  if (op === 'operationsFindingAction') {
    const action = params.action;
    if (!['acknowledge', 'dismiss', 'reopen', 'resolve'].includes(action)) fail(404, 'not_found');
    const reason = textField(body, 'reason', { min: action === 'dismiss' ? 3 : 0, max: 2000, optional: action !== 'dismiss' });
    const result = await applyFindingAction(client, w, p, {
      findingId: params.findingId, action, reason, actorId: actor.actorId, now,
    });
    if (!result) fail(404, 'not_found');
    return result;
  }
  if (op === 'operationsIdentityCorrect') {
    const subjectType = textField(body, 'subjectType', { max: 20 });
    if (!['record', 'login', 'pull'].includes(subjectType)) fail(422, 'invalid_input');
    const subjectKey = textField(body, 'subjectKey', { max: 220 });
    const roleKey = textField(body, 'roleKey', { max: 80 });
    const roles = new Map((config.roles || []).map((role) => [role.key, role]));
    if (!roles.has(roleKey)) fail(422, 'invalid_input');
    const confidence = ['confirmed', 'strongly_inferred', 'tentative'].includes(body?.confidence) ? body.confidence : 'confirmed';
    const reason = textField(body, 'reason', { min: 3, max: 1000 });
    const correction = await addIdentityCorrection(client, w, p, { subjectType, subjectKey, roleKey, confidence, reason, actorId: actor.actorId });
    const corrections = await listIdentityCorrections(client, w, p);
    const repos = await listRepositories(client, w, p);
    if (repos[0]) await reconcileInline(client, w, p, validateConfig(config), repos[0].id, { now, corrections });
    return { ...correction, reconciled: true };
  }
  if (op === 'operationsIdentityRevoke') {
    const removed = await removeIdentityCorrection(client, w, p, params.correctionId);
    if (!removed) fail(404, 'not_found');
    const corrections = await listIdentityCorrections(client, w, p);
    const repos = await listRepositories(client, w, p);
    if (repos[0]) await reconcileInline(client, w, p, validateConfig(config), repos[0].id, { now, corrections });
    return { removed: true, reconciled: true };
  }
  if (op === 'operationsSyncRequest') {
    const repos = await listRepositories(client, w, p);
    const repoId = body?.repository && repos.some((repo) => repo.id === body.repository) ? body.repository : null;
    const id = await enqueueSyncRequest(client, w, p, { repoId, actorId: actor.actorId });
    return { queued: true, requestId: id };
  }
  if (op === 'operationsRecord') {
    const repos = await listRepositories(client, w, p);
    const repoId = repos[0]?.id;
    if (!repoId) fail(404, 'not_found');
    let sourceId;
    try { sourceId = decodeURIComponent(params.sourceId); } catch { fail(400, 'invalid_parameter'); }
    const record = await loadRawRecord(client, w, p, repoId, params.sourceType, sourceId);
    if (!record) fail(404, 'not_found');
    return record;
  }
  fail(404, 'not_found');
}
