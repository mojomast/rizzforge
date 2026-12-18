// HTTP handlers for the observed operations domain. All mutations here affect
// only local Rizzforge shadow state / annotations; none call GitHub writes.

import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { fail } from '../store.mjs';
import {
  loadConfig, listRepositories, loadRawRecord, getViewState, setViewState, bumpSnapshotRevision, loadEvidence,
  getAgentRoleBinding, listAgentRoleBindings, assignAgentRoleBinding, revokeAgentRoleBinding, listAgentDevices, getAgentDevice,
  listSyncRequests,
} from './store.mjs';
import {
  applyFindingAction, addIdentityCorrection, removeIdentityCorrection,
  listIdentityCorrections, enqueueSyncRequest, persistModel, loadFindings,
} from './persist.mjs';
import {buildSourceFreshness} from './source-freshness.mjs';
import {assessCompleteness} from './completeness.mjs';
import {buildOperationalStateSnapshot, operationalStateFromProjectionData, summarizeObservedPackages} from './operational-state.mjs';
import {buildOperationalPrioritization} from './prioritization.mjs';
import {buildCoordination, compactCoordinationResponse, collectCompletedEvidence} from './coordination.mjs';
import {planInvestigation, investigationBudgets} from './investigation.mjs';
import {explainOperationalItem, decisionInspectionTargets, explanationMarkdown} from './decision-inspector.mjs';
import {reconstructOperationalHistory, compareHistoricalStates, historyComparisonMarkdown} from './history-replay.mjs';
import {
  buildSnapshot, buildOverview, buildAgentsTab, buildTimelinePage, buildFindingsPage,
  buildFindingDetail, buildVerificationTab, buildReleasesTab, buildGraphTab, buildDecisionsTab,
  currentSnapshotRevision, buildDashboard,
} from './dashboard.mjs';
import { extractModel } from './extract.mjs';
import { reconcile } from './drift.mjs';
import { validateConfig } from './config.mjs';
import {
  loadAgentContext, buildEvidenceApplicability, buildBriefing, changesResponse, readyWorkResponse, handoffsResponse, conflictsResponse,
  verificationNeededResponse, ownerDecisionsResponse, releaseReadinessResponse, coordinationHealthResponse,
  evidenceResponse, genericMarkdown, markdownForEndpoint, normalizeRole, roleAllowed, roleFromBinding, briefingMarkdown,
} from './agent-intelligence.mjs';
import {
  materializeHydration, previewHydration, ensureHydration, loadHydrationState, loadAllHydrationStates,
  saveHydrationState, loadSketchHydration, createHydrationSnapshot, loadHydrationSnapshot, listHydrationSnapshots,
  duplicateSketchCanvas, listHydrationAdoptions,
} from './hydration-store.mjs';
import {reconcileHydration, HYDRATION_SCHEMA_VERSION} from './hydration.mjs';
import {previewObservedAdoption, stageObservedAdoption} from './hydration-adopt.mjs';

const MUTATING = new Set(['operationsFindingAction', 'operationsIdentityCorrect', 'operationsIdentityRevoke', 'operationsSyncRequest', 'operationsVisit', 'operationsAgentBindingAssign', 'operationsAgentBindingRevoke']);
const HYDRATION_EDITOR = new Set(['operationsHydrationPopulate', 'operationsHydrationRefresh', 'operationsHydrationReset', 'operationsHydrationFreeze', 'operationsHydrationDuplicate', 'operationsHydrationAdoptPreview', 'operationsHydrationAdopt']);
const responseCache = new Map();
const textCache = new Map();
const MAX_CACHE_ENTRIES = 96;

function isEditor(actor) {
  return actor?.actorType === 'human' && ['owner', 'director'].includes(actor.role);
}

export function authorizeOperations(ctx) {
  if (!ctx.op?.startsWith('operations')) return undefined;
  const { actor, params } = ctx;
  if (!actor?.projectId || !actor.workspaceId || params.projectId !== actor.projectId) fail(404, 'not_found');
  if (!Array.isArray(actor.scopes) || !actor.scopes.includes('workspace:read')) fail(403, 'forbidden');
  if (ctx.op === 'operationsHydrationStateSave') {
    if (actor.actorType !== 'human' || !['owner', 'director', 'contributor'].includes(actor.role)) fail(403, 'editor_required');
    return true;
  }
  if (HYDRATION_EDITOR.has(ctx.op)) {
    if (!isEditor(actor)) fail(403, 'owner_or_director_required');
    return true;
  }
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

function instrumentQueries(client) {
  const original = client.query;
  const metrics = { count: 0, ms: 0 };
  client.query = function wrappedQuery(...args) {
    const started = process.hrtime.bigint();
    let result;
    try {
      result = original.apply(client, args);
    } catch (error) {
      metrics.count += 1;
      throw error;
    }
    if (result && typeof result.then === 'function') {
      return result.finally(() => {
        metrics.count += 1;
        metrics.ms += Number(process.hrtime.bigint() - started) / 1e6;
      });
    }
    metrics.count += 1;
    metrics.ms += Number(process.hrtime.bigint() - started) / 1e6;
    return result;
  };
  return { metrics, restore: () => { client.query = original; } };
}

function elapsedMs(startNs) {
  return Number(process.hrtime.bigint() - startNs) / 1e6;
}

function timingHeader({ db, app, serialize }) {
  const parts = [];
  if (db) parts.push(`db;dur=${db.ms.toFixed(2)};desc="${db.count} queries"`);
  if (app !== undefined) parts.push(`app;dur=${app.toFixed(2)}`);
  if (serialize !== undefined) parts.push(`serialize;dur=${serialize.toFixed(2)}`);
  return parts.join(', ');
}

function pruneResponseCache(w, p, revision) {
  for (const [key, entry] of responseCache) {
    if (entry.w === w && entry.p === p && revision && entry.revision !== revision) responseCache.delete(key);
  }
  while (responseCache.size > MAX_CACHE_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    responseCache.delete(oldest);
  }
}

async function respondData(ctx, { key, cache = true, builder, instrument, etagScope = null }) {
  const { client, actor } = ctx;
  const w = actor.workspaceId;
  const p = actor.projectId;
  const qstart = process.hrtime.bigint();
  const revision = await currentSnapshotRevision(client, w, p);
  const revisionQueryMs = elapsedMs(qstart);
  const revKey = revision || 'unconfigured';
  const etag = `"${createHash('sha256').update(`${revKey}|${key}`).digest('hex').slice(0, 28)}"`;
  const ifNoneMatch = String(ctx.req.headers['if-none-match'] || '');
  const acceptGzip = /\bgzip\b/i.test(String(ctx.req.headers['accept-encoding'] || ''));
  const headersBase = { ETag: etag, 'X-Snapshot-Revision': revKey, 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
  if (ifNoneMatch && (ifNoneMatch.split(',').map((item) => item.trim()).includes(etag) || ifNoneMatch.trim() === revKey)) {
    return {
      __operationsResponse: true, status: 304, raw: null,
      headers: {
        ...headersBase, 'X-Rizzforge-Cache': 'not-modified',
        'Server-Timing': timingHeader({ db: { ...instrument.metrics, ms: instrument.metrics.ms }, app: revisionQueryMs }),
      },
    };
  }
  const fullKey = `${w}:${p}:${key}`;
  const cached = cache ? responseCache.get(fullKey) : null;
  const payloadHeaders = (entry, useGzip, remainingMetrics) => ({
    ...headersBase, 'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(useGzip ? entry.gzipBytes : entry.bytes),
    'X-Payload-Bytes': String(entry.bytes), 'X-Transfer-Bytes': String(useGzip ? entry.gzipBytes : entry.bytes),
    'Content-Encoding': useGzip ? 'gzip' : 'identity',
    ...remainingMetrics,
  });
  if (cached && cached.revision === revKey) {
    responseCache.delete(fullKey);
    responseCache.set(fullKey, cached);
    const useGzip = Boolean(acceptGzip && cached.gzip);
    return {
      __operationsResponse: true, status: 200, raw: useGzip ? cached.gzip : cached.raw,
      headers: payloadHeaders(cached, useGzip, {
        'X-Rizzforge-Cache': 'hit',
        'Server-Timing': timingHeader({ db: { ...instrument.metrics, ms: instrument.metrics.ms }, app: elapsedMs(qstart), serialize: 0 }),
      }),
    };
  }
  const appStart = process.hrtime.bigint();
  const data = await builder();
  const appMs = elapsedMs(appStart);
  if (data === null || data === undefined) fail(404, 'not_found');
  const serStart = process.hrtime.bigint();
  const raw = JSON.stringify(data);
  const serializeMs = elapsedMs(serStart);
  const bytes = Buffer.byteLength(raw);
  const gzStart = process.hrtime.bigint();
  const gzip = bytes > 2048 ? gzipSync(raw) : null;
  const gzipMs = elapsedMs(gzStart);
  const gzipBytes = gzip ? gzip.length : bytes;
  const entry = { w, p, revision: revKey, raw, gzip, bytes, gzipBytes, storedAt: Date.now() };
  if (cache) {
    pruneResponseCache(w, p, revKey);
    responseCache.set(fullKey, entry);
    if (responseCache.size > MAX_CACHE_ENTRIES) pruneResponseCache(w, p, revKey);
  }
  const useGzip = Boolean(acceptGzip && gzip);
  return {
    __operationsResponse: true, status: 200, raw: useGzip ? gzip : raw,
    headers: payloadHeaders(entry, useGzip, {
      'X-Rizzforge-Cache': 'miss',
      'Server-Timing': timingHeader({
        db: { ...instrument.metrics, ms: instrument.metrics.ms + 0 },
        app: appMs, serialize: serializeMs + gzipMs,
      }),
    }),
  };
}

async function respondText(ctx, { key, cache = true, builder, instrument }) {
  const { client, actor } = ctx;
  const w = actor.workspaceId; const p = actor.projectId;
  const qstart = process.hrtime.bigint();
  const revision = await currentSnapshotRevision(client, w, p);
  const revKey = revision || 'unconfigured';
  const etag = `"${createHash('sha256').update(`${revKey}|md|${key}`).digest('hex').slice(0, 28)}"`;
  const acceptGzip = /\bgzip\b/i.test(String(ctx.req.headers['accept-encoding'] || ''));
  const baseHeaders = { ETag: etag, 'X-Snapshot-Revision': revKey, 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
  const ifNoneMatch = String(ctx.req.headers['if-none-match'] || '');
  if (ifNoneMatch && (ifNoneMatch.split(',').map((item) => item.trim()).includes(etag) || ifNoneMatch.trim() === revKey)) {
    return { __operationsResponse: true, status: 304, raw: null, headers: { ...baseHeaders, 'X-Rizzforge-Cache': 'not-modified', 'Server-Timing': timingHeader({ db: { ...instrument.metrics, ms: instrument.metrics.ms }, app: elapsedMs(qstart) }) } };
  }
  const fullKey = `${w}:${p}:md:${key}`;
  const cached = cache ? textCache.get(fullKey) : null;
  const makeHeaders = (entry, useGzip, cacheLabel, timing) => ({
    ...baseHeaders, 'Content-Type': 'text/markdown; charset=utf-8',
    'Content-Length': String(useGzip ? entry.gzipBytes : entry.bytes),
    'X-Payload-Bytes': String(entry.bytes), 'X-Transfer-Bytes': String(useGzip ? entry.gzipBytes : entry.bytes),
    'Content-Encoding': useGzip ? 'gzip' : 'identity', 'X-Rizzforge-Cache': cacheLabel, 'Server-Timing': timing,
  });
  if (cached && cached.revision === revKey) {
    textCache.delete(fullKey); textCache.set(fullKey, cached);
    const useGzip = Boolean(acceptGzip && cached.gzip);
    return { __operationsResponse: true, status: 200, raw: useGzip ? cached.gzip : cached.raw, headers: makeHeaders(cached, useGzip, 'hit', timingHeader({ db: { ...instrument.metrics, ms: instrument.metrics.ms }, app: elapsedMs(qstart), serialize: 0 })) };
  }
  const appStart = process.hrtime.bigint();
  const text = String(await builder());
  const appMs = elapsedMs(appStart);
  const raw = Buffer.from(text, 'utf8');
  const gzStart = process.hrtime.bigint();
  const gzip = raw.length > 2048 ? gzipSync(raw) : null;
  const gzipMs = elapsedMs(gzStart);
  const entry = { w, p, revision: revKey, raw, gzip, bytes: raw.length, gzipBytes: gzip ? gzip.length : raw.length };
  if (cache) {
    for (const [k, value] of textCache) if (value.w === w && value.p === p && value.revision !== revKey) textCache.delete(k);
    textCache.set(fullKey, entry);
    while (textCache.size > 64) textCache.delete(textCache.keys().next().value);
  }
  const useGzip = Boolean(acceptGzip && gzip);
  return { __operationsResponse: true, status: 200, raw: useGzip ? gzip : raw, headers: makeHeaders(entry, useGzip, 'miss', timingHeader({ db: { ...instrument.metrics, ms: instrument.metrics.ms }, app: appMs, serialize: gzipMs })) };
}

function requestRole(ctx, config, requested, { strictAgent = true, required = false, boundRole = null } = {}) {
  const { actor } = ctx;
  const normalized = requested ? normalizeRole(requested, config) : null;
  if (requested && !normalized) fail(422, 'invalid_role');
  if (actor?.actorType === 'agent') {
    if (!boundRole) { if (strictAgent) fail(403, 'role_binding_required'); return normalized; }
    if (normalized && normalized !== boundRole) fail(403, 'role_forbidden');
    return boundRole;
  }
  if (required && !normalized) fail(422, 'role_required');
  return normalized;
}

export function compactCompleteness(response) {
  const sections = ['candidates','packages','verificationRequests','handoffs','decisions','workPackages'];
  const continuations = {};
  for (const section of sections) continuations[section] = `/operations/completeness?${new URLSearchParams({ ...(response.role && response.role !== 'all' ? {role: response.role} : {}), section, offset: '0', limit: '40' }).toString()}`;
  return {
    configured: response.configured, compact: true, revision: response.revision, generatedAt: response.generatedAt, role: response.role,
    overall: response.overall, counts: response.counts, criticalOmissions: response.criticalOmissions,
    sourceGaps: response.sourceGaps, completionEvidenceReconciliation: response.completionEvidenceReconciliation,
    workCountReconciliation: response.workCountReconciliation,
    continuations, fullEndpointNote: 'Relevant critical omissions and source gaps are complete in this compact response; detailed section lists remain available on demand or with --json.',
  };
}
export function compactSources(response) {
  return {
    configured: response.configured, compact: true, status: response.status, localSnapshotRevision: response.localSnapshotRevision || null,
    unprocessedEvidenceCount: response.unprocessedEvidenceCount ?? null, requiredUnprocessedEvidenceCount: response.requiredUnprocessedEvidenceCount ?? null,
    optionalUnprocessedEvidenceCount: response.optionalUnprocessedEvidenceCount ?? null, pendingReconciliation: response.pendingReconciliation === true,
    distinctions: response.distinctions || null, policy: response.policy || null,
    sources: arr(response.sources).filter(row => row.required).map(row => ({
      sourceName: row.sourceName, sourceType: row.sourceType, required: row.required, status: row.status, checkedRecently: row.checkedRecently,
      lastAttemptAt: row.lastAttemptAt, lastSuccessfulRetrieval: row.lastSuccessfulRetrieval, lastConditionalValidation: row.lastConditionalValidation,
      pendingCoverage: row.pendingCoverage, upstreamChangeState: row.upstreamChangeState, knownSyncLagSeconds: row.knownSyncLagSeconds,
    })),
    optionalSourcesOmitted: arr(response.sources).filter(row => !row.required).length,
  };
}
export function compactInvestigation(response) {
  const plan = response.plan || response;
  return {
    configured: response.configured, compact: true, revision: response.revision || plan.revision || null,
    queued: response.queued === true, syncRequestId: response.syncRequestId || null, reused: response.reused === true, reason: response.reason || null,
    plan: {
      schemaVersion: plan.schemaVersion, generatedAt: plan.generatedAt, revision: plan.revision, role: plan.role, question: plan.question, anchor: plan.anchor,
      status: plan.status, localEvidenceFirst: plan.localEvidenceFirst, recursion: plan.recursion, depth: plan.depth, budgets: plan.budgets,
      steps: plan.steps, localEvidence: arr(plan.localEvidence).slice(0, 12), localEvidenceTotal: plan.localEvidenceTotal,
      targets: plan.targets, targetCount: plan.targetCount, targetsPlanned: plan.targetsPlanned, targetsOmittedByBudget: plan.targetsOmittedByBudget,
      limitations: arr(plan.limitations).slice(0, 20), limitationsTotal: plan.limitationsTotal,
      uncertainties: plan.uncertainties, overflow: plan.overflow,
      prioritization: plan.prioritization ? {counts: plan.prioritization.counts, evidenceAvailability: plan.prioritization.evidenceAvailability} : undefined,
      readOnly: true, noLlm: true, noRecursiveRequests: true, policy: plan.policy,
    },
  };
}
export function compactBriefing(response) {
  return {
    schemaVersion: response.schemaVersion, generatedAt: response.generatedAt, revision: response.revision, role: response.role, roleName: response.roleName,
    markdown: response.markdown || '', markdownBytes: Buffer.byteLength(response.markdown || ''), budget: response.budget || null,
    withinBudget: response.withinBudget ?? null, overBudget: response.overBudget ?? null,
    criticalOmissions: response.criticalOmissions || [], criticalOmissionsTotal: response.criticalOmissionsTotal ?? arr(response.criticalOmissions).length,
    criticalOmissionsComplete: response.criticalOmissionsComplete ?? (response.overflow?.criticalOmissions?.truncated !== true),
    overflow: response.overflow || null,
    changes: response.changes ? {cursor: response.changes.cursor || null, snapshotCursor: response.changes.snapshotCursor || null, resyncRequired: response.changes.resyncRequired === true, noChanges: response.changes.noChanges === true} : null,
    compact: true, fullEndpointNote: 'Markdown, critical obligations, explicit overflow and cursor are preserved; use coordinate --json or briefing with JSON for full optional sections.',
  };
}
function arr(value) { return Array.isArray(value) ? value : []; }

function isMarkdown(ctx, query) {
  return query.format === 'markdown' || /text\/markdown/i.test(String(ctx.req.headers.accept || ''));
}

async function respondAgent(ctx, { key, dataBuilder, markdownBuilder, markdown, instrument }) {
  if (markdown) return await respondText(ctx, { key: `${key}:md`, builder: async () => await markdownBuilder(), instrument });
  return await respondData(ctx, { key, cache: true, builder: dataBuilder, instrument });
}

async function reconcileInline(client, w, p, config, repoId, { now, corrections }) {
  const evidence = await loadEvidence(client, w, p, repoId, config);
  if (!evidence) return null;
  const model = extractModel(config, evidence, { corrections, now });
  const prev = await loadFindings(client, w, p);
  const result = reconcile(config, model, { now, sources: evidence.sources, previousFindings: prev });
  const persisted = await persistModel(client, w, p, repoId, model, result.findings, result.events);
  if (persisted.changed || !persisted.unchanged) {
    try { await materializeHydration(client, w, p, {now}); } catch { /* projection refresh remains best-effort; sync state is authoritative */ }
  }
  return result;
}

export async function operationsHttp(ctx) {
  const { client, actor, params, op, body, now } = ctx;
  const w = actor.workspaceId;
  const p = actor.projectId;
  const url = new URL(ctx.req.url, ctx.origin);
  const query = Object.fromEntries(url.searchParams.entries());
  const instrument = instrumentQueries(client);
  try {
    if (['operationsSourceFreshness', 'operationsCompleteness', 'operationsCoordinate', 'operationsInvestigatePlan', 'operationsInvestigate'].includes(op)) {
      const config = await loadConfig(client, w, p);
      if (!config) fail(409, 'operations_not_configured');
      const binding = actor?.actorType === 'agent' ? await getAgentRoleBinding(client, w, p, actor.deviceId) : null;
      const boundRole = actor?.actorType === 'agent' ? roleFromBinding(binding, config) : null;
      if (actor?.actorType === 'agent' && !boundRole) fail(403, 'role_binding_required');
      const requestedRole = query.role || body?.role || null;
      const normalizedRole = requestedRole ? normalizeRole(requestedRole, config) : boundRole;
      if (requestedRole && !normalizedRole) fail(422, 'invalid_role');
      if (actor?.actorType === 'agent' && normalizedRole && normalizedRole !== boundRole) fail(403, 'role_forbidden');
      const role = normalizedRole || null;
      if (op === 'operationsSourceFreshness') {
        const freshness = await buildSourceFreshness(client, w, p, {now, config, role});
        const response = {...freshness, operationalState: {contractVersion: 1, revision: freshness.localSnapshotRevision || null, sources: buildOperationalStateSnapshot({revision: freshness.localSnapshotRevision, now, entities: {}, config: {}}, {freshness}).sources}};
        return query.compact === '1' ? compactSources(response) : response;
      }
      const buildCtx = async () => {
        const context = await loadAgentContext(client, w, p, {now});
        context.workspaceId = w; context.projectId = p;
        return context;
      };
      if (op === 'operationsCoordinate') {
        const context = await buildCtx();
        const response = await buildCoordination(context, {role, since: query.since || null, maxTokens: query.maxTokens || null, maxChars: query.maxChars || null, focus: query.focus || null});
        return query.compact === '1' ? compactCoordinationResponse(response) : response;
      }
      if (op === 'operationsCompleteness') {
        const context = await buildCtx();
        const freshness = await buildSourceFreshness(client, w, p, {now, config, role});
        const applicability = buildEvidenceApplicability(context);
        const completeness = assessCompleteness(context, {applicability, freshness, role});
        const operationalState = buildOperationalStateSnapshot(context, {applicability, completeness, freshness});
        const section = query.section || null;
        if (section) {
          const offset = Math.max(0, Math.min(10000, Math.floor(Number(query.offset) || 0)));
          const limit = Math.max(1, Math.min(200, Math.floor(Number(query.limit) || 40)));
          const sourceList = section === 'completedEvidence' ? collectCompletedEvidence(context) : completeness[section];
          if (!Array.isArray(sourceList)) fail(422, 'invalid_completeness_section');
          const filtered = section === 'verificationRequests' && query.view === 'actionable'
            ? sourceList.filter(r => r.actionable !== false && (r.actionable === true || ['pending_actionable', 'target_amendment', 'older_revision_request'].includes(r.status)))
            : sourceList;
          const items = filtered.slice(offset, offset + limit);
          const hasMore = offset + items.length < filtered.length;
          const params = new URLSearchParams();
          if (role) params.set('role', role);
          params.set('section', section); params.set('offset', String(offset + items.length)); params.set('limit', String(limit));
          if (query.view) params.set('view', query.view);
          return {
            configured: true, revision: context.revision, generatedAt: completeness.generatedAt, role: role || completeness.role || 'all',
            section, total: filtered.length, offset, limit, returned: items.length, hasMore,
            nextOffset: hasMore ? offset + items.length : null,
            continuation: hasMore ? `/operations/completeness?${params}` : null,
            items, overall: completeness.overall, counts: completeness.counts,
            completionEvidenceReconciliation: completeness.completionEvidenceReconciliation,
            operationalState,
          };
        }
        const response = {configured: true, revision: context.revision, ...completeness, operationalState, workCountReconciliation: operationalState.workCountReconciliation};
        return query.compact === '1' ? compactCompleteness(response) : response;
      }
      // Deterministic bounded investigation planner (GET local-only plan or POST queue bounded refresh).
      const context = await buildCtx();
      const freshness = await buildSourceFreshness(client, w, p, {now, config, role});
      const applicability = buildEvidenceApplicability(context);
      const completeness = assessCompleteness(context, {applicability, freshness, role});
      const budgets = investigationBudgets({
        maxTargets: query.maxTargets ?? body?.maxTargets, maxSeconds: query.maxSeconds ?? body?.maxSeconds, maxRequests: query.maxRequests ?? body?.maxRequests,
      }, config);
      const prioritization = buildOperationalPrioritization({
        config, role, now, revision: context.revision, subjects: Array.isArray(context.entities?.actionable_subject) ? context.entities.actionable_subject : [],
        completeness, freshness, applicability, canonicalPackages: summarizeObservedPackages(context.entities, applicability.activeCandidate || null),
      });
      const plan = planInvestigation(context, {
        role, question: query.question ?? body?.question ?? null, anchor: query.anchor ?? body?.anchor ?? null,
        freshness, completeness, prioritization, budgets, offset: query.offset ?? body?.offset ?? 0,
      });
      const operationalState = buildOperationalStateSnapshot(context, {applicability, completeness, freshness});
      if (op === 'operationsInvestigatePlan') { const response = {configured: true, revision: context.revision, ...plan, operationalState}; return query.compact === '1' ? compactInvestigation(response) : response; }
      if (!isEditor(actor) && actor?.actorType !== 'agent') fail(403, 'owner_director_or_bound_agent_required');
      const enqueue = body?.enqueue !== false;
      if (!enqueue || !plan.targets.length) {
        const response = {configured: true, revision: context.revision, queued: false, reason: plan.targets.length ? 'enqueue disabled by request' : 'no bounded targeted refresh required', plan, operationalState};
        return query.compact === '1' ? compactInvestigation(response) : response;
      }
      const repos = await listRepositories(client, w, p);
      const repository = repos[0] || null;
      if (!repository) fail(409, 'operations_repository_not_configured');
      const pending = await listSyncRequests(client, w, p, 20);
      const existing = pending.find(req => new Date(req.requested_at).getTime() > now - 60000 && JSON.stringify(req.source_keys || []) === JSON.stringify(plan.targets.map(t => t.sourceKey)));
      if (existing) {
        return {configured: true, revision: context.revision, queued: false, reused: true, syncRequestId: String(existing.id), reason: 'an equivalent bounded targeted read-only refresh is already pending or recently queued', plan, operationalState};
      }
      const syncRequestId = await enqueueSyncRequest(client, w, p, {
        repoId: repository.id, actorId: actor.actorId,
        sourceKeys: [...new Set(plan.targets.map(t => t.sourceKey).filter(Boolean))].slice(0, 4),
        reason: String(body?.reason || query.question || body?.question || plan.relevantGaps[0]?.code || 'bounded targeted investigation').slice(0, 240),
        targets: plan.targets, budget: budgets, mode: null,
      });
      const response = {configured: true, revision: context.revision, queued: true, reused: false, syncRequestId, plan, operationalState, note: 'Bounded GET-only targeted refresh queued through the existing read-only synchronization worker; re-run coordination/completeness after it processes. No GitHub writes or managed-state promotion.'}; return query.compact === '1' ? compactInvestigation(response) : response;
    }
    if (op?.startsWith('operationsHydration')) {
      const hydrationPolicy = 'Observed and proposed data are read-only projections. They never create executable jobs, release waves, reservations, agent permissions, approvals or merges.';
      if (op === 'operationsHydrationPreview') {
        return await previewHydration(client, w, p, {now});
      }
      if (op === 'operationsHydrationPopulate' || op === 'operationsHydrationRefresh') {
        const result = await materializeHydration(client, w, p, {now, force: false});
        return {
          ...result, populated: true, refreshed: op === 'operationsHydrationRefresh',
          explanation: result.changed
            ? 'Materialized deterministic observed projections from the reconciled Operations snapshot. Managed project state was not changed.'
            : 'Observed projections already match the current reconciled evidence; repeated hydration was a no-op and created no duplicates.',
          policy: hydrationPolicy,
        };
      }
      if (op === 'operationsHydrationReset') {
        const requestedSurface = body?.surface === undefined || body?.surface === null ? null : String(body.surface);
        if (requestedSurface !== null && !['map', 'sketch', 'board', 'specification', 'all'].includes(requestedSurface)) fail(422, 'invalid_surface');
        if (body?.includeAnnotations !== undefined && typeof body.includeAnnotations !== 'boolean') fail(422, 'invalid_input');
        if (body?.confirm !== undefined && body.confirm !== true) fail(422, 'confirmation_required');
        const includeAnnotations = body?.includeAnnotations === true;
        const materialized = await materializeHydration(client, w, p, {now, force: false});
        const surfaces = requestedSurface && requestedSurface !== 'all' ? [requestedSurface] : ['map', 'sketch', 'board', 'specification'];
        const cleared = [], preserved = [];
        for (const surface of surfaces) {
          const current = await loadHydrationState(client, w, p, actor.actorId, surface);
          if (!current.revision) continue;
          const next = structuredClone(current.state || {});
          const removed = [];
          if (surface === 'map') { if (next.positions) { delete next.positions; removed.push('map positions'); } if (next.filters) { delete next.filters; removed.push('map filters'); } if (next.expanded) { delete next.expanded; removed.push('expanded groups'); } }
          if (surface === 'sketch') { if (next.positions) { delete next.positions; removed.push('sketch positions'); } if (includeAnnotations && next.annotations) { delete next.annotations; removed.push('manual annotations'); } }
          if (surface === 'board') { if (next.filters) { delete next.filters; removed.push('board filters'); } }
          if (surface === 'specification' && next.selectedItems) { delete next.selectedItems; removed.push('specification selection'); }
          if (removed.length) {
            await saveHydrationState(client, w, p, actor.actorId, {surface, state: next, updatedBy: actor.actorId});
            cleared.push(...removed);
          }
          if (surface === 'sketch' && next.userCanvases?.length) preserved.push(`${next.userCanvases.length} human planning canvas copy(s)`);
          if (surface === 'sketch' && !includeAnnotations && next.annotations) preserved.push('manual sketch annotations');
        }
        return {
          reset: true, cleared, preserved, materialization: materialized,
          explanation: 'Generated layouts and filters were restored from current observed evidence. Managed artifacts, cards, decisions and human-created notes/canvases were not modified or deleted.',
          policy: hydrationPolicy,
        };
      }
      if (op === 'operationsHydrationMap') {
        const {projection, autoRefreshed} = await ensureHydration(client, w, p, {now, auto: true});
        if (!projection) fail(404, 'hydration_not_populated');
        const perspectives = projection.data.mapPerspectives || {};
        const perspectiveKey = query.perspective || 'architecture';
        if (!Object.hasOwn(perspectives, perspectiveKey)) fail(422, 'invalid_perspective');
        const state = await loadHydrationState(client, w, p, actor.actorId, 'map');
        return {
          configured: true, schemaVersion: HYDRATION_SCHEMA_VERSION, sourceRevision: projection.sourceRevision,
          projectionDigest: projection.digest, generatedAt: projection.generatedAt, materializedAt: projection.materializedAt,
          observedAt: projection.sourceObservedAt, autoRefreshed,
          perspective: perspectiveKey,
          perspectives: ['architecture', 'roadmap', 'dependencies', 'ownership', 'release'].filter(key => perspectives[key]).map(key => { const p = perspectives[key]; return {key: p.key, label: p.label, description: p.description, nodeCount: p.nodes.length, edgeCount: p.edges.length}; }),
          map: perspectives[perspectiveKey], observedState: state.state || {}, stateRevision: state.revision, stateUpdatedAt: state.updatedAt,
          stateModel: projection.data.stateModel, entityStateSummary: projection.data.entityStateSummary,
          counts: projection.data.counts, policy: hydrationPolicy,
        };
      }
      if (op === 'operationsHydrationBoard') {
        const {projection, autoRefreshed} = await ensureHydration(client, w, p, {now, auto: true});
        if (!projection) fail(404, 'hydration_not_populated');
        const state = await loadHydrationState(client, w, p, actor.actorId, 'board');
        const boardData = projection.data.observedBoard;
        const cfg = await loadConfig(client, w, p);
        const freshness = cfg ? await buildSourceFreshness(client, w, p, {now, config: cfg}) : null;
        return {
          configured: true, sourceRevision: projection.sourceRevision, projectionDigest: projection.digest,
          generatedAt: projection.generatedAt, observedAt: projection.sourceObservedAt, autoRefreshed,
          ...boardData, observedState: state.state || {}, stateRevision: state.revision, stateUpdatedAt: state.updatedAt,
          counts: projection.data.counts, stateModel: projection.data.stateModel, entityStateSummary: projection.data.entityStateSummary,
          completionEvidenceReconciliation: projection.data.completionEvidenceReconciliation,
          workCountReconciliation: projection.data.workCountReconciliation || null,
          observedPackages: projection.data.observedPackages || [], recordedOwnerApproval: projection.data.recordedOwnerApproval || null,
          operationalState: operationalStateFromProjectionData(projection.data, {freshness}),
          policy: hydrationPolicy,
        };
      }
      if (op === 'operationsHydrationSketch') {
        return await loadSketchHydration(client, w, p, actor.actorId, {now, auto: true});
      }
      if (op === 'operationsHydrationSpecification') {
        const {projection, autoRefreshed} = await ensureHydration(client, w, p, {now, auto: true});
        if (!projection) fail(404, 'hydration_not_populated');
        const adoptions = await listHydrationAdoptions(client, w, p);
        const state = await loadHydrationState(client, w, p, actor.actorId, 'specification');
        const states = await loadAllHydrationStates(client, w, p, actor.actorId);
        const userStates = Object.fromEntries(Object.entries(states).map(([key, value]) => [key, value.state]));
        const reconciliation = reconcileHydration({projection, domainState: ctx.state || {}, adoptions, userStates});
        return {
          configured: true, sourceRevision: projection.sourceRevision, projectionDigest: projection.digest,
          generatedAt: projection.generatedAt, observedAt: projection.sourceObservedAt, autoRefreshed,
          proposedSpecification: projection.data.proposedSpecification,
          adoptions, reconciliation,
          observedState: state.state || {}, stateRevision: state.revision, stateUpdatedAt: state.updatedAt,
          counts: projection.data.counts, policy: hydrationPolicy,
        };
      }
      if (op === 'operationsHydrationSourceMappings') {
        const {projection, autoRefreshed} = await ensureHydration(client, w, p, {now, auto: true});
        if (!projection) fail(404, 'hydration_not_populated');
        let mappings = projection.data.sourceMappings || [];
        if (query.q) {
          const needle = String(query.q).toLowerCase();
          mappings = mappings.filter(m => `${m.objectType} ${m.objectId} ${m.title}`.toLowerCase().includes(needle));
        }
        if (query.kind) mappings = mappings.filter(m => m.objectType === query.kind);
        return {configured: true, sourceRevision: projection.sourceRevision, projectionDigest: projection.digest, generatedAt: projection.generatedAt, autoRefreshed, total: mappings.length, mappings};
      }
      if (op === 'operationsHydrationConflicts') {
        const {projection, autoRefreshed} = await ensureHydration(client, w, p, {now, auto: true});
        if (!projection) fail(404, 'hydration_not_populated');
        const adoptions = await listHydrationAdoptions(client, w, p);
        const states = await loadAllHydrationStates(client, w, p, actor.actorId);
        const userStates = Object.fromEntries(Object.entries(states).map(([key, value]) => [key, value.state]));
        const current = await currentSnapshotRevision(client, w, p);
        const reconciliation = reconcileHydration({projection, domainState: ctx.state || {}, adoptions, userStates, currentSourceRevision: current});
        return {configured: true, sourceRevision: projection.sourceRevision, projectionDigest: projection.digest, generatedAt: projection.generatedAt, autoRefreshed, ...reconciliation};
      }
      if (op === 'operationsHydrationSnapshots') {
        if (query.snapshot) {
          const snapshot = await loadHydrationSnapshot(client, w, p, query.snapshot);
          if (!snapshot) fail(404, 'not_found');
          return {configured: true, snapshot};
        }
        return {configured: true, snapshots: await listHydrationSnapshots(client, w, p, {surface: query.surface || null})};
      }
      if (op === 'operationsHydrationState') {
        const surface = query.surface || null;
        if (surface && !['overview', 'map', 'sketch', 'board', 'specification'].includes(surface)) fail(422, 'invalid_surface');
        return surface ? {configured: true, ...(await loadHydrationState(client, w, p, actor.actorId, surface))} : {configured: true, states: await loadAllHydrationStates(client, w, p, actor.actorId)};
      }
      if (op === 'operationsHydrationStateSave') {
        if (!body || typeof body !== 'object' || Array.isArray(body)) fail(422, 'invalid_input');
        const saved = await saveHydrationState(client, w, p, actor.actorId, {surface: body.surface, state: body.state, updatedBy: actor.actorId});
        return {saved: true, ...saved, explanation: 'Saved your personal observed-view positioning/preferences. Generated projection data and managed project state were not changed.'};
      }
      if (op === 'operationsHydrationFreeze') {
        if (!body || typeof body !== 'object' || Array.isArray(body)) fail(422, 'invalid_input');
        const surface = String(body.surface || '');
        if (!['map', 'sketch', 'board', 'specification'].includes(surface)) fail(422, 'invalid_surface');
        const snapshot = await createHydrationSnapshot(client, w, p, {surface, name: body.name, actorId: actor.actorId, now});
        let savedState = null;
        if (body.activate !== false) {
          const current = await loadHydrationState(client, w, p, actor.actorId, surface);
          savedState = await saveHydrationState(client, w, p, actor.actorId, {surface, state: {...current.state, projectionMode: 'frozen', frozenSnapshotId: snapshot.id}, updatedBy: actor.actorId});
        }
        const {data, ...metadata} = snapshot;
        return {frozen: true, snapshot: metadata, state: savedState, explanation: 'Froze this observed projection as an immutable historical snapshot. Live observed data remains in the projection layer.', policy: hydrationPolicy};
      }
      if (op === 'operationsHydrationDuplicate') {
        if (!body || typeof body !== 'object' || Array.isArray(body)) fail(422, 'invalid_input');
        const result = await duplicateSketchCanvas(client, w, p, actor.actorId, {canvasKey: body.canvasKey, name: body.name, now});
        return {...result, explanation: 'Created an editable planning copy inside your Sketch overlay state. The generated observed canvas and managed project state were not modified.', policy: hydrationPolicy};
      }
      if (op === 'operationsHydrationAdoptPreview') {
        if (actor.actorType !== 'human' || !['owner', 'director'].includes(actor.role)) fail(403, 'owner_or_director_required');
        return await previewObservedAdoption(ctx);
      }
      if (op === 'operationsHydrationAdopt') {
        if (actor.actorType !== 'human' || !['owner', 'director'].includes(actor.role)) fail(403, 'owner_or_director_required');
        return await stageObservedAdoption(ctx);
      }
      fail(404, 'not_found');
    }
    if (op === 'operationsSnapshot') {
      return await respondData(ctx, { key: 'snapshot', cache: false, instrument, builder: () => buildSnapshot(client, w, p, { now }) });
    }
    if (op === 'operationsOverview' || op === 'operationsDashboard') {
      const viewState = await getViewState(client, w, p, actor.actorId);
      const key = `overview:${actor.actorId}:${viewState?.lastSeenAt || 'first'}:${viewState?.lastSeenRevision || ''}`;
      return await respondData(ctx, {
        key, cache: true, instrument,
        builder: () => op === 'operationsDashboard'
          ? buildDashboard(client, w, p, { actor, now, viewState })
          : buildOverview(client, w, p, { actor, now, viewState }),
      });
    }
    if (op === 'operationsAgents') {
      return await respondData(ctx, { key: 'agents', cache: true, instrument, builder: () => buildAgentsTab(client, w, p, { now }) });
    }
    if (op === 'operationsTimeline') {
      const key = `timeline?${new URLSearchParams(Object.entries(query).sort()).toString()}`;
      return await respondData(ctx, { key, cache: true, instrument, builder: () => buildTimelinePage(client, w, p, { query, now }) });
    }
    if (op === 'operationsFindings') {
      const key = `findings?${new URLSearchParams(Object.entries(query).sort()).toString()}`;
      return await respondData(ctx, { key, cache: true, instrument, builder: () => buildFindingsPage(client, w, p, { query, now }) });
    }
    if (op === 'operationsFinding') {
      return await respondData(ctx, {
        key: `finding:${params.findingId}`, cache: true, instrument,
        builder: async () => {
          const detail = await buildFindingDetail(client, w, p, params.findingId, { now });
          if (!detail?.finding) fail(404, 'not_found');
          return detail;
        },
      });
    }
    if (op === 'operationsVerifications') {
      return await respondData(ctx, { key: 'verifications', cache: true, instrument, builder: () => buildVerificationTab(client, w, p, { now }) });
    }
    if (op === 'operationsReleases') {
      return await respondData(ctx, { key: 'releases', cache: true, instrument, builder: async () => {
        const data = await buildReleasesTab(client, w, p, { now });
        try {
          const config = await loadConfig(client, w, p);
          if (config) {
            const context = await loadAgentContext(client, w, p, { now });
            context.workspaceId = w; context.projectId = p;
            const freshness = await buildSourceFreshness(client, w, p, {now, config});
            const applicability = buildEvidenceApplicability(context);
            const completeness = assessCompleteness(context, {applicability, freshness});
            data.operationalState = buildOperationalStateSnapshot(context, {applicability, completeness, freshness});
          }
        } catch { /* release tab remains available even if optional shared-state projection fails */ }
        return data;
      } });
    }
    if (op === 'operationsGraph') {
      const normalized = { view: query.view || 'team', focus: query.focus || '', findingId: query.findingId || '', expand: query.expand || '' };
      const key = `graph?${new URLSearchParams(Object.entries(normalized).sort()).toString()}`;
      return await respondData(ctx, { key, cache: true, instrument, builder: () => buildGraphTab(client, w, p, { query: normalized, now }) });
    }
    if (op === 'operationsDecisions') {
      return await respondData(ctx, { key: 'decisions', cache: true, instrument, builder: () => buildDecisionsTab(client, w, p, { now }) });
    }
    if (op.startsWith('operations') && ['operationsBriefing', 'operationsChanges', 'operationsReadyWork', 'operationsHandoffs', 'operationsConflicts', 'operationsVerificationNeeded', 'operationsOwnerDecisions', 'operationsReleaseReadiness', 'operationsCoordinationHealth', 'operationsEvidence', 'operationsExplain', 'operationsHistoryCompare', 'operationsAgentBindingSelf', 'operationsAgentBindings', 'operationsAgentBindingAssign', 'operationsAgentBindingRevoke'].includes(op)) {
      const config = await loadConfig(client, w, p);
      if (!config) fail(409, 'operations_not_configured');
      const markdown = isMarkdown(ctx, query);
      const buildCtx = () => loadAgentContext(client, w, p, { now });
      const binding = actor?.actorType === 'agent' ? await getAgentRoleBinding(client, w, p, actor.deviceId) : null;
      const boundRole = actor?.actorType === 'agent' ? roleFromBinding(binding, config) : null;
      const operationRole = requestRole(ctx, config, query.role || null, { strictAgent: true, required: false, boundRole });
      if (op === 'operationsAgentBindingSelf') {
        return {
          actorType: actor.actorType, actorId: actor.actorId, deviceId: actor.deviceId || null,
          boundLogicalRoleKey: boundRole, boundRoleName: boundRole ? (config.roles || []).find((role) => role.key === boundRole)?.name || boundRole : null,
          binding: binding ? { logicalRoleKey: binding.logicalRoleKey, assignedAt: binding.assignedAt, assignedByActorId: binding.assignedByActorId, active: binding.active, revokedAt: binding.revokedAt } : null,
          roleBindingRequired: actor.actorType === 'agent' && !boundRole,
        };
      }
      if (op === 'operationsAgentBindings') {
        if (!isEditor(actor)) fail(403, 'owner_or_director_required');
        return { bindings: await listAgentRoleBindings(client, w, p), devices: await listAgentDevices(client, w, p), roles: (config.roles || []).map((role) => ({ key: role.key, name: role.name, kind: role.kind })) };
      }
      if (op === 'operationsAgentBindingAssign') {
        const deviceId = textField(body, 'deviceId', { max: 120 });
        const logicalRoleKey = normalizeRole(textField(body, 'logicalRoleKey', { max: 60 }), config);
        if (!logicalRoleKey || !(config.roles || []).some((role) => role.key === logicalRoleKey)) fail(422, 'invalid_logical_role');
        const device = await getAgentDevice(client, w, p, deviceId);
        if (!device) fail(404, 'agent_device_not_found');
        if (device.state === 'revoked') fail(409, 'device_revoked');
        const saved = await assignAgentRoleBinding(client, w, p, { deviceId, actorId: device.actorId, logicalRoleKey, assignedByActorId: actor.actorId });
        return { ...saved, displayName: device.displayName, identityRole: device.identityRole };
      }
      if (op === 'operationsAgentBindingRevoke') {
        const device = await getAgentDevice(client, w, p, params.deviceId);
        if (!device) fail(404, 'agent_device_not_found');
        const removed = await revokeAgentRoleBinding(client, w, p, params.deviceId, actor.actorId);
        if (!removed) fail(404, 'binding_not_found');
        return removed;
      }
      if (op === 'operationsBriefing') {
        const role = normalizeRole(params.role, config);
        if (!role) fail(404, 'unknown_role');
        if (!roleAllowed(actor, config, role, boundRole)) fail(403, actor?.actorType === 'agent' && !boundRole ? 'role_binding_required' : 'role_forbidden');
        const key = `agent:briefing:${role}:${query.since || ''}:${query.maxTokens || ''}:${query.maxChars || ''}:${query.compact || ''}`;
        return await respondAgent(ctx, {
          key, markdown, instrument,
          dataBuilder: async () => { const c = await buildCtx(); const data = await buildBriefing(c, role, { since: query.since || null, maxTokens: query.maxTokens || null, maxChars: query.maxChars || null }); return query.compact === '1' ? compactBriefing(data) : data; },
          markdownBuilder: async () => { const c = await buildCtx(); const data = await buildBriefing(c, role, { since: query.since || null, maxTokens: query.maxTokens || null, maxChars: query.maxChars || null }); return data.markdown || briefingMarkdown(data); },
        });
      }
      if (op === 'operationsChanges') {
        const role = requestRole(ctx, config, query.role || null, { strictAgent: true, boundRole });
        const key = `agent:changes:${role || 'all'}:${query.since || ''}:${query.limit || ''}:${query.tail || ''}`;
        return await respondAgent(ctx, {
          key, markdown, instrument,
          dataBuilder: async () => { const c = await buildCtx(); return await changesResponse(c, { since: query.since || null, role, limit: query.limit || 80, tail: query.tail === '1' || query.tail === 'true' }); },
          markdownBuilder: async () => { const c = await buildCtx(); const data = await changesResponse(c, { since: query.since || null, role, limit: query.limit || 80, tail: query.tail === '1' || query.tail === 'true' }); return markdownForEndpoint('operationsChanges', data); },
        });
      }
      if (op === 'operationsReadyWork') {
        const role = requestRole(ctx, config, query.role || null, { strictAgent: true, required: false, boundRole });
        return await respondAgent(ctx, { key: `agent:ready-work:${role || 'all'}`, markdown, instrument,
          dataBuilder: async () => readyWorkResponse(await buildCtx(), { role }),
          markdownBuilder: async () => markdownForEndpoint('operationsReadyWork', readyWorkResponse(await buildCtx(), { role })) });
      }
      if (op === 'operationsHandoffs') {
        const role = requestRole(ctx, config, query.role || null, { strictAgent: true, boundRole });
        return await respondAgent(ctx, { key: `agent:handoffs:${role || 'all'}`, markdown, instrument,
          dataBuilder: async () => handoffsResponse(await buildCtx(), { role }),
          markdownBuilder: async () => markdownForEndpoint('operationsHandoffs', handoffsResponse(await buildCtx(), { role })) });
      }
      if (op === 'operationsConflicts') {
        const role = requestRole(ctx, config, query.role || null, { strictAgent: true, boundRole });
        return await respondAgent(ctx, { key: `agent:conflicts:${role || 'all'}`, markdown, instrument,
          dataBuilder: async () => conflictsResponse(await buildCtx(), { role }),
          markdownBuilder: async () => markdownForEndpoint('operationsConflicts', conflictsResponse(await buildCtx(), { role })) });
      }
      if (op === 'operationsVerificationNeeded') {
        const role = requestRole(ctx, config, query.role || null, { strictAgent: true, boundRole });
        return await respondAgent(ctx, { key: `agent:verification-needed:${role || 'all'}`, markdown, instrument,
          dataBuilder: async () => verificationNeededResponse(await buildCtx(), { role }),
          markdownBuilder: async () => markdownForEndpoint('operationsVerificationNeeded', verificationNeededResponse(await buildCtx(), { role })) });
      }
      if (op === 'operationsOwnerDecisions') {
        const role = requestRole(ctx, config, query.role || null, { strictAgent: true, boundRole });
        return await respondAgent(ctx, { key: `agent:owner-decisions:${role || 'all'}`, markdown, instrument,
          dataBuilder: async () => ownerDecisionsResponse(await buildCtx(), { role }),
          markdownBuilder: async () => markdownForEndpoint('operationsOwnerDecisions', ownerDecisionsResponse(await buildCtx(), { role })) });
      }
      if (actor?.actorType === 'agent' && !boundRole) fail(403, 'role_binding_required');
      if (op === 'operationsReleaseReadiness') {
        const buildReleaseState = async () => {
          const context = await buildCtx();
          context.workspaceId = w; context.projectId = p;
          const freshness = await buildSourceFreshness(client, w, p, {now, config});
          const applicability = buildEvidenceApplicability(context);
          const completeness = assessCompleteness(context, {applicability, freshness});
          const data = releaseReadinessResponse(context);
          data.operationalState = buildOperationalStateSnapshot(context, {applicability, completeness, freshness});
          return data;
        };
        return await respondAgent(ctx, { key: 'agent:release-readiness', markdown, instrument,
          dataBuilder: buildReleaseState,
          markdownBuilder: async () => markdownForEndpoint('operationsReleaseReadiness', await buildReleaseState()) });
      }
      if (actor?.actorType === 'agent' && !boundRole) fail(403, 'role_binding_required');
      if (op === 'operationsCoordinationHealth') {
        return await respondAgent(ctx, { key: 'agent:coordination-health', markdown, instrument,
          dataBuilder: async () => coordinationHealthResponse(await buildCtx()),
          markdownBuilder: async () => markdownForEndpoint('operationsCoordinationHealth', coordinationHealthResponse(await buildCtx())) });
      }
      if (actor?.actorType === 'agent' && !boundRole) fail(403, 'role_binding_required');
      const buildExplainData = async (requestedTarget) => {
        const context = await buildCtx();
        const freshness = await buildSourceFreshness(client, w, p, {now, config, role: operationRole});
        const applicability = buildEvidenceApplicability(context);
        const completeness = assessCompleteness(context, {applicability, freshness, role: operationRole});
        const canonicalPackages = summarizeObservedPackages(context.entities, applicability.activeCandidate || null);
        const prioritization = buildOperationalPrioritization({config, role: operationRole, now, revision: context.revision, subjects: Array.isArray(context.entities?.actionable_subject) ? context.entities.actionable_subject : [], completeness, freshness, applicability, canonicalPackages});
        const target = requestedTarget || query.target || body?.target || null;
        if (!target && (query.list === '1' || body?.list === true)) return {schemaVersion: 1, generatedAt: new Date(now).toISOString(), revision: context.revision, role: operationRole || null, targets: decisionInspectionTargets({subjects: context.entities?.actionable_subject || [], prioritization, findings: context.findings || [], canonicalPackages, completeness}).slice(0, 200), readOnly: true, authority: 'advisory_only_no_write_dispatch_or_approval'};
        if (!target) fail(422, 'target_required');
        let recentChanges = [];
        try {
          const rows = await client.query(`SELECT seq, kind, subject_type, subject_id, at, revision, payload FROM ops_change_log
            WHERE w=$1 AND p=$2 AND (subject_id = $3 OR payload::text ILIKE $4) ORDER BY seq DESC LIMIT 20`, [w, p, String(target), `%${String(target).replace(/[%_]/g, '')}%`]);
          recentChanges = rows.rows.reverse().map(row => ({seq: String(row.seq), at: row.at, kind: row.kind, subjectType: row.subject_type, subjectId: row.subject_id, revision: row.revision, payload: row.payload}));
        } catch { /* optional bounded change history */ }
        const explanation = explainOperationalItem({target, role: operationRole || null, revision: context.revision, now, subjects: context.entities?.actionable_subject || [], completeness, prioritization, canonicalPackages, findings: context.findings || [], freshness, recentChanges});
        return explanation;
      };
      if (op === 'operationsExplain') {
        const requestedTarget = params.targetId ? decodeURIComponent(params.targetId) : null;
        const key = `agent:explain:${operationRole || 'all'}:${requestedTarget || query.target || body?.target || 'list'}:${query.at || ''}`;
        return await respondAgent(ctx, { key, markdown, instrument,
          dataBuilder: async () => await buildExplainData(requestedTarget),
          markdownBuilder: async () => explanationMarkdown(await buildExplainData(requestedTarget)) });
      }
      if (op === 'operationsHistoryCompare') {
        const readHistory = async () => {
          const laterAt = query.compareAt || query.at || new Date(now).toISOString();
          const laterObserved = query.compareObservedBefore || query.observedBefore || new Date(now).toISOString();
          const laterAtMs = Date.parse(laterAt), laterObsMs = Date.parse(laterObserved);
          if (!Number.isFinite(laterAtMs) || !Number.isFinite(laterObsMs)) fail(422, 'invalid_parameter');
          const limit = Math.max(1, Math.min(5000, Math.floor(Number(query.limit) || 2000)));
          const eventOffset = Math.max(0, Math.min(1000000, Math.floor(Number(query.eventOffset) || 0)));
          const recordOffset = Math.max(0, Math.min(1000000, Math.floor(Number(query.recordOffset) || 0)));
          // Bounded, paginated read from existing history tables only; no new unbounded history storage is created.
          const eventParams = [w, p, new Date(laterAtMs).toISOString(), new Date(laterObsMs).toISOString()];
          const eventTotal = Number((await client.query(`SELECT count(*)::int AS total FROM ops_events
            WHERE w=$1 AND p=$2 AND occurred_at <= $3 AND observed_at <= $4`, eventParams)).rows[0]?.total || 0);
          const eventRows = (await client.query(`SELECT event_key, kind, occurred_at, observed_at, source_type, source_id, source_url, revision, title, summary, payload
            FROM ops_events WHERE w=$1 AND p=$2 AND occurred_at <= $3 AND observed_at <= $4
            ORDER BY occurred_at ASC, observed_at ASC, event_key ASC LIMIT $5 OFFSET $6`, [...eventParams, limit, eventOffset])).rows;
          const recordParams = [w, p, new Date(laterObsMs).toISOString(), new Date(laterAtMs).toISOString()];
          const recordTotal = Number((await client.query(`SELECT count(*)::int AS total FROM ops_records
            WHERE w=$1 AND p=$2 AND observed_at <= $3 AND (source_timestamp IS NULL OR source_timestamp <= $4)`, recordParams)).rows[0]?.total || 0);
          const recordRows = (await client.query(`SELECT source_type, source_id, source_url, revision, source_timestamp, first_observed_at, observed_at, deleted_at, body
            FROM ops_records WHERE w=$1 AND p=$2 AND observed_at <= $3 AND (source_timestamp IS NULL OR source_timestamp <= $4)
            ORDER BY observed_at ASC, source_type ASC, source_id ASC LIMIT $5 OFFSET $6`, [...recordParams, limit, recordOffset])).rows;
          const mapEvent = row => {
            const payload = row.payload || {};
            let kind = row.kind || 'event';
            if (/verification/i.test(kind) && (payload.result || payload.verificationRun)) kind = 'verification';
            else if (/candidate/i.test(kind)) kind = 'candidate';
            else if (/defect|blocker/i.test(kind)) kind = 'defect';
            else if (/decision/i.test(kind)) kind = 'decision';
            else if (/handoff|ownership|assignment/i.test(kind)) kind = 'ownership';
            const commentMatch = /issuecomment-(\d+)/.exec(String(row.source_url || ''));
            return {id: row.event_key, kind, occurredAt: row.occurred_at, observedAt: row.observed_at, sourceRevision: row.revision, sourceUrl: row.source_url,
              commentId: payload.commentId || commentMatch?.[1] || null, data: payload, title: row.title, summary: row.summary,
              deletedAt: payload.deletedAt || payload.deleted_at || null, supersededAt: payload.supersededAt || null, correctedAt: payload.correctedAt || null,
              lifecycleStatus: payload.lifecycleStatus || null, provenanceOnly: payload.provenanceOnly === true};
          };
          const mapRecord = row => {
            const body = row.body || {};
            let kind = row.source_type || 'record';
            if (row.source_type === 'issue_comment' || body.action) kind = 'subject';
            else if (/verification/.test(kind)) kind = 'verification';
            else if (/candidate/.test(kind)) kind = 'candidate';
            else if (/decision/.test(kind)) kind = 'decision';
            else if (/defect|blocker/.test(kind)) kind = 'defect';
            else if (/handoff|ownership|assignment/.test(kind)) kind = 'ownership';
            const commentMatch = /issuecomment-(\d+)/.exec(String(row.source_url || ''));
            return {id: row.source_id, kind, occurredAt: row.source_timestamp, observedAt: row.observed_at, sourceRevision: row.revision, sourceUrl: row.source_url,
              commentId: body.commentId || commentMatch?.[1] || null, data: body, title: body.title || null, summary: body.summary || null,
              deletedAt: row.deleted_at || body.deletedAt || body.deleted_at || null, supersededAt: body.supersededAt || body.superseded_at || null,
              correctedAt: body.correctedAt || body.corrected_at || null, lifecycleStatus: body.lifecycleStatus || null, provenanceOnly: body.provenanceOnly === true};
          };
          const records = [...eventRows.map(mapEvent), ...recordRows.map(mapRecord)];
          const eventHasMore = eventTotal > eventOffset + eventRows.length;
          const recordHasMore = recordTotal > recordOffset + recordRows.length;
          const params = new URLSearchParams();
          for (const key of ['at','observedBefore','sourceRevision','compareAt','compareObservedBefore','compareSourceRevision']) if (query[key]) params.set(key, query[key]);
          params.set('limit', String(limit));
          if (eventHasMore) params.set('eventOffset', String(eventOffset + eventRows.length));
          if (recordHasMore) params.set('recordOffset', String(recordOffset + recordRows.length));
          const continuation = eventHasMore || recordHasMore ? `/operations/history/compare?${params.toString()}` : null;
          const pagination = {
            limit, eventOffset, recordOffset,
            events: {returned: eventRows.length, total: eventTotal, offset: eventOffset, hasMore: eventHasMore, nextOffset: eventHasMore ? eventOffset + eventRows.length : null},
            records: {returned: recordRows.length, total: recordTotal, offset: recordOffset, hasMore: recordHasMore, nextOffset: recordHasMore ? recordOffset + recordRows.length : null},
            continuation,
          };
          const readComplete = eventOffset === 0 && recordOffset === 0 && !eventHasMore && !recordHasMore;
          const suppliedCompleteness = {
            complete: readComplete,
            truncated: !readComplete,
            reason: readComplete ? null : (eventHasMore || recordHasMore ? 'retrieval_limit_exceeded' : 'partial_page_offset'),
            retrievalLimit: limit,
            pagination,
            continuation,
            retention: {boundedReadLimitPerTable: limit, totalReturned: records.length, eventTotal, recordTotal, continuation, storagePolicy: 'Read-only bounded pagination over existing ops_events/ops_records; deleted/superseded/corrected records are retained as provenance and excluded from active state by lifecycle cutoff; no new unbounded historical storage; deployment retention follows existing sync/database backup policies.'},
          };
          const earlier = reconstructOperationalHistory({records, at: query.at || null, observedBefore: query.observedBefore || null, sourceRevision: query.sourceRevision || null, completeness: suppliedCompleteness});
          const later = reconstructOperationalHistory({records, at: laterAt, observedBefore: laterObserved, sourceRevision: query.compareSourceRevision || query.sourceRevision || null, completeness: suppliedCompleteness});
          const comparison = compareHistoricalStates(earlier, later);
          return {schemaVersion: 2, generatedAt: new Date(now).toISOString(), revision: null, completeness: suppliedCompleteness, pagination, earlier, later, comparison, retention: suppliedCompleteness.retention, readOnly: true};
        };
        return await respondAgent(ctx, { key: `agent:history:${operationRole || 'all'}:${query.at || ''}:${query.observedBefore || ''}:${query.compareAt || ''}:${query.compareObservedBefore || ''}:${query.sourceRevision || ''}:${query.eventOffset || ''}:${query.recordOffset || ''}:${query.limit || ''}`, markdown, instrument,
          dataBuilder: async () => await readHistory(),
          markdownBuilder: async () => historyComparisonMarkdown((await readHistory()).comparison) });
      }
      if (op === 'operationsEvidence') {
        const key = `agent:evidence:${params.evidenceId}`;
        return await respondAgent(ctx, { key, markdown, instrument,
          dataBuilder: async () => { const data = evidenceResponse(await buildCtx(), params.evidenceId); if (!data) fail(404, 'not_found'); return data; },
          markdownBuilder: async () => { const data = evidenceResponse(await buildCtx(), params.evidenceId); if (!data) fail(404, 'not_found'); return markdownForEndpoint('operationsEvidence', data); } });
      }
    }
    if (op === 'operationsVisit') {
      const config = await loadConfig(client, w, p);
      if (!config) fail(409, 'operations_not_configured');
      const revision = await currentSnapshotRevision(client, w, p);
      const at = new Date(now).toISOString();
      const saved = await setViewState(client, w, p, actor.actorId, { lastSeenAt: at, lastSeenRevision: revision });
      return { marked: true, ...saved, revision };
    }
    const config = await loadConfig(client, w, p);
    if (!config) fail(409, 'operations_not_configured');
    if (op === 'operationsFindingAction') {
      const action = params.action;
      if (!['acknowledge', 'dismiss', 'reopen', 'resolve'].includes(action)) fail(404, 'not_found');
      const reason = textField(body, 'reason', { min: action === 'dismiss' ? 3 : 0, max: 2000, optional: action !== 'dismiss' });
      const result = await applyFindingAction(client, w, p, {
        findingId: params.findingId, action, reason, actorId: actor.actorId, now,
      });
      if (!result) fail(404, 'not_found');
      let revision = null;
      if (result.changed) revision = await bumpSnapshotRevision(client, w, p, `finding:${params.findingId}:${action}:${result.finding?.state || ''}:${now}`);
      return { ...result, revision };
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
  } finally {
    instrument.restore();
  }
}
