// HTTP handlers for the observed operations domain. All mutations here affect
// only local Rizzforge shadow state / annotations; none call GitHub writes.

import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { fail } from '../store.mjs';
import {
  loadConfig, listRepositories, loadRawRecord, getViewState, setViewState, bumpSnapshotRevision, loadEvidence,
} from './store.mjs';
import {
  applyFindingAction, addIdentityCorrection, removeIdentityCorrection,
  listIdentityCorrections, enqueueSyncRequest, persistModel, loadFindings,
} from './persist.mjs';
import {
  buildSnapshot, buildOverview, buildAgentsTab, buildTimelinePage, buildFindingsPage,
  buildFindingDetail, buildVerificationTab, buildReleasesTab, buildGraphTab, buildDecisionsTab,
  currentSnapshotRevision, buildDashboard,
} from './dashboard.mjs';
import { extractModel } from './extract.mjs';
import { reconcile } from './drift.mjs';
import { validateConfig } from './config.mjs';

const MUTATING = new Set(['operationsFindingAction', 'operationsIdentityCorrect', 'operationsIdentityRevoke', 'operationsSyncRequest', 'operationsVisit']);
const responseCache = new Map();
const MAX_CACHE_ENTRIES = 96;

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

async function reconcileInline(client, w, p, config, repoId, { now, corrections }) {
  const evidence = await loadEvidence(client, w, p, repoId, config);
  if (!evidence) return null;
  const model = extractModel(config, evidence, { corrections, now });
  const prev = await loadFindings(client, w, p);
  const result = reconcile(config, model, { now, sources: evidence.sources, previousFindings: prev });
  await persistModel(client, w, p, repoId, model, result.findings, result.events);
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
      return await respondData(ctx, { key: 'releases', cache: true, instrument, builder: () => buildReleasesTab(client, w, p, { now }) });
    }
    if (op === 'operationsGraph') {
      const normalized = { view: query.view || 'team', focus: query.focus || '', findingId: query.findingId || '', expand: query.expand || '' };
      const key = `graph?${new URLSearchParams(Object.entries(normalized).sort()).toString()}`;
      return await respondData(ctx, { key, cache: true, instrument, builder: () => buildGraphTab(client, w, p, { query: normalized, now }) });
    }
    if (op === 'operationsDecisions') {
      return await respondData(ctx, { key: 'decisions', cache: true, instrument, builder: () => buildDecisionsTab(client, w, p, { now }) });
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
