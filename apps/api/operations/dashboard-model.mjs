// Pure, deterministic projections for the owner-facing operations dashboard.
// No I/O, no mutation: callers pass persisted shadow entities/findings and get
// documented / latest-observed / reconciled interpretations plus lazy tab data.

const OPEN_GATE_EXCLUDED = new Set(['passed', 'closed', 'done', 'resolved', 'explicitly_deferred']);
const SEVERITY_ORDER = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
const APPLICATION_LABEL = {
  current_candidate: 'current candidate',
  historical_not_current_candidate: 'historical pass — not current candidate',
  pre_candidate_evidence: 'pre-candidate evidence',
  independent_product_evidence: 'independent product evidence',
  observed_product_evidence: 'observed product evidence',
};

export function isoLike(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function ageSeconds(isoValue, now) {
  const ms = isoValue ? Date.parse(isoValue) : NaN;
  return Number.isFinite(ms) ? Math.max(0, Math.round((now - ms) / 1000)) : null;
}

export function compactFinding(finding, meta = {}) {
  const evidence = Array.isArray(finding.evidence) ? finding.evidence : [];
  return {
    id: finding.id, category: finding.category, severity: finding.severity, state: finding.state,
    title: finding.title, summary: finding.summary, productKey: finding.productKey || null,
    responsibleRoleKey: finding.responsibleRoleKey || null, confidence: finding.confidence || null,
    humanIntervention: finding.humanIntervention === true,
    suggestedResolution: finding.suggestedResolution || null, closureCondition: finding.closureCondition || null,
    firstObservedAt: finding.firstObservedAt || null, lastReconciledAt: finding.lastReconciledAt || null,
    stateReason: finding.stateReason || null, resolvedAt: finding.resolvedAt || null,
    subjectKey: finding.subjectKey || null, occurrenceCount: finding.occurrenceCount || 1,
    evidenceCount: evidence.length,
    evidencePreview: evidence.slice(0, 2).map((item) => ({ label: item.label || item.type || 'evidence', url: item.url || null, sourceType: item.sourceType || null, sourceId: item.sourceId || null })),
    revisions: Array.isArray(finding.revisions) ? finding.revisions.slice(0, 6) : [],
    incidentKey: meta.incidentKey || null, incidentTitle: meta.incidentTitle || null,
  };
}

export function findingSummary(findings) {
  const counts = { open: 0, acknowledged: 0, dismissed: 0, resolved: 0, unresolved: 0, byCategory: {}, bySeverity: {} };
  for (const finding of findings || []) {
    counts[finding.state] = (counts[finding.state] || 0) + 1;
    if (finding.state !== 'resolved') {
      counts.unresolved += 1;
      counts.byCategory[finding.category] = (counts.byCategory[finding.category] || 0) + 1;
      counts.bySeverity[finding.severity] = (counts.bySeverity[finding.severity] || 0) + 1;
    }
  }
  return counts;
}

export function candidateBasics(entities) {
  const products = entities.product || [];
  const desktopProduct = products.find((product) => product.independent !== true) || products[0] || null;
  const release = (entities.release || [])[0] || null;
  const candidates = (entities.candidate_declaration || []).slice().sort((a, b) => String(b.declaredAt || '').localeCompare(String(a.declaredAt || '')));
  const respinUpdates = (entities.respin_update || []).slice().sort((a, b) => String(b.reportedAt || '').localeCompare(String(a.reportedAt || '')));
  const latestCandidate = candidates[0] || null;
  const latestRespin = respinUpdates[0] || null;
  const manifest = {
    candidateRevision: desktopProduct?.candidateRevision || release?.candidateSourceRevision || null,
    candidateTree: desktopProduct?.candidateTree || release?.candidateTree || null,
    frontend: desktopProduct?.intendedFrontend || release?.intendedFrontend || null,
    generatedAt: desktopProduct?.generatedAt || release?.generatedAt || null,
    status: desktopProduct?.readinessStatus || release?.status || null,
    version: desktopProduct?.version || release?.version || null,
    docUrl: desktopProduct?.docUrl || release?.docUrl || null,
    noRcSelected: !(!release?.candidateSourceRevision && !desktopProduct?.candidateRevision) && release?.noRcSelected === true ? false : (!release?.candidateSourceRevision && !desktopProduct?.candidateRevision && release?.noRcSelected === true),
  };
  const observed = latestCandidate ? {
    revision: latestCandidate.revision || null,
    tree: latestCandidate.tree || null,
    branch: latestCandidate.branch || null,
    version: latestCandidate.version || manifest.version || null,
    frontend: latestCandidate.frontend || null,
    versionBumped: latestCandidate.versionBumped === true,
    declaredAt: latestCandidate.declaredAt || null,
    declaredByRoleKey: latestCandidate.declaredByRoleKey || null,
    confidence: latestCandidate.confidence || null,
    sourceUrl: latestCandidate.sourceUrl || null,
    commentId: latestCandidate.commentId || null,
    title: latestCandidate.title || null,
    includedRevisions: latestCandidate.includedRevisions || [],
    deferred: latestCandidate.deferred || [],
    declarationCount: candidates.length,
  } : null;
  const effective = observed?.revision ? { ...observed, source: 'candidate_declaration' } : null;
  return {
    products, desktopProduct, release, candidates, respinUpdates, latestCandidate, latestRespin, manifest, observed, effective,
    forgeProduct: products.find((product) => product.independent === true) || null,
    packagingReviews: entities.packaging_review || [],
    candidateGateFindings: entities.candidate_gate_finding || [],
    integrationGaps: entities.integration_gap || [],
  };
}

function normalizeText(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function frontendConflict(documented, observed) {
  if (!observed) return null;
  const doc = normalizeText(documented);
  const obs = normalizeText(observed);
  if (!obs) return null;
  if (!doc) return { documented: documented || null, observed, reason: 'missing' };
  // Narrative phrases such as "Pending ... X is a candidate input but no
  // release frontend is selected" mention a candidate without selecting it. Ignore
  // unrelated later phrases such as "legacy binary ... pending final acceptance".
  const selectionPending = /^pending\b/.test(doc) ||
    /\b(?:frontend|interface)\b[^.]{0,60}\b(?:pending|undecided|unselected|not selected)\b/.test(doc) ||
    /\b(?:pending|undecided|unselected|not selected)\b[^.]{0,50}\b(?:frontend|interface)\b/.test(doc) ||
    /\bno (?:release )?frontend (?:is )?(?:selected|chosen)\b/.test(doc);
  if (selectionPending) return { documented, observed, reason: 'pending' };
  if (doc === obs || doc.includes(obs)) return null;
  return { documented, observed, reason: 'different' };
}

export function isFullCandidateVerification(row, { requiredPlatform = null, fullGatePatterns = null } = {}) {
  if (!row || row.result !== 'passed' || row.isDocOnly || row.preCandidate) return false;
  if (requiredPlatform && row.platform !== requiredPlatform) return false;
  const title = String(row.title || '');
  if (/focused|partial|pre-candidate|addendum/i.test(title)) return false;
  const excerpt = String(row.excerpt || '');
  if (/held pending respin|held pending|not run|unexecuted/i.test(excerpt)) return false;
  const haystack = `${title} ${row.scope || ''} ${(row.commands || []).join(' ')} ${excerpt}`;
  if (Array.isArray(fullGatePatterns) && fullGatePatterns.length) {
    return fullGatePatterns.some((pattern) => { try { return new RegExp(pattern, 'i').test(haystack); } catch { return false; } });
  }
  return /(?:full (?:native )?(?:windows |release |repository |workspace )?gate|full workspace|full [`]?[^`\n]*check[^`\n]*[`]?|exact[- ]candidate (?:full )?gate|candidate core[- ]gate)/i.test(haystack);
}

export function buildVerificationData({ verifications, requests, products, branches, findings, candidate, now }) {
  const branchByName = new Map((branches || []).map((branch) => [branch.name, branch]));
  const findingList = findings || [];
  const current = candidate?.effective || null;
  const productList = products || [];
  const primaryProduct = productList.find((product) => product.independent !== true) || productList[0] || null;
  const primaryKey = primaryProduct?.key || null;
  const independentKeys = new Set(productList.filter((product) => product.independent === true).map((product) => product.key));
  const targetPlatform = primaryProduct?.primaryPlatform || primaryProduct?.platforms?.[0] || null;
  const matrix = (verifications || []).map((verification) => {
    const branch = verification.branch && branchByName.has(verification.branch) ? branchByName.get(verification.branch) : null;
    let staleForHead = null;
    if (branch && verification.primaryRevision) {
      if (branch.headSha === verification.primaryRevision) staleForHead = false;
      else if (verification.mergeParents?.includes(branch.headSha) || verification.treeSha === branch.headSha) staleForHead = false;
      else staleForHead = true;
    }
    const revision = verification.primaryRevision || verification.sourceRevision || null;
    const treeSha = verification.treeSha || null;
    const productKey = verification.productKey || null;
    const coversCurrentCandidate = Boolean(current && (!primaryKey || productKey === primaryKey) && (
      (revision && current.revision && revision === current.revision) ||
      (treeSha && current.tree && treeSha === current.tree) ||
      (current.revision && (verification.mergeParents || []).includes(current.revision))
    ));
    let applicability = 'observed_product_evidence';
    if (coversCurrentCandidate) applicability = 'current_candidate';
    else if (independentKeys.has(productKey)) applicability = 'independent_product_evidence';
    else if (verification.preCandidate === true) applicability = 'pre_candidate_evidence';
    else if (current) applicability = 'historical_not_current_candidate';
    const requestIds = (requests || []).filter((request) => request.matchedVerificationIds?.includes(verification.id) || request.primaryMatchId === verification.id).map((request) => request.id);
    return {
      id: verification.id, title: verification.title, productKey,
      verificationRoleKey: verification.verificationRoleKey || verification.roleKey || null,
      roleKey: verification.roleKey || null, platform: verification.platform || 'unspecified',
      result: verification.result || 'unknown', counts: verification.counts || null,
      revision, treeSha, branch: verification.branch || null,
      mergeParents: verification.mergeParents || [], integrationCommit: verification.integrationCommit || null,
      occurredAt: verification.occurredAt || null, sourceUrl: verification.source?.url || null,
      sourceType: verification.source?.type || null, scope: verification.scope || null,
      limitations: verification.limitations || [], commands: (verification.commands || []).slice(0, 8),
      artifacts: (verification.artifacts || []).slice(0, 6), os: verification.os || null,
      hardware: verification.hardware || null, toolchain: verification.toolchain || null,
      confidence: verification.confidence || 'strongly_inferred',
      attribution: verification.attribution ? { confidence: verification.attribution.confidence, rationale: verification.attribution.rationale } : null,
      failureClassifications: verification.failureClassifications || [],
      preCandidate: verification.preCandidate === true,
      isDocOnly: verification.isDocOnly === true,
      releaseCandidateVerification: verification.releaseCandidateVerification === true,
      staleForHead, scopeDefect: verification.scopeDefect === true,
      coversCurrentCandidate, applicability, applicabilityLabel: APPLICATION_LABEL[applicability] || applicability,
      isHistoricalForCandidate: Boolean(current && !coversCurrentCandidate && !independentKeys.has(productKey)),
      requestIds,
      driftFindingIds: findingList.filter((finding) => finding.raw?.matchedVerification?.id === verification.id || finding.raw?.matchedVerificationId === verification.id).map((finding) => finding.id),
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
    matchedVerificationId: request.primaryMatchId || null,
    matchedVerification: request.matchedVerification ? { id: request.matchedVerification.id, title: request.matchedVerification.title, result: request.matchedVerification.result, occurredAt: request.matchedVerification.occurredAt } : null,
    satisfaction: request.satisfaction || null, coverage: request.coverage || null,
    driftFindingIds: findingList.filter((finding) => (finding.raw?.requestIds || []).includes(request.id) || finding.raw?.requestId === request.id).map((finding) => finding.id),
    coversCurrentCandidate: Boolean(current && request.primaryRevision === current.revision),
  }));

  const coverage = [];
  for (const product of products || []) {
    for (const platform of product.platforms || []) {
      const productRows = matrix.filter((row) => row.productKey === product.key && row.platform === platform && !row.scopeDefect);
      if (current && product.independent !== true) {
        const currentRows = productRows.filter((row) => row.coversCurrentCandidate)
          .sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')));
        const latestCurrent = currentRows[0] || null;
        const historical = productRows.filter((row) => !row.coversCurrentCandidate && row.result === 'passed')
          .sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')))[0] || null;
        let status = 'not_verified_current_candidate';
        if (latestCurrent?.result === 'passed') status = 'verified_current_candidate';
        else if (latestCurrent?.result === 'failed') status = 'failed_current_candidate';
        else if (latestCurrent && ['partial', 'blocked'].includes(latestCurrent.result)) status = 'partial_current_candidate';
        coverage.push({
          productKey: product.key, productName: product.name, platform, status,
          currentCandidate: { revision: current.revision, tree: current.tree },
          latestVerificationId: latestCurrent?.id || null,
          latestVerificationResult: latestCurrent?.result || null,
          applicability: latestCurrent ? 'current_candidate' : 'not_verified_current_candidate',
          revision: latestCurrent?.revision || null, branch: latestCurrent?.branch || null,
          treeSha: latestCurrent?.treeSha || null, occurredAt: latestCurrent?.occurredAt || null, sourceUrl: latestCurrent?.sourceUrl || null,
          staleForHead: latestCurrent?.staleForHead ?? null, limitations: latestCurrent?.limitations || [],
          historicalLatestPass: historical ? {
            id: historical.id, title: historical.title, platform: historical.platform, result: historical.result,
            revision: historical.revision, treeSha: historical.treeSha,
            branch: historical.branch, occurredAt: historical.occurredAt, sourceUrl: historical.sourceUrl,
            applicability: historical.applicability, applicabilityLabel: historical.applicabilityLabel,
            note: 'Historical pass at an earlier revision. Not evidence for the currently declared candidate.',
          } : null,
        });
      } else {
        const latest = productRows.sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')))[0] || null;
        let status = 'unverified';
        if (latest && latest.result === 'passed') status = latest.staleForHead === true ? 'stale' : 'verified';
        else if (latest && ['failed', 'partial', 'blocked'].includes(latest.result)) status = 'failed';
        coverage.push({
          productKey: product.key, productName: product.name, platform, status,
          latestVerificationId: latest?.id || null, latestVerificationResult: latest?.result || null,
          applicability: latest?.applicability || 'independent_product_evidence',
          revision: latest?.revision || null, branch: latest?.branch || null,
          treeSha: latest?.treeSha || null, occurredAt: latest?.occurredAt || null, sourceUrl: latest?.sourceUrl || null,
          staleForHead: latest?.staleForHead ?? null, limitations: latest?.limitations || [],
          historicalLatestPass: null,
        });
      }
    }
  }
  const primaryCoverage = coverage.filter((row) => !primaryKey || row.productKey === primaryKey);
  const currentRows = matrix.filter((row) => (!primaryKey || row.productKey === primaryKey) && row.coversCurrentCandidate && !row.scopeDefect && !row.isDocOnly && (!targetPlatform || row.platform === targetPlatform));
  const currentFullGatePasses = currentRows.filter((row) => isFullCandidateVerification(row, { requiredPlatform: targetPlatform }));
  const currentFocusedPasses = currentRows.filter((row) => row.result === 'passed' && !isFullCandidateVerification(row, { requiredPlatform: targetPlatform }));
  const currentFailed = currentRows.some((row) => ['failed', 'partial', 'blocked'].includes(row.result));
  const currentCandidateVerification = {
    candidateRevision: current?.revision || null, candidateTree: current?.tree || null,
    declared: Boolean(current),
    status: !current ? 'no_candidate' : currentFullGatePasses.length ? 'verified' : currentFailed ? 'failed_or_partial' : currentFocusedPasses.length ? 'focused_only' : 'not_verified',
    fullGateVerified: currentFullGatePasses.length > 0,
    fullGatePasses: currentFullGatePasses.slice(0, 4).map((row) => ({ id: row.id, title: row.title, platform: row.platform, revision: row.revision, treeSha: row.treeSha, occurredAt: row.occurredAt, sourceUrl: row.sourceUrl })),
    focusedPasses: currentFocusedPasses.slice(0, 6).map((row) => ({ id: row.id, title: row.title, platform: row.platform, revision: row.revision, treeSha: row.treeSha, occurredAt: row.occurredAt, sourceUrl: row.sourceUrl })),
    platforms: Object.fromEntries([...new Set(primaryCoverage.map((row) => row.platform))].map((platform) => [platform, primaryCoverage.find((row) => row.platform === platform) || null])),
    ...(primaryCoverage.some((row) => row.platform === 'windows') ? { windows: primaryCoverage.find((row) => row.platform === 'windows') || null } : {}),
    ...(primaryCoverage.some((row) => row.platform === 'linux') ? { linux: primaryCoverage.find((row) => row.platform === 'linux') || null } : {}),
    historicalPasses: matrix.filter((row) => (!primaryKey || row.productKey === primaryKey) && row.isHistoricalForCandidate && row.result === 'passed').slice(0, 8)
      .map((row) => ({
        id: row.id, title: row.title, platform: row.platform, result: row.result, revision: row.revision,
        treeSha: row.treeSha, branch: row.branch, occurredAt: row.occurredAt, sourceUrl: row.sourceUrl,
        applicability: row.applicability, applicabilityLabel: row.applicabilityLabel,
      })),
    currentCandidateClaims: requestView.filter((request) => request.coversCurrentCandidate && ['pending', 'claimed', 'in_progress', 'requested', 'unacknowledged'].includes(String(request.status || '').toLowerCase())).slice(0, 8),
  };
  return { matrix, requests: requestView, coverage, currentCandidate: current, currentCandidateVerification };
}

export function incidentMeta(finding) {
  const category = finding.category || 'D??';
  const raw = finding.raw || {};
  const subtype = String(raw.subtype || '');
  if (category === 'D12' && subtype.startsWith('packaging_')) {
    return { key: 'packaging', title: 'Packaging and dependency notice coverage', kind: 'packaging' };
  }
  if (category === 'D12' && (subtype === 'candidate_documentation' || raw.candidateRevision)) {
    return { key: 'candidate-readiness', title: 'Release candidate declaration vs documentation', kind: 'release' };
  }
  if (category === 'D02' && finding.productKey) {
    return { key: `readiness:${finding.productKey}`, title: 'Readiness evidence reconciliation', kind: 'product' };
  }
  if (['D01', 'D02'].includes(category) && /rune|focus|studio|clip-keys|keyboard/i.test(`${finding.title} ${finding.summary}`)) {
    return { key: 'product-readiness', title: 'Product readiness and verification applicability', kind: 'release' };
  }
  if (['D01', 'D02'].includes(category) && /transport/i.test(`${finding.title} ${finding.summary}`)) {
    return { key: 'verification-staleness', title: 'Verification scope and staleness', kind: 'verification' };
  }
  if (['D01', 'D02'].includes(category) && /candidate|manifest|readiness record|release blocker/i.test(finding.title)) {
    return { key: 'candidate-readiness', title: 'Release candidate declaration vs documentation', kind: 'release' };
  }
  if (category === 'D01') return { key: `verification-status:${finding.productKey || 'general'}`, title: 'Verification request status contradictions', kind: 'verification' };
  if (category === 'D02') return { key: `readiness:${finding.productKey || 'general'}`, title: 'Readiness manifest reconciliation', kind: 'release' };
  if (category === 'D04') return { key: `unverified-changes:${finding.productKey || 'general'}`, title: 'Unverified production changes across tracked branches', kind: 'verification' };
  if (category === 'D07') return { key: 'handoffs', title: 'Unacknowledged coordination handoffs', kind: 'coordination' };
  if (category === 'D09') return { key: 'docs-freshness', title: 'Stale development documentation pins', kind: 'docs' };
  if (category === 'D13') return { key: 'stalled-work', title: 'Work with no observed activity', kind: 'coordination' };
  if (category === 'D14') return { key: 'visibility', title: 'Observation visibility failures', kind: 'sync' };
  if (category === 'D06') return { key: 'ownership-gaps', title: 'Unattributed work and orphaned PRs', kind: 'coordination' };
  if (category === 'D10') return { key: 'shared-interface-drift', title: 'Shared interface drift', kind: 'product' };
  return { key: `${category}:${finding.productKey || finding.subjectKey || 'general'}`, title: `${category} finding cluster`, kind: 'drift' };
}

export function groupIncidents(findings, { roleByKey = new Map(), productByKey = new Map() } = {}) {
  const map = new Map();
  for (const finding of findings || []) {
    const meta = incidentMeta(finding);
    if (!map.has(meta.key)) {
      map.set(meta.key, {
        key: meta.key, title: meta.title, kind: meta.kind, findings: [],
        severity: finding.severity || 'low', categories: new Set(), products: new Set(), roles: new Set(),
        counts: { open: 0, acknowledged: 0, dismissed: 0, resolved: 0, unresolved: 0 },
        humanIntervention: false, firstObservedAt: null, lastReconciledAt: null,
      });
    }
    const incident = map.get(meta.key);
    incident.findings.push(finding);
    if ((SEVERITY_ORDER[finding.severity] ?? 9) < (SEVERITY_ORDER[incident.severity] ?? 9)) incident.severity = finding.severity;
    incident.categories.add(finding.category);
    if (finding.productKey) incident.products.add(finding.productKey);
    if (finding.responsibleRoleKey) incident.roles.add(finding.responsibleRoleKey);
    if (finding.state !== 'resolved') {
      incident.counts.unresolved += 1;
      incident.counts[finding.state] = (incident.counts[finding.state] || 0) + 1;
      if (finding.humanIntervention) incident.humanIntervention = true;
    } else {
      incident.counts.resolved += 1;
    }
    if (finding.firstObservedAt && (!incident.firstObservedAt || finding.firstObservedAt < incident.firstObservedAt)) incident.firstObservedAt = finding.firstObservedAt;
    if (finding.lastReconciledAt && (!incident.lastReconciledAt || finding.lastReconciledAt > incident.lastReconciledAt)) incident.lastReconciledAt = finding.lastReconciledAt;
  }
  return [...map.values()].map((incident) => {
    const unresolved = incident.findings.filter((finding) => finding.state !== 'resolved')
      .sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || String(b.lastReconciledAt || '').localeCompare(String(a.lastReconciledAt || '')));
    const lead = unresolved[0] || incident.findings[0];
    const evidence = [];
    const seenUrls = new Set();
    const resolutions = [];
    for (const finding of unresolved) {
      if (finding.suggestedResolution && !resolutions.includes(finding.suggestedResolution)) resolutions.push(finding.suggestedResolution);
      for (const item of finding.evidence || []) {
        if (!item.url || seenUrls.has(item.url)) continue;
        seenUrls.add(item.url);
        evidence.push({ label: item.label || item.type || 'evidence', url: item.url, sourceType: item.sourceType || null, sourceId: item.sourceId || null, excerpt: item.excerpt ? String(item.excerpt).slice(0, 240) : null });
        if (evidence.length >= 6) break;
      }
      if (evidence.length >= 6) break;
    }
    const ruleCounts = {};
    for (const finding of incident.findings) ruleCounts[finding.category] = (ruleCounts[finding.category] || 0) + 1;
    return {
      key: incident.key, title: incident.title, kind: incident.kind, severity: incident.severity,
      state: incident.counts.unresolved > 0 ? 'open' : 'resolved',
      findingCount: incident.findings.length, counts: incident.counts,
      categories: [...incident.categories].sort(), ruleCounts,
      productKeys: [...incident.products], productNames: [...incident.products].map((key) => productByKey.get(key)?.name || key),
      roleKeys: [...incident.roles], roleNames: [...incident.roles].map((key) => roleByKey.get(key)?.name || key),
      humanIntervention: incident.humanIntervention,
      firstObservedAt: incident.firstObservedAt, lastReconciledAt: incident.lastReconciledAt,
      findingIds: unresolved.map((finding) => finding.id).concat(incident.findings.filter((finding) => finding.state === 'resolved').map((finding) => finding.id)),
      unresolvedFindingIds: unresolved.map((finding) => finding.id),
      leadFindingId: lead?.id || null,
      headline: lead?.summary || lead?.title || '',
      action: resolutions.slice(0, 3),
      evidence,
      findings: unresolved.slice(0, 6).map((finding) => compactFinding(finding, { incidentKey: incident.key, incidentTitle: incident.title })),
    };
  }).sort((a, b) => {
    if ((a.counts.unresolved > 0) !== (b.counts.unresolved > 0)) return a.counts.unresolved > 0 ? -1 : 1;
    return (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) || String(b.lastReconciledAt || '').localeCompare(String(a.lastReconciledAt || ''));
  });
}
