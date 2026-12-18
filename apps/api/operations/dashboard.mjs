// Owner-facing operational dashboard projections. Fixed-shape/lazy endpoints
// are built from persisted shadow state; snapshots are revisioned for
// conditional client refresh. No I/O against GitHub occurs here.

import { evaluateSources } from './drift-operations.mjs';
import { getSnapshot, loadConfig, listRepositories, getViewState, listAgentRoleBindings, listAgentDevices } from './store.mjs';
import { loadEntities, loadFindings, listIdentityCorrections } from './persist.mjs';
import {
  ageSeconds, findingSummary, candidateBasics, buildVerificationData, groupIncidents,
  compactFinding, incidentMeta,
} from './dashboard-model.mjs';
import { buildProductStates, buildOwnerDecisions } from './dashboard-interpret.mjs';
import { buildGraphData } from './dashboard-graph.mjs';

function latestBy(list, getter) {
  return (list || []).slice().sort((a, b) => String(getter(b) || '').localeCompare(String(getter(a) || '')))[0] || null;
}

function sourceFreshness(config, sources, now) {
  const evaluation = evaluateSources(config, sources, now);
  const freshnessMs = (config.freshnessMinutes || 30) * 60_000;
  const required = config.repositories[0]?.requiredSources || [];
  const rows = sources.map((source) => {
    const name = source.sourceType || source.sourceKey;
    const lastMs = source.lastSuccessAt ? Date.parse(source.lastSuccessAt) : null;
    const stale = lastMs === null || !Number.isFinite(lastMs) || (now - lastMs) > freshnessMs;
    const status = evaluation.statuses.get(name);
    return {
      sourceKey: source.sourceKey, sourceType: source.sourceType, status: source.status,
      lastSuccessAt: source.lastSuccessAt, lastAttemptAt: source.lastAttemptAt, errorCode: source.errorCode || null,
      itemsSeen: source.itemsSeen || 0, ageSeconds: ageSeconds(source.lastSuccessAt, now),
      stale, required: required.includes(name) || name === 'referenced_commits',
      healthy: status ? status.ok : !['error', 'partial', 'pending'].includes(source.status),
    };
  });
  return { evaluation, rows, required };
}

function mapSyncRun(row) {
  const summary = row.summary || {};
  const telemetry = summary.telemetry || null;
  return {
    id: String(row.id), trigger: row.trigger, mode: row.mode, status: row.status,
    startedAt: row.started_at, finishedAt: row.finished_at,
    telemetry: telemetry ? {
      requests: telemetry.requests ?? null, conditional: telemetry.conditional ?? null,
      notModified: telemetry.notModified ?? null, retries: telemetry.retries ?? null,
      rawChanged: telemetry.rawChanged === true, mode: telemetry.mode || row.mode, runAt: telemetry.runAt || null,
      rateLimit: telemetry.rateLimit || null,
    } : null,
    sourceRequests: summary.sources ? Object.fromEntries(Object.entries(summary.sources).map(([key, value]) => [key, {
      requests: value.requests ?? null, conditional: value.conditional ?? null, notModified: value.notModified ?? null,
      changed: value.changed === true, status: value.status || null, itemsSeen: value.itemsSeen ?? null,
    }])) : null,
    errors: Array.isArray(summary.errors) ? summary.errors.slice(0, 6) : [],
  };
}

function syncEfficiency(core, now) {
  const intervalMs = Number(process.env.RIZZFORGE_OPERATIONS_INTERVAL_MS || 60000);
  const intervalSeconds = Math.max(15, Math.round(intervalMs / 1000));
  const telemetry = core.repository?.metadata?.syncTelemetry || null;
  const lastRun = telemetry || (core.syncRuns[0]?.telemetry ? { ...core.syncRuns[0].telemetry, runAt: core.syncRuns[0].startedAt } : null);
  const requests = lastRun?.requests ?? null;
  const notModified = lastRun?.notModified ?? null;
  const rateLimit = lastRun?.rateLimit || null;
  const resetAt = rateLimit?.resetAt || null;
  const resetInSeconds = resetAt ? Math.max(0, Math.round((Date.parse(resetAt) - now) / 1000)) : null;
  const rawHourly = requests !== null ? requests * (3600 / intervalSeconds) : null;
  const billableRough = requests !== null && notModified !== null ? Math.max(0, requests - notModified) * (3600 / intervalSeconds) : null;
  return {
    intervalSeconds, nextPollApproxAt: core.repository?.lastSyncedAt ? new Date(Date.parse(core.repository.lastSyncedAt) + intervalMs).toISOString() : null,
    lastRun: lastRun ? {
      at: lastRun.runAt || core.repository?.lastSyncedAt || null, mode: lastRun.mode || null,
      requests, conditional: lastRun.conditional ?? null, notModified, retries: lastRun.retries ?? null,
      rawChanged: lastRun.rawChanged === true, cumulativeProcessRequests: lastRun.cumulativeRequests ?? null,
      rateLimit, remaining: rateLimit?.remaining ?? null, limit: rateLimit?.limit ?? null, resetAt, resetInSeconds,
      projectedHourlyRequests: rawHourly !== null ? Math.round(rawHourly) : null,
      projectedHourlyBillableRough: billableRough !== null ? Math.round(billableRough) : null,
    } : null,
    recentRuns: core.syncRuns.slice(0, 8).map(mapSyncRun),
    explanation: {
      perRunRequests: 'lastRun.requests is the delta observed during that synchronization run, not a process-lifetime total.',
      cumulativeProcessRequests: 'Stored separately for reconciliation with the worker process-lifetime request counter; never shown as a per-run cost.',
      conditionalResponses: 'notModified counts HTTP 304 responses where the server confirmed unchanged resources. GitHub does not normally charge conditional 304s against the primary rate limit, so projectedHourlyBillableRough is a conservative billable estimate.',
      budget: 'remaining and resetInSeconds come from GitHub rate-limit headers observed during the latest run.',
    },
  };
}

export async function loadCore(client, w, p, { now = Date.now(), rawCounts = false } = {}) {
  const config = await loadConfig(client, w, p);
  if (!config) return { configured: false, generatedAt: new Date(now).toISOString(), config: null };
  const repositories = await listRepositories(client, w, p);
  const repo = repositories[0] || null;
  const [entityRows, findings, snapshot, sourcesRes, runsRes, corrections] = await Promise.all([
    loadEntities(client, w, p), loadFindings(client, w, p),
    repo ? getSnapshot(client, w, p, repo.id) : Promise.resolve(null),
    repo ? client.query('SELECT * FROM ops_sync_state WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY source_key', [w, p, repo.id]) : Promise.resolve({ rows: [] }),
    repo ? client.query('SELECT * FROM ops_sync_runs WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY started_at DESC LIMIT 10', [w, p, repo.id]) : Promise.resolve({ rows: [] }),
    listIdentityCorrections(client, w, p),
  ]);
  const entities = entityRows || {};
  const sources = sourcesRes.rows.map((row) => ({
    sourceKey: row.source_key, sourceType: row.source_type, status: row.status, lastAttemptAt: row.last_attempt_at,
    lastSuccessAt: row.last_success_at, lastConditionalAt: row.last_conditional_at, lastChangedAt: row.last_changed_at,
    errorCode: row.error_code, itemsSeen: row.items_seen, details: row.details || {},
  }));
  const freshness = sourceFreshness(config, sources, now);
  const candidate = candidateBasics(entities);
  const branchHeads = {};
  const declaredBranch = (candidate.candidates || []).find((item) => item.revision && candidate.manifest?.candidateRevision && item.revision.startsWith(String(candidate.manifest.candidateRevision).slice(0, 8)))?.branch || null;
  const configuredIntegrationBranch = config?.release?.integrationBranch || null;
  const branchNames = [...new Set([candidate.effective?.branch, candidate.observed?.branch, declaredBranch, candidate.manifest?.candidateRevision ? configuredIntegrationBranch : null].filter(Boolean))];
  if (repo && branchNames.length) {
    const branchRows = (await client.query('SELECT name, head_sha FROM ops_branches WHERE w=$1 AND p=$2 AND repo_id=$3 AND name = ANY($4::text[])', [w, p, repo.id, branchNames])).rows;
    for (const row of branchRows) branchHeads[row.name] = row.head_sha;
  }
  const syncRuns = runsRes.rows.map((row) => ({
    id: String(row.id), trigger: row.trigger, mode: row.mode, status: row.status,
    startedAt: row.started_at, finishedAt: row.finished_at, summary: row.summary || {},
  }));
  const lastSync = repo?.lastSyncedAt || latestBy(sources, (source) => source.lastSuccessAt)?.lastSuccessAt || null;
  const revision = snapshot?.revision || `legacy-${lastSync || 'none'}`;
  let counts = null;
  if (rawCounts) {
    const tables = ['ops_records', 'ops_documents', 'ops_comments', 'ops_pull_requests', 'ops_commits', 'ops_branches', 'ops_events', 'ops_findings'];
    const entries = await Promise.all(tables.map(async (table) => {
      const { rows } = await client.query(`SELECT count(*)::int AS count FROM ${table} WHERE w=$1 AND p=$2`, [w, p]);
      return [table, rows[0].count];
    }));
    counts = Object.fromEntries(entries);
  }
  const core = {
    configured: true, projectId: p, config, repositories, repository: repo, entities, findings, corrections,
    snapshot: snapshot ? { repoId: snapshot.repoId, revision: snapshot.revision, lastReconciledAt: snapshot.lastReconciledAt, summary: snapshot.summary } : null,
    revision, sources, freshness, candidate, branchHeads, syncRuns, lastSync, rawCounts: counts,
    generatedAt: new Date(now).toISOString(), now,
  };
  core.trust = buildTrust(core, now);
  core.sync = syncEfficiency(core, now);
  return core;
}

function buildTrust(core, now) {
  const { freshness, config, repository, rawCounts } = core;
  const visibilityHealthy = freshness.evaluation.visibilityHealthy;
  return {
    visibilityHealthy, status: visibilityHealthy ? 'fresh' : 'incomplete',
    headline: visibilityHealthy
      ? 'All required observation sources are fresh and complete. Synchronization freshness does not imply release health or accuracy of every conclusion.'
      : 'Evidence collection is incomplete or stale — the project must not be treated as healthy or settled.',
    freshnessMinutes: config.freshnessMinutes || 30,
    lastSuccessfulSyncAt: core.lastSync, lastSuccessfulSyncAgeSeconds: ageSeconds(core.lastSync, now),
    lastFullSyncAt: repository?.lastFullSyncAt || null,
    lastReconciledAt: core.snapshot?.lastReconciledAt || null,
    sources: freshness.rows,
    problems: freshness.evaluation.problems.map((problem) => ({ name: problem.name, problem: problem.problem, required: problem.required, detail: problem.detail || problem.errorCode || null })),
    completeness: {
      requiredSources: freshness.rows.filter((row) => row.required).length,
      healthyRequiredSources: freshness.rows.filter((row) => row.required && row.healthy).length,
      rawCounts: rawCounts || undefined,
    },
    disclaimers: [
      'Observed GitHub activity records artifacts; it does not prove an agent is currently running or live. Absence of activity does not prove an agent stopped.',
      'Products are reported separately; independent product tracks are not primary-release dependencies unless explicitly selected.',
      'Historical verifications remain historical unless they match the declared candidate revision/tree.',
      'Rizzforge is a read-only shadow observer: it never grants execution, merge or publication authority.',
    ],
  };
}

export async function currentSnapshotRevision(client, w, p) {
  const repositories = await listRepositories(client, w, p);
  const repo = repositories[0];
  if (!repo) return null;
  const snapshot = await getSnapshot(client, w, p, repo.id);
  return snapshot?.revision || `legacy-${repo.lastSyncedAt || 'none'}`;
}

export async function buildSnapshot(client, w, p, { now = Date.now() } = {}) {
  const config = await loadConfig(client, w, p);
  if (!config) return { configured: false, generatedAt: new Date(now).toISOString(), revision: 'unconfigured', projectId: p };
  const repositories = await listRepositories(client, w, p);
  const repo = repositories[0] || null;
  const [snapshot, sourcesRes, findingRows, runsRes] = await Promise.all([
    repo ? getSnapshot(client, w, p, repo.id) : Promise.resolve(null),
    repo ? client.query('SELECT * FROM ops_sync_state WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY source_key', [w, p, repo.id]) : Promise.resolve({ rows: [] }),
    client.query('SELECT state, severity, category, count(*)::int AS count FROM ops_findings WHERE w=$1 AND p=$2 GROUP BY state, severity, category', [w, p]),
    repo ? client.query('SELECT * FROM ops_sync_runs WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY started_at DESC LIMIT 10', [w, p, repo.id]) : Promise.resolve({ rows: [] }),
  ]);
  const sources = sourcesRes.rows.map((row) => ({
    sourceKey: row.source_key, sourceType: row.source_type, status: row.status, lastAttemptAt: row.last_attempt_at,
    lastSuccessAt: row.last_success_at, errorCode: row.error_code, itemsSeen: row.items_seen,
  }));
  const freshness = sourceFreshness(config, sources, now);
  const counts = { open: 0, acknowledged: 0, dismissed: 0, resolved: 0, unresolved: 0, byCategory: {}, bySeverity: {} };
  for (const row of findingRows.rows) {
    counts[row.state] = (counts[row.state] || 0) + row.count;
    if (row.state !== 'resolved') {
      counts.unresolved += row.count;
      counts.byCategory[row.category] = (counts.byCategory[row.category] || 0) + row.count;
      counts.bySeverity[row.severity] = (counts.bySeverity[row.severity] || 0) + row.count;
    }
  }
  const lastSync = repo?.lastSyncedAt || latestBy(sources, (s) => s.lastSuccessAt)?.lastSuccessAt || null;
  const revision = snapshot?.revision || `legacy-${lastSync || 'none'}`;
  const syncRuns = runsRes.rows.map((row) => ({ id: String(row.id), trigger: row.trigger, mode: row.mode, status: row.status, startedAt: row.started_at, finishedAt: row.finished_at, summary: row.summary || {} }));
  const minimalCore = { repository: repo, syncRuns };
  return {
    configured: true, projectId: p, generatedAt: new Date(now).toISOString(), revision,
    revisionShort: String(revision).slice(0, 12), lastReconciledAt: snapshot?.lastReconciledAt || null,
    lastSuccessfulSyncAt: lastSync, lastSuccessfulSyncAgeSeconds: ageSeconds(lastSync, now),
    lastFullSyncAt: repo?.lastFullSyncAt || null, syncStatus: repo?.syncStatus || null, lastError: repo?.lastError || null,
    trust: {
      visibilityHealthy: freshness.evaluation.visibilityHealthy,
      status: freshness.evaluation.visibilityHealthy ? 'fresh' : 'incomplete',
      headline: freshness.evaluation.visibilityHealthy ? 'Required observation sources are fresh and complete.' : 'Evidence collection is incomplete or stale — do not treat the project as healthy or settled.',
      problems: freshness.evaluation.problems.map((problem) => ({ name: problem.name, problem: problem.problem, required: problem.required, detail: problem.detail || problem.errorCode || null })),
      staleSources: freshness.rows.filter((row) => row.stale || !row.healthy).map((row) => ({ sourceKey: row.sourceKey, status: row.status, stale: row.stale, healthy: row.healthy, ageSeconds: row.ageSeconds })),
    },
    counts, sync: syncEfficiency(minimalCore, now),
  };
}

function overviewProduct(product) {
  const latest = product.latestObserved || {};
  const reconciliation = product.reconciled || {};
  return {
    key: product.key, name: product.name, independent: product.independent === true, version: product.version || null,
    docUrl: product.docUrl || null, readinessStatus: product.readinessStatus || null,
    documented: product.documented || null,
    latestObserved: {
      concept: latest.concept, source: latest.source, candidateRevision: latest.candidateRevision || null,
      candidateTree: latest.candidateTree || null, intendedFrontend: latest.intendedFrontend || null,
      declaredAt: latest.declaredAt || null, declaredByRoleKey: latest.declaredByRoleKey || null,
      declaredByRoleName: latest.declaredByRoleName || null, versionBumped: latest.versionBumped ?? null,
      sourceUrl: latest.sourceUrl || null, branch: latest.branch || null, branchHead: latest.branchHead || null,
      branchHeadBeyondCandidate: latest.branchHeadBeyondCandidate === true, candidateSelected: latest.candidateSelected === true,
      verification: latest.verification || null, packaging: latest.packaging ? {
        reviewedRevision: latest.packaging.reviewedRevision, validationStatus: latest.packaging.validationStatus,
        studioStatus: latest.packaging.studio?.status || null, noticesStatus: latest.packaging.notices?.status || null,
        policyPending: latest.packaging.policyPending === true,
      } : null,
    },
    reconciled: {
      concept: reconciliation.concept, headline: reconciliation.headline || '', releaseReady: reconciliation.releaseReady === true,
      candidateRevision: reconciliation.candidateRevision || null, candidateTree: reconciliation.candidateTree || null,
      intendedFrontend: reconciliation.intendedFrontend || null, candidateAligned: reconciliation.candidateAligned ?? null,
      openGateCount: reconciliation.openGateCount ?? 0, openGateCounts: reconciliation.openGateCounts || null,
      currentCandidateVerification: reconciliation.currentCandidateVerification || null,
      discrepancies: (reconciliation.discrepancies || []).slice().sort((a, b) => (a.tone === 'danger' ? 0 : 1) - (b.tone === 'danger' ? 0 : 1)).slice(0, 8).map((item) => ({
        key: item.key, title: item.title, detail: item.detail, tone: item.tone, findingId: item.findingId || null,
        findingCategory: item.findingCategory || null, evidenceUrl: item.evidenceUrl || null,
      })),
      discrepancyTotal: (reconciliation.discrepancies || []).length,
      notes: (reconciliation.notes || []).slice(0, 4), notesTotal: (reconciliation.notes || []).length,
      nextStep: reconciliation.nextStep || null, nextSteps: (reconciliation.nextSteps || []).slice(0, 4),
      findingCount: (reconciliation.findingIds || []).length,
    },
    latestVerification: product.latestVerification || null,
    counts: product.counts || null,
    driftFindingIds: (product.driftFindingIds || []).slice(0, 50),
    driftFindingCount: (product.driftFindingIds || []).length,
  };
}

function compactIncident(incident) {
  return {
    key: incident.key, title: incident.title, kind: incident.kind, severity: incident.severity, state: incident.state,
    findingCount: incident.findingCount, counts: incident.counts, categories: incident.categories, ruleCounts: incident.ruleCounts,
    productKeys: incident.productKeys, productNames: incident.productNames, roleKeys: incident.roleKeys, roleNames: incident.roleNames,
    humanIntervention: incident.humanIntervention, firstObservedAt: incident.firstObservedAt,
    lastReconciledAt: incident.lastReconciledAt, leadFindingId: incident.leadFindingId,
    headline: incident.headline, action: incident.action, evidence: incident.evidence,
  };
}

async function recentEvents(client, w, p, { limit = 8, since = null, until = null } = {}) {
  const params = [w, p];
  let where = '';
  if (since) { params.push(since); where += ` AND occurred_at > $${params.length}::timestamptz`; }
  if (until) { params.push(until); where += ` AND occurred_at <= $${params.length}::timestamptz`; }
  params.push(limit);
  const { rows } = await client.query(`SELECT event_key, kind, occurred_at, observed_at, actor_login, role_key, source_type, source_id, source_url, revision, title, summary
    FROM ops_events WHERE w=$1 AND p=$2${where} ORDER BY occurred_at DESC, event_key DESC LIMIT $${params.length}`, params);
  return rows.map((row) => ({
    id: row.event_key, at: row.occurred_at, observedAt: row.observed_at, kind: row.kind,
    title: row.title, summary: row.summary, roleKey: row.role_key, actorLogin: row.actor_login,
    sourceType: row.source_type, sourceId: row.source_id, sourceUrl: row.source_url, revision: row.revision,
  }));
}

export async function buildOverview(client, w, p, { actor = null, now = Date.now(), viewState = null } = {}) {
  const core = await loadCore(client, w, p, { now, rawCounts: true });
  if (!core.configured) return { configured: false, generatedAt: new Date(now).toISOString(), projectId: p };
  const { entities, findings, candidate, config } = core;
  const roles = entities.role || [];
  const roleByKey = new Map(roles.map((role) => [role.key, role]));
  const productByKey = new Map((entities.product || []).map((product) => [product.key, product]));
  const verifications = entities.verification || [];
  const verificationRequests = entities.verification_request || [];
  const verification = buildVerificationData({
    verifications, requests: verificationRequests, products: entities.product || [], branches: [],
    findings, candidate, now,
  });
  const productStates = buildProductStates({ entities, findings, candidate, verification, branchHeads: core.branchHeads, now });
  const incidents = groupIncidents(findings, { roleByKey, productByKey });
  const decisions = buildOwnerDecisions({ entities, findings, productStates });
  const findingCounts = findingSummary(findings);
  const recentChanges = await recentEvents(client, w, p, { limit: 8 });
  const timelineTotal = core.snapshot?.summary?.events ?? core.rawCounts?.ops_events ?? recentChanges.length;
  const workItems = entities.work_item || [];
  const acceptedWork = workItems.filter((item) => item.state === 'accepted');
  const activeWork = workItems.filter((item) => ['active', 'review', 'blocked'].includes(item.state));
  const stallThreshold = (config.stallHours || 24) * 3600;
  const agents = roles.filter((role) => role.kind !== 'temporary').map((role) => {
    const lastAt = role.lastObservedActivity?.at || role.observedUntil || null;
    const age = ageSeconds(lastAt, now);
    const workingOn = role.currentObservedTask ? {
      title: role.currentObservedTask.title || role.currentObservedTask.cardId || null,
      summary: role.currentObservedTask.summary || null, state: role.currentObservedTask.state || null,
      branch: role.currentObservedTask.branch || role.branch || null, revision: role.currentObservedTask.revision || role.revision || null,
      sourceUrl: role.currentObservedTask.sourceUrl || role.lastObservedActivity?.sourceUrl || null, at: role.currentObservedTask.at || lastAt || null,
    } : null;
    const openFindings = findings.filter((finding) => finding.responsibleRoleKey === role.key && finding.state !== 'resolved');
    return {
      key: role.key, name: role.name, kind: role.kind, environment: role.environment || null,
      authority: role.authority || null, branch: role.branch || null, revision: role.revision || null,
      productKeys: role.productKeys || [], workingOn, lastObservedAt: lastAt, observedAgeSeconds: age,
      observedActivityCount: role.observedActivityCount || 0, observedUntil: role.observedUntil || null,
      activityNote: role.activityNote || null, attributionConfidence: role.attribution?.latestActivityConfidence || 'unknown',
      attributionRationale: role.attribution?.rationale || null,
      stalledObserved: age !== null && age > stallThreshold,
      openFindingIds: openFindings.map((finding) => finding.id),
      openFindingCount: openFindings.length,
    };
  });
  const stalledFindings = findings.filter((finding) => finding.state !== 'resolved' && finding.category === 'D13');
  const recentChangesSince = viewState?.lastSeenAt ? await changesSinceVisit(client, w, p, viewState, now) : null;
  const verificationBacklog = verificationRequests.filter((request) => !request.isClaim && !['completed', 'failed', 'passed', 'deferred'].includes(request.status) && !request.matchedVerificationId);
  const desktop = productStates.find((product) => product.independent !== true) || productStates[0] || null;
  const forbiddenWords = productStates.some((product) => product.independent === true && product.intendedFrontend);
  const actionableIncidents = incidents.filter((incident) => incident.counts.unresolved > 0)
    .sort((a, b) => (Number(b.humanIntervention) - Number(a.humanIntervention)) || 0).slice(0, 8).map(compactIncident);
  const topNextSteps = [];
  if (desktop) for (const step of desktop.reconciled.nextSteps || []) if (!topNextSteps.includes(step)) topNextSteps.push(step);
  for (const decision of decisions.pending.slice(0, 3)) if (decision.title && !topNextSteps.some((step) => step.includes(decision.title))) topNextSteps.push(decision.title);
  for (const incident of incidents) {
    if (incident.counts.unresolved === 0) continue;
    for (const action of incident.action || []) if (!topNextSteps.includes(action)) topNextSteps.push(action);
    if (topNextSteps.length >= 10) break;
  }
  const counts = {
    persistentAgents: roles.filter((role) => role.kind === 'persistent').length,
    temporaryWorkers: (entities.temp_worker || []).length,
    activeAssignments: (entities.assignment || []).length,
    workPackagesTotal: workItems.length, workPackagesAccepted: acceptedWork.length,
    workPackagesInReview: workItems.filter((item) => item.state === 'review').length,
    workPackagesActive: workItems.filter((item) => item.state === 'active').length,
    workPackagesBlocked: workItems.filter((item) => item.state === 'blocked').length,
    verificationRecords: verifications.length, verificationBacklog: verificationBacklog.length,
    outstandingBlockers: desktop ? desktop.reconciled.openGateCount : 0,
    pendingOwnerDecisions: decisions.pending.length, unresolvedFindings: findingCounts.unresolved,
    openFindings: findingCounts.open, acknowledgedFindings: findingCounts.acknowledged,
    dismissedFindings: findingCounts.dismissed, resolvedFindings: findingCounts.resolved,
    timelineEvents: timelineTotal, incidentsTotal: incidents.filter((incident) => incident.counts.unresolved > 0).length,
    stalledAgentsObserved: agents.filter((agent) => agent.stalledObserved).length, stalledFindings: stalledFindings.length,
  };
  return {
    configured: true, projectId: p, generatedAt: core.generatedAt, revision: core.revision,
    actor: actor ? { actorId: actor.actorId || null, role: actor.role || null, actorType: actor.actorType || null } : null,
    config: {
      projectKey: config.projectKey, displayName: config.displayName, description: config.description || null,
      freshnessMinutes: config.freshnessMinutes, stallHours: config.stallHours,
      repositories: config.repositories.map((item) => ({ owner: item.owner, name: item.name, alias: item.alias, htmlUrl: `https://github.com/${item.owner}/${item.name}` })),
      sharedSurfaces: config.sharedSurfaces || [],
    },
    trust: core.trust,
    sync: core.sync,
    repository: core.repository,
    counts,
    findings: findingCounts,
    release: {
      version: desktop?.version || null, effectiveCandidate: desktop?.candidateRevision ? {
        revision: desktop.candidateRevision, tree: desktop.candidateTree, branch: desktop.latestObserved?.branch || null,
        frontend: desktop.latestObserved?.intendedFrontend || null, declaredAt: desktop.latestObserved?.declaredAt || null,
      } : null,
      documentedState: desktop?.documented || null, latestObservedState: desktop?.latestObserved || null,
      reconciledState: desktop?.reconciled ? { ...overviewProduct(desktop).reconciled, currentCandidateVerification: desktop.reconciled.currentCandidateVerification } : null,
      releaseReady: desktop?.reconciled?.releaseReady === true,
    },
    products: productStates.map(overviewProduct),
    currentCandidateVerification: verification.currentCandidateVerification,
    incidents: actionableIncidents,
    ownerDecisions: decisions.pending,
    ownerQuestions: {
      whatChanged: recentChangesSince ? { ...recentChangesSince, previousLastSeenAt: viewState.lastSeenAt } : {
        firstVisit: true, available: false, note: 'No previous dashboard visit recorded for this actor. Recent observed changes are shown below.',
        events: recentChanges.slice(0, 5), since: null,
      },
      agentWork: agents.filter((agent) => agent.kind !== 'human' && agent.kind !== 'advisory').map((agent) => ({
        key: agent.key, name: agent.name, workingOn: agent.workingOn, lastObservedAt: agent.lastObservedAt,
        observedAgeSeconds: agent.observedAgeSeconds, stalledObserved: agent.stalledObserved, openFindingCount: agent.openFindingCount,
      })),
      verifiedAgainstCurrentCandidate: {
        desktop: desktop?.reconciled?.currentCandidateVerification || null,
        forge: productStates.find((product) => product.independent === true)?.verificationCoverage || [],
      },
      stalled: {
        agents: agents.filter((agent) => agent.stalledObserved).map((agent) => ({
          key: agent.key, name: agent.name, lastObservedAt: agent.lastObservedAt, observedAgeSeconds: agent.observedAgeSeconds,
          workingOn: agent.workingOn, caveat: 'Absence of observed GitHub activity does not prove an agent has stopped working.',
        })),
        findings: stalledFindings.map((finding) => compactFinding(finding, { incidentKey: incidentMeta(finding).key, incidentTitle: incidentMeta(finding).title })),
      },
    },
    agents,
    recentChanges,
    nextSteps: topNextSteps.slice(0, 8),
    dataCompleteness: core.trust.completeness,
    rawEvidenceCounts: core.rawCounts,
    forbiddenFrontendLeak: forbiddenWords === true,
    incidentsTotal: counts.incidentsTotal,
    milestones: entities.milestone || [],
    workSummary: { total: workItems.length, active: activeWork.length, accepted: acceptedWork.length },
  };
}

async function changesSinceVisit(client, w, p, viewState, now) {
  const since = viewState.lastSeenAt;
  const until = new Date(now).toISOString();
  const [eventsCount, findingEvents, newFindings, latestEvents] = await Promise.all([
    client.query('SELECT count(*)::int AS count FROM ops_events WHERE w=$1 AND p=$2 AND occurred_at > $3::timestamptz AND occurred_at <= $4::timestamptz', [w, p, since, until]),
    client.query('SELECT kind, count(*)::int AS count FROM ops_finding_events WHERE w=$1 AND p=$2 AND at > $3::timestamptz AND at <= $4::timestamptz GROUP BY kind', [w, p, since, until]),
    client.query('SELECT count(*)::int AS count FROM ops_findings WHERE w=$1 AND p=$2 AND first_observed_at > $3::timestamptz AND first_observed_at <= $4::timestamptz', [w, p, since, until]),
    recentEvents(client, w, p, { limit: 6, since, until }),
  ]);
  const kinds = Object.fromEntries(findingEvents.rows.map((row) => [row.kind, row.count]));
  return {
    available: true, since, until, lastSeenRevision: viewState.lastSeenRevision || null,
    newEvents: eventsCount.rows[0].count, newFindings: newFindings.rows[0].count,
    findingChanges: Object.values(kinds).reduce((sum, value) => sum + value, 0),
    findingChangeKinds: kinds, resolvedFindings: kinds.resolved || 0, reopenedFindings: kinds.reopened || 0,
    events: latestEvents,
  };
}

export async function buildAgentsTab(client, w, p, { now = Date.now() } = {}) {
  const core = await loadCore(client, w, p, { now });
  if (!core.configured) return { configured: false, generatedAt: new Date(now).toISOString() };
  const { entities, findings, config } = core;
  const roles = entities.role || [];
  const roleKeys = roles.map((role) => role.key);
  const obsRes = roleKeys.length ? (await client.query(`SELECT * FROM (
      SELECT *, row_number() OVER (PARTITION BY role_key ORDER BY occurred_at DESC, event_key DESC) AS rn
      FROM ops_events WHERE w=$1 AND p=$2 AND role_key = ANY($3::text[])
    ) ranked WHERE rn <= 6 ORDER BY occurred_at DESC, event_key DESC LIMIT 160`, [w, p, roleKeys])).rows : [];
  const obsByRole = new Map();
  for (const row of obsRes) {
    if (!obsByRole.has(row.role_key)) obsByRole.set(row.role_key, []);
    const list = obsByRole.get(row.role_key);
    if (list.length >= 6) continue;
    list.push({
      id: row.event_key, at: row.occurred_at, observedAt: row.observed_at, kind: row.kind,
      title: row.title, summary: row.summary, roleKey: row.role_key, actorLogin: row.actor_login,
      sourceType: row.source_type, sourceUrl: row.source_url, revision: row.revision,
    });
  }
  const identityLinks = entities.identity_link || [];
  const findingsByRole = new Map();
  for (const finding of findings) {
    if (finding.state === 'resolved' || !finding.responsibleRoleKey) continue;
    if (!findingsByRole.has(finding.responsibleRoleKey)) findingsByRole.set(finding.responsibleRoleKey, []);
    findingsByRole.get(finding.responsibleRoleKey).push(finding.id);
  }
  const agents = roles.map((role) => ({
    ...role,
    identityLinks: identityLinks.filter((link) => link.roleKey === role.key),
    observations: obsByRole.get(role.key) || [],
    currentTaskFindingIds: findingsByRole.get(role.key) || [],
  }));
  const tempWorkers = entities.temp_worker || [];
  const agentBindings = await listAgentRoleBindings(client, w, p);
  const agentDevices = await listAgentDevices(client, w, p);
  return {
    configured: true, generatedAt: core.generatedAt, revision: core.revision,
    agentBindings, agentDevices,
    logicalRoles: (config.roles || []).map((role) => ({ key: role.key, name: role.name, kind: role.kind })),
    persistent: agents.filter((role) => role.kind === 'persistent'),
    humanOwner: agents.find((role) => role.kind === 'human') || null,
    advisory: agents.filter((role) => role.kind === 'advisory'),
    temporaryWorkers: tempWorkers,
    temporaryRoleShadows: agents.filter((role) => role.kind === 'temporary'),
    identityCorrections: core.corrections,
    ambiguousRecords: (entities.ambiguity || []).slice(0, 150).map((record) => ({
      id: record.id, subjectType: record.subjectType, subjectKey: record.subjectKey, title: record.title || null,
      authorLogin: record.authorLogin || null, sourceUrl: record.sourceUrl || null,
      candidates: record.candidates || [], rationale: record.rationale || null, occurrenceCount: record.occurrenceCount || 1,
    })),
    ambiguityTotal: (entities.ambiguity || []).length,
    counts: {
      persistent: agents.filter((role) => role.kind === 'persistent').length,
      temporaryWorkers: tempWorkers.length, advisory: agents.filter((role) => role.kind === 'advisory').length,
      identityCorrections: core.corrections.length, ambiguousRecords: (entities.ambiguity || []).length,
    },
    stallHours: config.stallHours || 24,
  };
}

function decodeCursor(cursor) {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8'));
    if (parsed && typeof parsed === 'object') return parsed;
  } catch { /* invalid cursor -> fail below */ }
  const error = new Error('invalid_cursor');
  error.status = 400; error.code = 'invalid_parameter';
  throw error;
}

export function encodeCursor(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export async function buildTimelinePage(client, w, p, { query = {}, now = Date.now() } = {}) {
  const limit = Math.max(1, Math.min(100, Number.parseInt(query.limit || '40', 10) || 40));
  const kind = query.kind && query.kind !== 'all' ? String(query.kind).slice(0, 40) : null;
  const role = query.role && query.role !== 'all' ? String(query.role).slice(0, 80) : null;
  const search = query.q ? String(query.q).trim().slice(0, 120) : null;
  const cursor = decodeCursor(query.cursor);
  const params = [w, p];
  const where = ['w=$1', 'p=$2'];
  if (kind) { params.push(kind); where.push(`kind=$${params.length}`); }
  if (role) { params.push(role); where.push(`role_key=$${params.length}`); }
  if (search) {
    params.push(`%${search.replace(/[%_]/g, '\\$&')}%`);
    where.push(`(title ILIKE $${params.length} ESCAPE '\\' OR summary ILIKE $${params.length} ESCAPE '\\' OR source_type ILIKE $${params.length} ESCAPE '\\' OR actor_login ILIKE $${params.length} ESCAPE '\\')`);
  }
  const baseWhere = where.join(' AND ');
  const totalRes = await client.query(`SELECT count(*)::int AS count FROM ops_events WHERE ${baseWhere}`, params);
  const pageParams = [...params];
  let keyset = '';
  if (cursor?.at && cursor?.key) {
    pageParams.push(cursor.at, cursor.key);
    keyset = ` AND (occurred_at, event_key) < ($${pageParams.length - 1}::timestamptz, $${pageParams.length}::text)`;
  }
  pageParams.push(limit + 1);
  const rows = (await client.query(`SELECT event_key, kind, occurred_at, observed_at, actor_login, role_key, source_type, source_id, source_url, revision, title, summary
    FROM ops_events WHERE ${baseWhere}${keyset} ORDER BY occurred_at DESC, event_key DESC LIMIT $${pageParams.length}`, pageParams)).rows;
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const core = await loadCore(client, w, p, { now });
  const roleByKey = new Map((core.entities?.role || []).map((item) => [item.key, item.name]));
  const items = pageRows.map((row) => ({
    id: row.event_key, at: row.occurred_at, observedAt: row.observed_at, kind: row.kind,
    title: row.title, summary: row.summary, roleKey: row.role_key, roleName: roleByKey.get(row.role_key) || row.role_key || null,
    actorLogin: row.actor_login, sourceType: row.source_type, sourceId: row.source_id, sourceUrl: row.source_url, revision: row.revision,
  }));
  const last = pageRows.at(-1);
  const nextCursor = hasMore && last ? encodeCursor({ at: last.occurred_at, key: last.event_key }) : null;
  const facetsRes = await client.query("SELECT kind, count(*)::int AS count FROM ops_events WHERE w=$1 AND p=$2 GROUP BY kind ORDER BY kind", [w, p]);
  return {
    configured: core.configured, generatedAt: new Date(now).toISOString(), revision: core.revision,
    items, pageInfo: { total: totalRes.rows[0].count, limit, hasMore, nextCursor, returned: items.length },
    filters: { kind: kind || 'all', role: role || 'all', q: search || '' },
    facets: {
      kinds: facetsRes.rows.map((row) => ({ kind: row.kind, count: row.count })),
      roles: (core.entities?.role || []).filter((item) => item.kind !== 'temporary').map((item) => ({ key: item.key, name: item.name })),
    },
    note: 'Undated Git tags are not synthesized at observation time; only dated observed events appear in the timeline.',
  };
}

export async function buildFindingsPage(client, w, p, { query = {}, now = Date.now() } = {}) {
  const core = await loadCore(client, w, p, { now });
  if (!core.configured) return { configured: false, generatedAt: new Date(now).toISOString() };
  const stateFilter = query.state && query.state !== 'all' ? String(query.state) : 'unresolved';
  const category = query.category && query.category !== 'all' ? String(query.category).slice(0, 12) : null;
  const severity = query.severity && query.severity !== 'all' ? String(query.severity).slice(0, 20) : null;
  const product = query.product && query.product !== 'all' ? String(query.product).slice(0, 80) : null;
  const incident = query.incident ? String(query.incident).slice(0, 160) : null;
  const search = query.q ? String(query.q).trim().toLowerCase().slice(0, 120) : null;
  const limit = Math.max(1, Math.min(100, Number.parseInt(query.limit || '25', 10) || 25));
  const cursor = decodeCursor(query.cursor);
  const offset = Math.max(0, Number.parseInt(cursor?.offset || 0, 10) || 0);
  const base = core.findings.filter((finding) => {
    if (stateFilter === 'unresolved' && finding.state === 'resolved') return false;
    if (!['unresolved', 'all'].includes(stateFilter) && finding.state !== stateFilter) return false;
    if (category && finding.category !== category) return false;
    if (severity && finding.severity !== severity) return false;
    if (product && finding.productKey !== product) return false;
    if (search && !`${finding.title} ${finding.summary} ${finding.id} ${finding.category} ${finding.subjectKey || ''}`.toLowerCase().includes(search)) return false;
    return true;
  });
  const roleByKey = new Map((core.entities.role || []).map((role) => [role.key, role]));
  const productByKey = new Map((core.entities.product || []).map((item) => [item.key, item]));
  const incidents = groupIncidents(base, { roleByKey, productByKey });
  const pageFindings = incident ? base.filter((finding) => incidentMeta(finding).key === incident) : base;
  const page = pageFindings.slice(offset, offset + limit);
  const metaByFinding = new Map();
  for (const finding of base) {
    const meta = incidentMeta(finding);
    metaByFinding.set(finding.id, { incidentKey: meta.key, incidentTitle: meta.title });
  }
  const nextOffset = offset + page.length;
  const overallCounts = findingSummary(core.findings);
  const filteredCounts = findingSummary(base);
  return {
    configured: true, generatedAt: core.generatedAt, revision: core.revision,
    items: page.map((finding) => compactFinding(finding, metaByFinding.get(finding.id))),
    incidents: incidents.map((incidentItem) => ({
      ...compactIncident(incidentItem),
      findingIds: incidentItem.findingIds, unresolvedFindingIds: incidentItem.unresolvedFindingIds,
    })),
    selectedIncident: incident || null,
    pageInfo: { total: pageFindings.length, limit, offset, returned: page.length, hasMore: nextOffset < pageFindings.length, nextCursor: nextOffset < pageFindings.length ? encodeCursor({ offset: nextOffset }) : null },
    counts: { overall: overallCounts, filtered: filteredCounts, incidents: { total: incidents.length, unresolved: incidents.filter((item) => item.counts.unresolved > 0).length } },
    filters: { state: stateFilter, category: category || 'all', severity: severity || 'all', product: product || 'all', incident, q: search || '' },
    facets: {
      categories: ['D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'D11', 'D12', 'D13', 'D14'],
      severities: ['critical', 'high', 'medium', 'low', 'info'],
      products: (core.entities.product || []).map((item) => ({ key: item.key, name: item.name })),
    },
    ruleDocumentation: 'Each finding record retains its deterministic rule identity (category), subject, evidence and lifecycle state; incidents only group related records for owner triage.',
  };
}

export async function buildFindingDetail(client, w, p, findingId, { now = Date.now() } = {}) {
  const core = await loadCore(client, w, p, { now });
  if (!core.configured) return { configured: false };
  const finding = core.findings.find((item) => item.id === findingId);
  if (!finding) return null;
  const { loadFindingEvents } = await import('./persist.mjs');
  const history = await loadFindingEvents(client, w, p, finding.id);
  const incident = incidentMeta(finding);
  const productByKey = new Map((core.entities.product || []).map((item) => [item.key, item]));
  const roleByKey = new Map((core.entities.role || []).map((item) => [item.key, item]));
  const incidentSummary = groupIncidents([finding], { roleByKey, productByKey })[0] || null;
  const evidence = Array.isArray(finding.evidence) ? finding.evidence : [];
  return {
    configured: true, generatedAt: core.generatedAt, revision: core.revision,
    finding: {
      ...finding,
      evidence,
      incidentKey: incident.key, incidentTitle: incident.title,
      productName: productByKey.get(finding.productKey)?.name || finding.productKey || null,
      responsibleRoleName: roleByKey.get(finding.responsibleRoleKey)?.name || finding.responsibleRoleKey || null,
    },
    history: history.slice(0, 120),
    historyTotal: history.length,
    incident: incidentSummary,
    relatedFindings: core.findings.filter((item) => item.id !== finding.id && incidentMeta(item).key === incident.key).map((item) => compactFinding(item, { incidentKey: incident.key, incidentTitle: incident.title })),
  };
}

export async function buildVerificationTab(client, w, p, { now = Date.now() } = {}) {
  const core = await loadCore(client, w, p, { now });
  if (!core.configured) return { configured: false, generatedAt: new Date(now).toISOString() };
  const branches = core.repository ? (await client.query('SELECT name, head_sha, protected FROM ops_branches WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY name', [w, p, core.repository.id])).rows
    .map((row) => ({ name: row.name, headSha: row.head_sha, protected: row.protected })) : [];
  const verification = buildVerificationData({
    verifications: core.entities.verification || [], requests: core.entities.verification_request || [],
    products: core.entities.product || [], branches, findings: core.findings, candidate: core.candidate, now,
  });
  const products = (core.entities.product || []).map((product) => ({ key: product.key, name: product.name, independent: product.independent === true, platforms: product.platforms || [] }));
  const historicalCount = verification.matrix.filter((row) => row.isHistoricalForCandidate && row.result === 'passed').length;
  const independentCount = verification.matrix.filter((row) => row.applicability === 'independent_product_evidence').length;
  return {
    configured: true, generatedAt: core.generatedAt, revision: core.revision, ...verification, products,
    summary: {
      totalRecords: verification.matrix.length, historicalPassesForEarlierRevisions: historicalCount,
      independentProductEvidence: independentCount,
      currentCandidateStatus: verification.currentCandidateVerification.status,
      currentCandidateRevision: verification.currentCandidate.revision || null,
      currentCandidateTree: verification.currentCandidate.tree || null,
    },
    applicabilityLegend: {
      current_candidate: 'Matches the declared candidate revision or tree; applicable as current evidence.',
      historical_not_current_candidate: 'Passed or reported at an earlier revision; not evidence for the currently declared candidate.',
      pre_candidate_evidence: 'Pre-candidate verification evidence, not a release gate for the current candidate.',
      independent_product_evidence: 'Independent product evidence; not a primary-product candidate gate.',
      observed_product_evidence: 'Observed product evidence without a declared candidate match.',
    },
  };
}

export async function buildReleasesTab(client, w, p, { now = Date.now() } = {}) {
  const core = await loadCore(client, w, p, { now });
  if (!core.configured) return { configured: false, generatedAt: new Date(now).toISOString() };
  const { entities, findings, candidate, config } = core;
  const products = entities.product || [];
  const verification = buildVerificationData({
    verifications: entities.verification || [], requests: entities.verification_request || [],
    products, branches: [], findings, candidate, now,
  });
  const productStates = buildProductStates({ entities, findings, candidate, verification, branchHeads: core.branchHeads, now });
  const decisions = buildOwnerDecisions({ entities, findings, productStates });
  const roleByKey = new Map((entities.role || []).map((role) => [role.key, role]));
  const enrichDrift = (category, predicate) => findings.filter((finding) => finding.category === category && predicate(finding)).map((finding) => finding.id);
  const candidateGateFindings = (entities.candidate_gate_finding || []).map((item) => ({
    ...item,
    driftFindingIds: findings.filter((drift) => drift.category === 'D12' && drift.raw?.subtype === 'candidate_gate_failure' && drift.raw?.candidateRevision === item.candidateRevision).map((drift) => drift.id),
  }));
  const integrationGaps = (entities.integration_gap || []).map((gap) => ({
    ...gap,
    driftFindingIds: findings.filter((drift) => drift.category === 'D12' && drift.raw?.subtype === 'integration_decision' && (drift.raw?.gapId === gap.id || (drift.raw?.revision === gap.revision && drift.raw?.candidateRevision === gap.candidateRevision))).map((drift) => drift.id),
  }));
  const packagingReviews = (productStates.find((item) => item.independent !== true) || productStates[0])?.packagingReviews || [];
  const policyDecisions = [];
  for (const review of packagingReviews) {
    const decision = review.validation?.noticesClaim?.policyDecision;
    if (decision && !policyDecisions.some((item) => item.id === decision.id)) policyDecisions.push(decision);
  }
  const releaseEntity = (entities.release || [])[0] || null;
  return {
    configured: true, generatedAt: core.generatedAt, revision: core.revision,
    release: releaseEntity ? {
      version: releaseEntity.version, generatedAt: releaseEntity.generatedAt, docUrl: releaseEntity.docUrl,
      status: releaseEntity.status, candidateSourceRevision: releaseEntity.candidateSourceRevision,
      candidateTree: releaseEntity.candidateTree, intendedFrontend: releaseEntity.intendedFrontend,
      noRcSelected: releaseEntity.noRcSelected === true, baselineVersion: releaseEntity.baselineVersion,
      baselineRevision: releaseEntity.baselineRevision,
    } : null,
    products: productStates,
    candidateDeclarations: candidate.candidates.map((item) => ({
      ...item,
      roleName: roleByKey.get(item.declaredByRoleKey)?.name || item.declaredByRoleKey || null,
    })),
    candidateGateFindings, integrationGaps, packagingReviews, respinUpdates: candidate.respinUpdates,
    policyDecisions, decisions,
    sharedSurfaces: config.sharedSurfaces || [],
    gates: entities.gate_meta || [],
    findingsIndex: findings.filter((finding) => finding.state !== 'resolved' && finding.productKey && productStates.some((product) => product.key === finding.productKey)).map((finding) => ({
      id: finding.id, category: finding.category, severity: finding.severity, state: finding.state,
      title: finding.title, productKey: finding.productKey || null, humanIntervention: finding.humanIntervention === true,
      sourceUrl: finding.evidence?.[0]?.url || null,
    })),
  };
}

export async function buildDecisionsTab(client, w, p, { now = Date.now() } = {}) {
  const core = await loadCore(client, w, p, { now });
  if (!core.configured) return { configured: false, generatedAt: new Date(now).toISOString() };
  const { entities, findings, candidate } = core;
  const verification = buildVerificationData({
    verifications: entities.verification || [], requests: entities.verification_request || [],
    products: entities.product || [], branches: [], findings, candidate, now,
  });
  const productStates = buildProductStates({ entities, findings, candidate, verification, branchHeads: core.branchHeads, now });
  const decisions = buildOwnerDecisions({ entities, findings, productStates });
  return {
    configured: true, generatedAt: core.generatedAt, revision: core.revision,
    pending: decisions.pending, explicitPending: decisions.explicitPending, derivedPending: decisions.derivedPending,
    conflicts: decisions.conflicts, all: decisions.all, counts: decisions.counts,
    productStates: productStates.map((product) => ({
      key: product.key, name: product.name, independent: product.independent === true,
      documentedState: product.documented, latestObservedState: {
        candidateRevision: product.latestObserved?.candidateRevision || null,
        intendedFrontend: product.latestObserved?.intendedFrontend || null,
        declaredAt: product.latestObserved?.declaredAt || null, verification: product.latestObserved?.verification || null,
        packaging: product.latestObserved?.packaging || null,
      },
      reconciledState: product.reconciled,
    })),
    recentDirectives: decisions.all.slice(0, 15),
  };
}

export async function buildGraphTab(client, w, p, { query = {}, now = Date.now() } = {}) {
  const core = await loadCore(client, w, p, { now });
  if (!core.configured) return { configured: false, generatedAt: new Date(now).toISOString() };
  const { entities, findings, candidate, config } = core;
  const verification = buildVerificationData({
    verifications: entities.verification || [], requests: entities.verification_request || [],
    products: entities.product || [], branches: [], findings, candidate, now,
  });
  const productStates = buildProductStates({ entities, findings, candidate, verification, branchHeads: core.branchHeads, now });
  const roleByKey = new Map((entities.role || []).map((role) => [role.key, role]));
  const productByKey = new Map((entities.product || []).map((product) => [product.key, product]));
  const incidents = groupIncidents(findings, { roleByKey, productByKey });
  const view = ['team', 'product', 'release', 'investigation'].includes(query.view) ? query.view : 'team';
  const expand = query.expand ? String(query.expand).split(',').map((item) => item.trim()).filter(Boolean) : [];
  const findingId = query.findingId || query.focus || null;
  const context = {
    entities, findings, candidate, verification, productStates, config, roles: entities.role || [],
    incidents, branchHeads: core.branchHeads, revision: core.revision, generatedAt: core.generatedAt,
  };
  const graph = buildGraphData(context, { view, focus: query.focus || null, findingId, expand });
  return {
    configured: true, generatedAt: core.generatedAt, revision: core.revision,
    ...graph,
    legend: {
      provenance: {
        observed: 'Extracted from observed GitHub artifacts, verification evidence or explicit declarations.',
        inferred: 'Inferred from attribution, incident grouping or ownership conventions; not directly stated.',
        configured: 'Declared in the Rizzforge operations configuration/ownership boundaries; not live execution proof.',
      },
      edgeTypes: [
        { type: 'governs', label: 'Human authority / priority' },
        { type: 'dispatches', label: 'Owns / reviews temporary worker' },
        { type: 'owns', label: 'Accountable component writer' },
        { type: 'requests_verification', label: 'Verification request' },
        { type: 'delegates', label: 'Delegated execution' },
        { type: 'consumes_contract', label: 'Consumer / shared contract' },
        { type: 'uses_shared', label: 'Uses shared technology' },
        { type: 'runs_on', label: 'Platform dependency' },
        { type: 'includes', label: 'Included in candidate' },
        { type: 'blocks', label: 'Gate blocks candidate' },
        { type: 'requires_verification', label: 'Verification requirement/claim' },
        { type: 'has_evidence', label: 'Finding evidence' },
        { type: 'grouped_in', label: 'Incident grouping' },
        { type: 'responsible', label: 'Accountable role' },
      ],
    },
    availableViews: ['team', 'product', 'release', 'investigation'],
    notes: [
      'No silent caps: large groups are explicitly aggregated with a total and expandable via the expand parameter.',
      'Layout uses a deterministic hierarchical layered algorithm with barycentric crossing minimization; layout state is keyed by node/edge identity so unchanged refreshes preserve positions.',
    ],
  };
}

export async function buildDashboard(client, w, p, options = {}) {
  return buildOverview(client, w, p, options);
}
