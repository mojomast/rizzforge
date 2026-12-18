// Source-specific observation freshness, coverage and upstream validation state.
// Distinguishes local snapshot availability from recent upstream checks and
// never treats a local 304/cache hit as proof that GitHub itself is unchanged.
import {loadConfig, listRepositories, getSyncStates, listSyncRequests, getSnapshot} from './store.mjs';

const DEFAULT_REQUIRED = ['repo', 'branches', 'pulls', 'issues', 'issue_comments', 'reviews', 'documents', 'commits', 'releases', 'tags', 'checks'];
const iso = value => value ? new Date(value).toISOString() : null;
const ms = value => value ? Date.parse(value) : NaN;

export async function buildSourceFreshness(client, w, p, {now = Date.now(), config = null, role = null} = {}) {
  const cfg = config || await loadConfig(client, w, p);
  if (!cfg) return {configured: false, generatedAt: new Date(now).toISOString(), status: 'not_configured', sources: []};
  const repos = await listRepositories(client, w, p);
  const repo = repos[0] || null;
  const repoConfig = cfg.repositories?.[0] || {};
  const requiredSources = repoConfig.requiredSources || DEFAULT_REQUIRED;
  const states = new Map();
  let snapshot = null;
  let pendingRequests = [];
  if (repo) {
    for (const [key, value] of await getSyncStates(client, w, p, repo.id)) states.set(key, value);
    snapshot = await getSnapshot(client, w, p, repo.id);
    pendingRequests = await listSyncRequests(client, w, p, 50);
  }
  const pendingSyncRequests = (pendingRequests || []).filter(req => !req.processedAt && !req.processed_at).length;
  const snapshotRevision = snapshot?.revision || null;
  const snapshotUpdatedAt = iso(snapshot?.updatedAt);
  const rows = [];
  const aggregateByType = new Map();
  for (const [sourceKey, row] of states) {
    const sourceType = row.source_type || sourceKey;
    const isDocumentSlice = sourceType === 'document';
    const lastAttemptAt = iso(row.last_attempt_at);
    const lastSuccessAt = iso(row.last_success_at);
    const lastConditionalAt = iso(row.last_conditional_at);
    const lastChangedAt = iso(row.last_changed_at);
    const threshold = Math.max(1, Number(repoConfig.sourceFreshnessMinutes?.[sourceType || sourceKey] || repoConfig.sourceFreshnessMinutes?.[sourceKey] || cfg.freshnessMinutes || 30));
    const checkMs = [lastAttemptAt, lastSuccessAt, lastConditionalAt].map(ms).filter(Number.isFinite);
    const lastCheckedMs = checkMs.length ? Math.max(...checkMs) : null;
    const lagSeconds = lastCheckedMs === null ? null : Math.max(0, Math.round((now - lastCheckedMs) / 1000));
    const checkedRecently = lastCheckedMs !== null && (now - lastCheckedMs) <= threshold * 60_000;
    const status = row.status || 'pending';
    const pending = Number(row.details?.pending || 0) || 0;
    const failures = Array.isArray(row.details?.failures) ? row.details.failures.length : 0;
    const required = !isDocumentSlice && (requiredSources.includes(sourceType) || requiredSources.includes(sourceKey));
    let upstreamChangeState;
    if (status === 'error') upstreamChangeState = 'failed_collection';
    else if (status === 'pending') upstreamChangeState = 'never_validated';
    else if (status === 'partial') upstreamChangeState = 'incomplete_sync';
    else if (!checkedRecently) upstreamChangeState = 'checked_but_stale_or_unverified';
    else if (lastChangedAt && Date.parse(lastChangedAt) === lastCheckedMs) upstreamChangeState = 'changed_and_retrieved';
    else upstreamChangeState = 'checked_recently_unchanged_since_last_revision';
    const missingOrInaccessible = status === 'error' || status === 'pending';
    const rowOut = {
      sourceKey, sourceType, required,
      lastSuccessfulRetrieval: lastSuccessAt,
      lastConditionalValidation: lastConditionalAt || (status === 'not_modified' ? lastAttemptAt : null),
      lastAttemptAt,
      lastChangedAt,
      lastObservedSourceRevision: {etag: row.etag || null, lastModified: row.last_modified || null, cursor: row.cursor || null, itemsSeen: row.items_seen || 0, detailsRevision: row.details?.revision || row.details?.headSha || null},
      lastReconciledRevision: snapshotRevision,
      lastRoleFeedProjection: {role: role || 'all', revision: snapshotRevision, projectedAt: new Date(now).toISOString(), note: 'Role projections are computed deterministically from the reconciled snapshot on request; this timestamp records the request, not a separate stored feed revision.'},
      unprocessedEvidenceCount: pending + failures,
      pendingCoverage: pending,
      failures,
      knownSyncLagSeconds: lagSeconds,
      freshnessThresholdMinutes: threshold,
      checkedRecently,
      missingOrInaccessible,
      pendingReconciliation: pendingSyncRequests > 0 || pending > 0 || status === 'partial',
      localSnapshotRevision: snapshotRevision,
      status,
      errorCode: row.error_code || null,
      upstreamChangeState,
      coverage: row.details?.coverage || row.details || {},
      localSnapshotOnly: Boolean(snapshotRevision && !checkedRecently),
      note: upstreamChangeState === 'checked_but_stale_or_unverified'
        ? 'Local cached state exists, but the upstream source has not been checked recently enough to claim upstream quietness.'
        : upstreamChangeState === 'checked_recently_unchanged_since_last_revision'
          ? 'Source was checked recently; local result is unchanged. This is not independent proof of GitHub-wide quietness.'
          : upstreamChangeState === 'never_validated' ? 'Source has not been successfully observed.' : undefined,
    };
    rows.push(rowOut);
    if (!isDocumentSlice) {
      const existing = aggregateByType.get(sourceType);
      if (!existing || String(lastAttemptAt || '').localeCompare(String(existing.lastAttemptAt || '')) > 0) aggregateByType.set(sourceType, rowOut);
    }
  }
  // Ensure required sources with no state row are explicit gaps rather than silent omissions.
  const requiredRows = requiredSources.map(name => {
    const existing = aggregateByType.get(name) || rows.find(row => row.required && (row.sourceType === name || row.sourceKey === name)) || null;
    if (existing) return {...existing, required: true, sourceName: name};
    return {
      sourceKey: name, sourceType: name, sourceName: name, required: true,
      lastSuccessfulRetrieval: null, lastConditionalValidation: null, lastAttemptAt: null, lastChangedAt: null,
      lastObservedSourceRevision: null, lastReconciledRevision: snapshotRevision,
      lastRoleFeedProjection: {role: role || 'all', revision: snapshotRevision, projectedAt: new Date(now).toISOString()},
      unprocessedEvidenceCount: 0, pendingCoverage: 0, failures: 0, knownSyncLagSeconds: null,
      freshnessThresholdMinutes: Math.max(1, Number(repoConfig.sourceFreshnessMinutes?.[name] || cfg.freshnessMinutes || 30)),
      checkedRecently: false, missingOrInaccessible: true, pendingReconciliation: pendingSyncRequests > 0,
      localSnapshotRevision: snapshotRevision, status: 'unavailable', errorCode: 'no_sync_state',
      upstreamChangeState: 'never_validated', coverage: {}, localSnapshotOnly: Boolean(snapshotRevision),
      note: 'No observation state is recorded for this required source.',
    };
  });
  const optionalRows = rows.filter(row => !row.required).slice(0, 50);
  const requiredUnprocessedEvidenceCount = requiredRows.reduce((sum, row) => sum + (row.unprocessedEvidenceCount || 0), 0);
  const optionalUnprocessedEvidenceCount = rows.filter(row => !row.required).reduce((sum, row) => sum + (row.unprocessedEvidenceCount || 0), 0);
  const unprocessedEvidenceCount = pendingSyncRequests + requiredUnprocessedEvidenceCount + optionalUnprocessedEvidenceCount;
  const pendingReconciliation = pendingSyncRequests > 0 || rows.some(row => row.pendingReconciliation);
  const requiredProblems = requiredRows.filter(row => row.missingOrInaccessible || row.status === 'error' || row.status === 'partial' || !row.checkedRecently);
  let status;
  if (!snapshotRevision) status = 'not_initialized';
  else if (rows.some(row => row.required && row.status === 'error')) status = 'failed_collection';
  else if (rows.some(row => row.required && (row.status === 'partial' || row.status === 'pending')) || pendingSyncRequests > 0 || requiredUnprocessedEvidenceCount > 0) status = 'incomplete_sync';
  else if (requiredProblems.some(row => row.upstreamChangeState === 'never_validated' || row.status === 'unavailable')) status = 'never_checked';
  else if (requiredProblems.some(row => !row.checkedRecently)) status = 'stale_or_unverified_upstream';
  else if (requiredProblems.some(row => row.missingOrInaccessible)) status = 'incomplete_sync';
  else status = 'fresh_verified';
  const checkedAt = [...rows.map(r => r.lastConditionalValidation || r.lastSuccessfulRetrieval || r.lastAttemptAt).map(ms).filter(Number.isFinite)];
  const oldestCheckMs = [...requiredRows.map(r => Math.max(ms(r.lastAttemptAt), ms(r.lastSuccessAt), ms(r.lastConditionalAt))).filter(Number.isFinite)].sort((a, b) => a - b)[0];
  return {
    configured: true, generatedAt: new Date(now).toISOString(), revision: snapshotRevision, role: role || 'all',
    status,
    visibilityHealthy: status === 'fresh_verified',
    distinctions: {
      localSnapshot: snapshotRevision ? {state: 'local_reconciled_snapshot_available', revision: snapshotRevision, reconciledAt: snapshot?.lastReconciledAt || snapshotUpdatedAt} : {state: 'no_local_snapshot'},
      localSnapshotUntouched: 'A local snapshot with no local change does not establish upstream quietness.',
      upstreamCheckedRecently: requiredProblems.every(row => row.checkedRecently),
      upstreamChangedRecently: rows.some(row => row.upstreamChangeState === 'changed_and_retrieved'),
      upstreamValidatedUnchanged: status === 'fresh_verified' && requiredRows.every(row => ['checked_recently_unchanged_since_last_revision', 'changed_and_retrieved'].includes(row.upstreamChangeState)),
      conditional304Meaning: 'A 304/cache reuse only means the HTTP validator matched at the last check; it is never proof that GitHub is unchanged beyond that check.',
    },
    localSnapshotRevision: snapshotRevision,
    lastReconciledAt: iso(snapshot?.lastReconciledAt || snapshotUpdatedAt),
    lastSuccessfulSyncAt: rows.map(r => r.lastSuccessfulRetrieval).map(ms).filter(Number.isFinite).length ? iso(Math.max(...rows.map(r => ms(r.lastSuccessfulRetrieval)).filter(Number.isFinite))) : null,
    lastConditionalValidationAt: checkedAt.length ? iso(Math.max(...checkedAt)) : null,
    oldestRequiredCheckAt: Number.isFinite(oldestCheckMs) ? iso(oldestCheckMs) : null,
    unprocessedEvidenceCount,
    requiredUnprocessedEvidenceCount,
    optionalUnprocessedEvidenceCount,
    pendingSyncRequests,
    pendingReconciliation,
    knownSyncLagSeconds: Number.isFinite(oldestCheckMs) ? Math.max(0, Math.round((now - oldestCheckMs) / 1000)) : null,
    missingOrInaccessibleSources: requiredRows.filter(row => row.missingOrInaccessible || row.status === 'error').map(row => ({name: row.sourceName || row.sourceType, status: row.status, errorCode: row.errorCode})),
    staleOrUncheckedSources: requiredRows.filter(row => !row.checkedRecently).map(row => ({name: row.sourceName || row.sourceType, lastAttemptAt: row.lastAttemptAt, lastConditionalValidation: row.lastConditionalValidation, ageSeconds: row.knownSyncLagSeconds})),
    sources: [...requiredRows, ...optionalRows],
    sourceCounts: {required: requiredRows.length, total: rows.length, documentSlices: rows.filter(r => r.sourceType === 'document').length, optional: optionalRows.length},
    localSnapshotStatus: {revision: snapshotRevision, state: snapshotRevision ? 'available' : 'missing', note: 'local snapshot unchanged does not mean upstream sources were checked recently'},
    worker: {pollIntervalSeconds: cfg.pollIntervalSeconds || 120, freshnessMinutes: cfg.freshnessMinutes || 30, lastSyncRunAt: iso(snapshotUpdatedAt)},
    policy: 'Read-only source freshness metadata. A 304 or empty local delta is not treated as upstream quietness when recent source validation is absent.',
  };
}
