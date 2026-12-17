// Owner-facing operational dashboard projection built from persisted shadow
// entities, raw evidence metadata, findings and synchronization state.

import { evaluateSources } from './drift-operations.mjs';
import { loadConfig, listRepositories } from './store.mjs';
import { loadEntities, loadFindingEvents, loadFindings, loadTimeline, listIdentityCorrections } from './persist.mjs';

function ageSeconds(isoValue, now) {
  if (!isoValue) return null;
  const ms = Date.parse(isoValue);
  return Number.isFinite(ms) ? Math.max(0, Math.round((now - ms) / 1000)) : null;
}

function findingSummary(findings) {
  const counts = { open: 0, acknowledged: 0, dismissed: 0, resolved: 0, unresolved: 0, byCategory: {}, bySeverity: {} };
  for (const finding of findings) {
    counts[finding.state] = (counts[finding.state] || 0) + 1;
    if (finding.state !== 'resolved') {
      counts.unresolved += 1;
      counts.byCategory[finding.category] = (counts.byCategory[finding.category] || 0) + 1;
      counts.bySeverity[finding.severity] = (counts.bySeverity[finding.severity] || 0) + 1;
    }
  }
  return counts;
}

function latestBy(list, getter, compare = (a, b) => String(a || '').localeCompare(String(b || ''))) {
  return (list || []).slice().sort((a, b) => compare(getter(b), getter(a)))[0] || null;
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
      details: source.details || {},
    };
  });
  return { evaluation, rows, required };
}

function buildVerificationView(verifications, requests, products, branches, findings) {
  const branchByName = new Map((branches || []).map((branch) => [branch.name, branch]));
  const matrix = verifications.map((verification) => {
    const branch = verification.branch && branchByName.has(verification.branch) ? branchByName.get(verification.branch) : null;
    let staleForHead = null;
    if (branch && verification.primaryRevision) {
      if (branch.headSha === verification.primaryRevision) staleForHead = false;
      else if (verification.mergeParents?.includes(branch.headSha) || verification.treeSha === branch.headSha) staleForHead = false;
      else staleForHead = true;
    } else if (branch && !verification.primaryRevision) {
      staleForHead = null;
    }
    const requestIds = (requests || []).filter((request) => request.matchedVerificationIds?.includes(verification.id) || request.primaryMatchId === verification.id).map((request) => request.id);
    return {
      id: verification.id, title: verification.title, productKey: verification.productKey || null,
      verificationRoleKey: verification.verificationRoleKey || verification.roleKey || null,
      roleKey: verification.roleKey || null, platform: verification.platform || 'unspecified',
      result: verification.result || 'unknown', counts: verification.counts || null,
      revision: verification.primaryRevision || verification.sourceRevision || null,
      treeSha: verification.treeSha || null, branch: verification.branch || null,
      mergeParents: verification.mergeParents || [], integrationCommit: verification.integrationCommit || null,
      occurredAt: verification.occurredAt || null, sourceUrl: verification.source?.url || null,
      sourceType: verification.source?.type || null, scope: verification.scope || null,
      limitations: verification.limitations || [], commands: (verification.commands || []).slice(0, 8),
      artifacts: (verification.artifacts || []).slice(0, 6), os: verification.os || null,
      hardware: verification.hardware || null, toolchain: verification.toolchain || null,
      confidence: verification.confidence || 'strongly_inferred',
      attribution: verification.attribution ? { confidence: verification.attribution.confidence, rationale: verification.attribution.rationale } : null,
      staleForHead, scopeDefect: verification.scopeDefect === true,
      requestIds, driftFindingIds: (findings || []).filter((finding) => finding.raw?.matchedVerification?.id === verification.id || finding.raw?.matchedVerificationId === verification.id).map((finding) => finding.id),
      excerpt: verification.excerpt || null,
    };
  }).sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')));
  const requestView = (requests || []).map((request) => ({
    id: request.id, requirementId: request.requirementId || null, title: request.title, summary: request.summary || null,
    productKey: request.productKey || null, ownerRoleKey: request.ownerRoleKey || null,
    requestedByRoleKey: request.requestedByRoleKey || null, targetRoleKey: request.targetRoleKey || null,
    status: request.status, sourceStatus: request.sourceStatus, gateType: request.gateType || null,
    isClaim: request.isClaim === true, isCommentRequest: request.isCommentRequest === true,
    primaryRevision: request.primaryRevision || null, primaryBranch: request.primaryBranch || null,
    requestedAt: request.requestedAt || null, sourceUrl: request.source?.url || null,
    matchedVerificationId: request.primaryMatchId || null, matchedVerification: request.matchedVerification || null,
    satisfaction: request.satisfaction || null, coverage: request.coverage || null,
    driftFindingIds: (findings || []).filter((finding) => (finding.raw?.requestIds || []).includes(request.id) || finding.raw?.requestId === request.id).map((finding) => finding.id),
  }));
  const coverage = [];
  for (const product of products || []) {
    for (const platform of product.platforms || []) {
      const latest = matrix.filter((row) => row.productKey === product.key && row.platform === platform && !row.scopeDefect)
        .sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')))[0] || null;
      let status = 'unverified';
      if (latest && latest.result === 'passed') status = latest.staleForHead === true ? 'stale' : 'verified';
      else if (latest && ['failed', 'partial'].includes(latest.result)) status = 'failed';
      coverage.push({
        productKey: product.key, productName: product.name, platform, status,
        latestVerificationId: latest?.id || null, revision: latest?.revision || null, branch: latest?.branch || null,
        treeSha: latest?.treeSha || null, occurredAt: latest?.occurredAt || null, sourceUrl: latest?.sourceUrl || null,
        staleForHead: latest?.staleForHead ?? null, limitations: latest?.limitations || [],
      });
    }
  }
  return { matrix, requests: requestView, coverage };
}

function buildReleaseView(products, gateItems, release, verificationMatrix, findings, verificationRequests) {
  return (products || []).map((product) => {
    const blockers = gateItems.filter((gate) => gate.productKey === product.key && gate.gateType === 'release_blocker');
    const knownDefects = gateItems.filter((gate) => gate.productKey === product.key && gate.gateType === 'known_defect');
    const requirements = gateItems.filter((gate) => gate.productKey === product.key && gate.gateType === 'forge_requirement');
    const allGates = [...blockers, ...knownDefects, ...requirements];
    const annotate = (gate) => ({
      ...gate,
      driftFindingIds: findings.filter((finding) => (finding.raw?.gateIds || []).includes(gate.id) || finding.raw?.gateId === gate.id).map((finding) => finding.id),
      matchedVerification: verificationRequests.find((request) => request.id === `readiness:verification:${gate.id}` || request.requirementId === gate.id)?.matchedVerification || null,
    });
    const manualWork = allGates.filter((gate) => gate.status !== 'passed' && gate.status !== 'resolved' && gate.status !== 'closed' &&
      /(?:interactive|physical|hardware|manual|desktop|wasapi|listening|display scaling|gpu|notes traversal)/i.test(`${gate.title} ${gate.requiredVerification || ''} ${gate.impact || ''}`));
    const relatedVerifications = verificationMatrix.filter((row) => row.productKey === product.key);
    const latestWindows = relatedVerifications.find((row) => row.platform === 'windows' && row.result === 'passed') || null;
    const latestLinux = relatedVerifications.find((row) => row.platform === 'linux' && row.result === 'passed') || null;
    const openBlockerCount = allGates.filter((gate) => !['passed', 'closed', 'done', 'resolved', 'explicitly_deferred'].includes(gate.status)).length;
    const passedCount = allGates.filter((gate) => ['passed', 'closed', 'done', 'resolved'].includes(gate.status)).length;
    return {
      key: product.key, name: product.name, kind: product.kind, independent: product.independent === true,
      version: product.version || release?.version || null, baselineVersion: product.baselineVersion || null,
      baselineRevision: product.baselineRevision || null,
      candidateRevision: product.candidateRevision || release?.candidateSourceRevision || null,
      candidateTree: product.candidateTree || release?.candidateTree || null,
      intendedFrontend: product.intendedFrontend || release?.intendedFrontend || null,
      readinessStatus: product.readinessStatus || release?.status || 'unknown',
      releaseDependency: product.releaseDependency ?? (product.independent ? false : true),
      independenceNote: product.independent
        ? 'Forge VST3 is an independent product sharing Forge technology with RizzDAW. Its readiness is reported separately and is not a RizzDAW 0.9.1 release dependency unless explicitly selected.'
        : null,
      docUrl: product.docUrl || release?.docUrl || null,
      generatedAt: product.generatedAt || release?.generatedAt || null,
      candidateSelected: Boolean(product.candidateRevision || release?.candidateSourceRevision),
      blockers: blockers.map(annotate), knownDefects: knownDefects.map(annotate), requirements: requirements.map(annotate),
      manualWork: manualWork.map(annotate),
      artifacts: product.artifacts || [],
      deferredFeatures: product.deferredFeatures || [],
      sourceInputs: product.sourceInputs || [],
      counts: { blockers: blockers.length, knownDefects: knownDefects.length, requirements: requirements.length, openGates: openBlockerCount, passedGates: passedCount },
      latestVerification: { windows: latestWindows || null, linux: latestLinux || null },
      driftFindingIds: findings.filter((finding) => finding.productKey === product.key && finding.state !== 'resolved').map((finding) => finding.id),
    };
  });
}

function buildGraph({ roles, tempWorkers, products, releases, pulls, workItems, handoffs, ownership, findings, gateItems, sharedSurfaces, verificationRequests }) {
  const nodes = [];
  const edges = [];
  const seen = new Set();
  const addNode = (node) => { if (seen.has(node.id)) return; seen.add(node.id); nodes.push(node); };
  const addEdge = (from, to, type, label = null) => { if (from && to && seen.has(from) && seen.has(to)) edges.push({ from, to, type, label }); };
  const roleKeys = new Set();
  for (const role of roles || []) {
    roleKeys.add(role.key);
    addNode({
      id: `role:${role.key}`, type: role.kind === 'human' ? 'owner' : role.kind === 'advisory' ? 'advisory' : 'agent',
      group: role.kind === 'persistent' ? 'Persistent agents' : role.kind === 'human' ? 'Human owner' : 'Advisory',
      label: role.name, sublabel: role.environment, roleKey: role.key, kind: role.kind,
      status: role.currentObservedTask?.state || (role.lastObservedActivity ? 'observed activity' : 'no GitHub activity observed'),
      observedAt: role.lastObservedActivity?.at || null, meta: { branch: role.branch, revision: role.revision, confidence: role.attribution?.latestActivityConfidence },
    });
  }
  for (const worker of tempWorkers || []) {
    addNode({
      id: `temp:${worker.id}`, type: 'worker', group: 'Temporary workers', label: worker.name,
      sublabel: worker.status, ownerRoleKey: worker.ownerRoleKey || 'linux-coordinator',
      status: worker.status, meta: { assignments: worker.assignments?.length || 0, handoff: worker.handoff || worker.lastAssignment || null },
    });
  }
  for (const product of products || []) {
    addNode({
      id: `product:${product.key}`, type: 'product', group: 'Products', label: product.name,
      sublabel: product.independent ? 'independent product' : `v${product.version || '?'}`,
      productKey: product.key, status: product.readinessStatus || 'unknown',
      meta: { version: product.version, baselineVersion: product.baselineVersion, independent: product.independent === true },
    });
  }
  for (const surface of sharedSurfaces || []) {
    addNode({
      id: `shared:${surface.key}`, type: 'shared', group: 'Shared technology', label: surface.name,
      sublabel: (surface.consumers || []).join(' ↔ '), status: 'shared interface contract',
      meta: { consumers: surface.consumers || [], paths: surface.paths || [] },
    });
    for (const productKey of surface.relatedProducts || [surface.product]) addEdge(`product:${productKey}`, `shared:${surface.key}`, 'uses', 'shares technology');
  }
  for (const owner of ownership || []) {
    if (!owner.roleKey || !roleKeys.has(owner.roleKey)) continue;
    const id = `component:${owner.id}`;
    addNode({
      id, type: 'component', group: 'Ownership boundaries', label: owner.component,
      sublabel: owner.roleKey, roleKey: owner.roleKey, status: owner.transferStatus || 'active',
      meta: { paths: owner.paths || [], scope: owner.scope || null, sourceUrl: owner.sourceUrl || null },
    });
    addEdge(`role:${owner.roleKey}`, id, 'owns', 'accountable writer');
  }
  for (const pull of (pulls || []).filter((item) => item.state === 'open' && !item.merged)) {
    const id = `pull:${pull.number}`;
    addNode({
      id, type: 'pull_request', group: 'Open pull requests', label: `PR #${pull.number}`, sublabel: pull.title,
      roleKey: pull.ownerRoleKey || null, status: pull.draft ? 'draft' : 'open', productKey: (pull.files || []).some((file) => /plugins\/forge|rizz-vm\/src\/forge|crates\/rizz-ui\/.*\/forge/.test(file.path || file.filename || '')) ? 'forge-vst3' : 'rizzdaw-desktop',
      meta: { branch: pull.headRef, revision: pull.headSha, updatedAt: pull.updatedAt, files: (pull.files || []).map((file) => file.path || file.filename).slice(0, 30), attribution: pull.attribution?.confidence || null },
    });
    if (pull.ownerRoleKey && roleKeys.has(pull.ownerRoleKey)) addEdge(`role:${pull.ownerRoleKey}`, id, 'works_on', 'owns pull request');
  }
  const includedWork = (workItems || []).filter((item) => ['active', 'review', 'blocked'].includes(item.state)).slice(0, 36);
  for (const item of includedWork) {
    const id = `work:${item.id}`;
    addNode({
      id, type: 'work_item', group: 'Active work packages', label: `${item.cardId || item.id}`,
      sublabel: item.title, status: item.state, productKey: item.productKey, roleKey: item.ownerRoleKey,
      meta: { milestone: item.milestone, builder: item.builder, taskId: item.taskId, requires: item.requires || [], owns: item.owns || [] },
    });
    if (item.ownerRoleKey && roleKeys.has(item.ownerRoleKey)) addEdge(`role:${item.ownerRoleKey}`, id, 'coordinates', item.builder || 'worker dispatch');
    if (item.milestone) {
      const mid = `milestone:${item.milestone}`;
      addNode({ id: mid, type: 'milestone', group: 'Milestones', label: item.milestone, sublabel: item.milestone, productKey: 'rizzdaw-desktop' });
      addEdge(mid, id, 'contains', 'includes');
    }
  }
  for (const item of includedWork) {
    for (const requirement of item.requires || []) {
      if (seen.has(`work:card:${requirement}`)) addEdge(`work:card:${requirement}`, `work:${item.id}`, 'depends_on', 'prerequisite');
    }
  }
  for (const handoff of handoffs || []) {
    if (handoff.fromRoleKey && handoff.toRoleKey && roleKeys.has(handoff.fromRoleKey) && roleKeys.has(handoff.toRoleKey)) {
      addEdge(`role:${handoff.fromRoleKey}`, `role:${handoff.toRoleKey}`, 'handoff', handoff.status);
    }
  }
  for (const worker of tempWorkers || []) {
    if (worker.ownerRoleKey && roleKeys.has(worker.ownerRoleKey)) addEdge(`role:${worker.ownerRoleKey}`, `temp:${worker.id}`, 'dispatches', 'owns review/handoff');
  }
  // Structural coordination relationships (observed from role responsibilities / configuration).
  if (roleKeys.has('windows-integrator') && roleKeys.has('windows-verification')) addEdge('role:windows-integrator', 'role:windows-verification', 'delegates', 'routine MSVC queue; physical checks retained');
  if (roleKeys.has('release-engineering') && roleKeys.has('windows-verification')) addEdge('role:release-engineering', 'role:windows-verification', 'delegates', 'Windows execution');
  if (roleKeys.has('linux-coordinator') && roleKeys.has('windows-verification')) addEdge('role:linux-coordinator', 'role:windows-verification', 'requests', 'verification queue');
  if (roleKeys.has('forge-plugin') && roleKeys.has('forge-shared-interface')) {
    addEdge('role:forge-plugin', 'shared:forge-shared', 'consumes', 'VST3 consumer');
    addEdge('role:forge-shared-interface', 'shared:forge-shared', 'owns', 'shared editor controls');
  }
  if (roleKeys.has('linux-coordinator')) addEdge('role:linux-coordinator', 'shared:forge-shared', 'coordinates', 'shared runtime review');
  if (roleKeys.has('windows-integrator')) addEdge('role:windows-integrator', 'shared:forge-shared', 'consumes', 'native Rune consumer');
  for (const gate of (gateItems || []).filter((item) => !['passed', 'closed', 'done', 'resolved', 'explicitly_deferred'].includes(item.status)).slice(0, 12)) {
    const id = `gate:${gate.id}`;
    addNode({
      id, type: 'release_gate', group: 'Release gates & blockers', label: gate.id,
      sublabel: gate.title, status: gate.status, productKey: gate.productKey, roleKey: gate.ownerRoleKey,
      meta: { gateType: gate.gateType, impact: gate.impact || null },
    });
    if (gate.productKey) addEdge(`product:${gate.productKey}`, id, 'blocked_by', gate.status);
    if (gate.ownerRoleKey && roleKeys.has(gate.ownerRoleKey)) addEdge(`role:${gate.ownerRoleKey}`, id, 'responsible', 'accountable owner');
  }
  for (const finding of (findings || []).filter((item) => item.state !== 'resolved').slice(0, 24)) {
    const id = `finding:${finding.id}`;
    addNode({ id, type: 'finding', group: 'Drift findings', label: finding.category, sublabel: finding.title, status: finding.state, severity: finding.severity, productKey: finding.productKey, roleKey: finding.responsibleRoleKey, meta: { findingId: finding.id } });
    if (finding.responsibleRoleKey && roleKeys.has(finding.responsibleRoleKey)) addEdge(`role:${finding.responsibleRoleKey}`, id, 'drift', finding.category);
    if (finding.productKey && seen.has(`product:${finding.productKey}`)) addEdge(id, `product:${finding.productKey}`, 'affects', finding.severity);
  }
  return { nodes, edges };
}

export async function buildDashboard(client, w, p, { actor = null, now = Date.now() } = {}) {
  const config = await loadConfig(client, w, p);
  if (!config) return { configured: false, generatedAt: new Date(now).toISOString(), overview: null };
  const repositories = await listRepositories(client, w, p);
  const repo = repositories[0] || null;
  const [entities, findings, findingEvents, timeline, corrections] = await Promise.all([
    loadEntities(client, w, p), loadFindings(client, w, p), loadFindingEvents(client, w, p), loadTimeline(client, w, p, 1200), listIdentityCorrections(client, w, p),
  ]);
  const sourcesRaw = repo ? (await client.query('SELECT * FROM ops_sync_state WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY source_key', [w, p, repo.id])).rows.map((row) => ({
    sourceKey: row.source_key, sourceType: row.source_type, status: row.status, lastAttemptAt: row.last_attempt_at,
    lastSuccessAt: row.last_success_at, errorCode: row.error_code, itemsSeen: row.items_seen, details: row.details || {},
  })) : [];
  const syncRuns = repo ? (await client.query('SELECT * FROM ops_sync_runs WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY started_at DESC LIMIT 12', [w, p, repo.id])).rows.map((row) => ({
    id: String(row.id), trigger: row.trigger, mode: row.mode, status: row.status, startedAt: row.started_at,
    finishedAt: row.finished_at, summary: row.summary || {},
  })) : [];
  const rawCounts = {};
  for (const table of ['ops_records', 'ops_documents', 'ops_comments', 'ops_pull_requests', 'ops_commits', 'ops_branches', 'ops_events']) {
    const { rows } = await client.query(`SELECT count(*)::int AS count FROM ${table} WHERE w=$1 AND p=$2${table === 'ops_records' ? '' : ''}`, [w, p]);
    rawCounts[table] = rows[0].count;
  }
  const freshness = sourceFreshness(config, sourcesRaw, now);
  const historyByFinding = new Map();
  for (const event of findingEvents) {
    if (!historyByFinding.has(event.findingId)) historyByFinding.set(event.findingId, []);
    historyByFinding.get(event.findingId).push(event);
  }
  const findingsView = findings.map((finding) => ({
    ...finding, history: (historyByFinding.get(finding.id) || []).slice(0, 12),
    productName: (entities.product || []).find((product) => product.key === finding.productKey)?.name || finding.productKey || null,
    responsibleRoleName: (entities.role || []).find((role) => role.key === finding.responsibleRoleKey)?.name || finding.responsibleRoleKey || null,
  }));
  const roles = entities.role || [];
  const roleByKey = new Map(roles.map((role) => [role.key, role]));
  const identityLinks = entities.identity_link || [];
  const agents = roles.map((role) => ({
    ...role,
    identityLinks: identityLinks.filter((link) => link.roleKey === role.key),
    observations: timeline.filter((event) => event.roleKey === role.key).slice(0, 8),
    currentTaskFindingIds: findings.filter((finding) => finding.responsibleRoleKey === role.key && finding.state !== 'resolved').map((finding) => finding.id),
  }));
  const products = entities.product || [];
  const gateItems = entities.release_blocker || [];
  const verifications = entities.verification || [];
  const verificationRequests = entities.verification_request || [];
  const release = (entities.release || [])[0] || null;
  const pullEntities = [];
  // Rebuild open pull request entities from persisted details; timeline payloads carry summary fields.
  const pullRows = repo ? (await client.query('SELECT * FROM ops_pull_requests WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY number', [w, p, repo.id])).rows : [];
  for (const row of pullRows) {
    pullEntities.push({
      number: row.number, title: row.title, state: row.state, draft: row.draft, merged: row.merged,
      headRef: row.head_ref, headSha: row.head_sha, baseRef: row.base_ref, updatedAt: row.updated_at,
      htmlUrl: row.html_url, files: row.files || [], commits: row.commits || [],
    });
  }
  const branches = repo ? (await client.query('SELECT name, head_sha, protected FROM ops_branches WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY name', [w, p, repo.id])).rows.map((row) => ({ name: row.name, headSha: row.head_sha, protected: row.protected })) : [];
  const verificationView = buildVerificationView(verifications, verificationRequests, products, branches, findingsView);
  const releases = buildReleaseView(products, gateItems, release, verificationView.matrix, findingsView, verificationRequests);
  const workItems = entities.work_item || [];
  const milestones = entities.milestone || [];
  const decisions = entities.decision || [];
  const pendingOwnerDecisions = decisions.filter((decision) => decision.status === 'requested' || decision.kind === 'owner_decision_request');
  const handoffs = entities.handoff || [];
  const ownership = entities.ownership || [];
  const findingsCounts = findingSummary(findingsView);
  const verificationBacklog = verificationRequests.filter((request) => !request.isClaim && !['completed', 'failed', 'passed', 'deferred'].includes(request.status) && !request.matchedVerificationId);
  const acceptedWork = workItems.filter((item) => item.state === 'accepted');
  const activeWork = workItems.filter((item) => ['active', 'review', 'blocked'].includes(item.state));
  const lastSync = repo?.lastSyncedAt || latestBy(sourcesRaw, (source) => source.lastSuccessAt)?.lastSuccessAt || null;
  const lastTimelineAt = timeline[0]?.occurredAt || null;
  const overview = {
    projectState: 'shadow-observed (read-only observation; no RizzDAW authority)',
    observedAt: new Date(now).toISOString(),
    repository: repo,
    repositoryCount: repositories.length,
    counts: {
      persistentAgents: roles.filter((role) => role.kind === 'persistent').length,
      temporaryWorkers: (entities.temp_worker || []).length,
      activeAssignments: (entities.assignment || []).length,
      workPackagesTotal: workItems.length,
      workPackagesAccepted: acceptedWork.length,
      workPackagesInReview: workItems.filter((item) => item.state === 'review').length,
      workPackagesActive: workItems.filter((item) => item.state === 'active').length,
      workPackagesBlocked: workItems.filter((item) => item.state === 'blocked').length,
      verificationRecords: verifications.length,
      verificationBacklog: verificationBacklog.length,
      outstandingBlockers: gateItems.filter((gate) => ['release_blocker', 'known_defect'].includes(gate.gateType) && !['passed', 'closed', 'done', 'resolved', 'explicitly_deferred'].includes(gate.status)).length,
      pendingOwnerDecisions: pendingOwnerDecisions.length,
      unresolvedFindings: findingsCounts.unresolved,
      openFindings: findingsCounts.open,
      acknowledgedFindings: findingsCounts.acknowledged,
      dismissedFindings: findingsCounts.dismissed,
      resolvedFindings: findingsCounts.resolved,
      timelineEvents: timeline.length,
    },
    findings: findingsCounts,
    dataCompleteness: {
      visibilityHealthy: freshness.evaluation.visibilityHealthy,
      requiredSources: freshness.rows.filter((row) => row.required).length,
      healthyRequiredSources: freshness.rows.filter((row) => row.required && row.healthy).length,
      problemSources: freshness.evaluation.problems.map((problem) => ({ name: problem.name, problem: problem.problem, detail: problem.detail || problem.errorCode || null })),
      rawCounts,
    },
    lastSuccessfulSyncAt: lastSync,
    lastSuccessfulSyncAgeSeconds: ageSeconds(lastSync, now),
    lastFullSyncAt: repo?.lastFullSyncAt || null,
    syncRuns,
    recentChanges: timeline.slice(0, 16),
    rawCounts,
  };
  const trust = {
    visibilityHealthy: freshness.evaluation.visibilityHealthy,
    status: freshness.evaluation.visibilityHealthy ? 'fresh' : 'incomplete',
    headline: freshness.evaluation.visibilityHealthy
      ? 'All required observation sources are fresh and complete.'
      : 'Evidence collection is incomplete or stale — the project must not be treated as healthy or settled.',
    freshnessMinutes: config.freshnessMinutes || 30,
    lastSuccessfulSyncAt: lastSync,
    lastSuccessfulSyncAgeSeconds: ageSeconds(lastSync, now),
    lastFullSyncAt: repo?.lastFullSyncAt || null,
    sources: freshness.rows,
    problems: freshness.evaluation.problems.map((problem) => ({ name: problem.name, problem: problem.problem, required: problem.required, detail: problem.detail || problem.errorCode || null })),
    completeness: overview.dataCompleteness,
    disclaimers: [
      'Observed GitHub activity records artifacts (comments, commits, checks, documents); it does not prove an agent is currently running or live.',
      'Absence of GitHub activity does not prove an agent has stopped working.',
      'Observed assignments, blockers and verification states are shadow records and never grant execution authorization.',
      'RizzDAW and Forge VST3 are reported separately with independent readiness; no combined completion percentage is computed.',
    ],
  };
  const agentView = {
    persistent: agents.filter((role) => role.kind === 'persistent'),
    humanOwner: agents.find((role) => role.kind === 'human') || null,
    advisory: agents.filter((role) => role.kind === 'advisory'),
    temporaryWorkers: entities.temp_worker || [],
    identityCorrections: corrections,
    ambiguousRecords: entities.ambiguity || [],
  };
  const graph = buildGraph({
    roles: agents.filter((role) => role.kind !== 'temporary'), tempWorkers: entities.temp_worker || [],
    products, releases, pulls: pullEntities, workItems, handoffs, ownership, findings: findingsView, gateItems,
    sharedSurfaces: config.sharedSurfaces || [], verificationRequests,
  });
  return {
    configured: true,
    generatedAt: new Date(now).toISOString(),
    projectId: p,
    actor: actor ? { actorId: actor.actorId || null, role: actor.role || null, actorType: actor.actorType || null } : null,
    config: {
      projectKey: config.projectKey, displayName: config.displayName, description: config.description || null,
      freshnessMinutes: config.freshnessMinutes, stallHours: config.stallHours,
      repositories: config.repositories.map((item) => ({ owner: item.owner, name: item.name, alias: item.alias, htmlUrl: `https://github.com/${item.owner}/${item.name}` })),
      sharedSurfaces: config.sharedSurfaces || [],
    },
    trust,
    overview,
    agents: agentView,
    timeline: timeline.map((event) => ({
      id: event.eventKey, at: event.occurredAt, observedAt: event.observedAt, kind: event.kind,
      title: event.title, summary: event.summary, roleKey: event.roleKey,
      roleName: roleByKey.get(event.roleKey)?.name || event.roleKey || null,
      actorLogin: event.actorLogin, sourceType: event.sourceType, sourceUrl: event.sourceUrl,
      revision: event.revision, payload: event.payload,
    })),
    verifications: verificationView,
    drift: {
      findings: findingsView, counts: findingsCounts,
      lastReconciledAt: findingsView[0]?.lastReconciledAt || null,
      categories: ['D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10', 'D11', 'D12', 'D13', 'D14'],
    },
    releases: { release: release ? { version: release.version, generatedAt: release.generatedAt, docUrl: release.docUrl, status: release.status, candidateSourceRevision: release.candidateSourceRevision, candidateTree: release.candidateTree, intendedFrontend: release.intendedFrontend, noRcSelected: release.noRcSelected, baselineVersion: release.baselineVersion, baselineRevision: release.baselineRevision } : null, products: releases },
    graph,
    decisions: { pending: pendingOwnerDecisions, all: decisions },
    milestones,
    workItems,
    ownership,
    handoffs,
    pins: entities.pin || [],
    documents: entities.document || [],
    reporting: { defects: entities.reporting_defect || [], resolutions: entities.reporting_resolution || [] },
    gates: entities.gate_meta || [],
    branches: branches.map((branch) => ({ name: branch.name, headSha: branch.headSha, protected: branch.protected })),
    rawEvidenceCounts: rawCounts,
  };
}
