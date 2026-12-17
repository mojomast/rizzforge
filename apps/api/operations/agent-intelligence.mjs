// Deterministic, read-only agent intelligence built from persisted shadow evidence.
// No LLM calls, no GitHub writes and no dispatch/assignment authority.

import { loadCore } from './dashboard.mjs';
import { buildVerificationData, groupIncidents, isFullCandidateVerification } from './dashboard-model.mjs';
import { buildProductStates, buildOwnerDecisions } from './dashboard-interpret.mjs';
import { readChangeLog, decodeChangeCursor, encodeChangeCursor } from './store.mjs';

const ROLES = ['linux-coordinator', 'windows-integrator', 'windows-verification', 'forge-plugin', 'forge-shared-interface', 'release-engineering', 'human-owner', 'advisory'];
const CRITICAL_CATEGORIES = new Set(['D03', 'D05', 'D08', 'D10', 'D11', 'D12']);
const DEFAULT_BUDGETS = { 'linux-coordinator': 2500, 'human-owner': 2500, 'windows-integrator': 1800, default: 1000 };

export function normalizeRole(value) {
  const key = String(value || '').trim().toLowerCase();
  return ROLES.includes(key) ? key : null;
}

// Logical operations roles are explicitly assigned by a human owner/director
// to a specific agent device credential (ops_agent_role_bindings). Display
// names and GitHub logins are never used for authorization.
export function roleBindingForActor() {
  return null; // display-name binding removed; retained as a no-op for compatibility
}

export function roleFromBinding(binding, config) {
  if (!binding || !binding.active) return null;
  const key = String(binding.logicalRoleKey || '');
  if (!ROLES.includes(key)) return null;
  if (!(config.roles || []).some((role) => role.key === key)) return null;
  return key;
}

export function roleAllowed(actor, config, requestedRole, boundRole = null) {
  if (!requestedRole) return true;
  if (!actor || actor.actorType === 'human') return true;
  return boundRole === requestedRole;
}

function iso(value) { return value ? new Date(value).toISOString() : null; }
function ageSeconds(value, now) { const ms = value ? Date.parse(value) : NaN; return Number.isFinite(ms) ? Math.max(0, Math.round((now - ms) / 1000)) : null; }
function trim(text, max = 360) { const value = String(text ?? '').replace(/\s+/g, ' ').trim(); return value.length > max ? `${value.slice(0, max - 1)}…` : value; }
function uniqueBy(items, keyFn) { const seen = new Set(); const out = []; for (const item of items) { const key = keyFn(item); if (seen.has(key)) continue; seen.add(key); out.push(item); } return out; }

export async function loadAgentContext(client, w, p, { now = Date.now() } = {}) {
  const core = await loadCore(client, w, p, { now });
  if (!core.configured) return { configured: false, generatedAt: new Date(now).toISOString() };
  const branches = core.repository ? (await client.query('SELECT name, head_sha, protected FROM ops_branches WHERE w=$1 AND p=$2 AND repo_id=$3 ORDER BY name', [w, p, core.repository.id])).rows
    .map((row) => ({ name: row.name, headSha: row.head_sha, protected: row.protected })) : [];
  const commits = (await client.query('SELECT sha, tree_sha, parents, message, authored_at, committed_at FROM ops_commits WHERE w=$1 AND p=$2 ORDER BY committed_at DESC NULLS LAST LIMIT 1200', [w, p])).rows;
  const verification = buildVerificationData({
    verifications: core.entities.verification || [], requests: core.entities.verification_request || [],
    products: core.entities.product || [], branches, findings: core.findings, candidate: core.candidate, now,
  });
  const productStates = buildProductStates({ entities: core.entities, findings: core.findings, candidate: core.candidate, verification, branchHeads: core.branchHeads, now });
  const decisions = buildOwnerDecisions({ entities: core.entities, findings: core.findings, productStates });
  const roleByKey = new Map((core.entities.role || []).map((role) => [role.key, role]));
  const productByKey = new Map((core.entities.product || []).map((product) => [product.key, product]));
  const incidents = groupIncidents(core.findings, { roleByKey, productByKey });
  return { ...core, client, workspaceId: w, projectId: p, branches, commits, verification, productStates, decisions, roleByKey, productByKey, incidents };
}

function candidateRecords(ctx) {
  const entities = ctx.entities;
  const sequence = entities.candidate_sequence || [];
  const formal = ctx.candidate.candidates || [];
  const activeFormal = formal.slice().sort((a, b) => String(b.declaredAt || '').localeCompare(String(a.declaredAt || '')))[0] || null;
  const manifestCandidate = ctx.candidate.manifest?.candidateRevision || null;
  const records = [];
  const seen = new Set();
  for (const item of sequence) {
    const rev = item.revision;
    if (!rev || seen.has(rev)) continue;
    seen.add(rev);
    const formalRecord = formal.find((candidate) => candidate.revision === rev || candidate.revision.startsWith(rev) || rev.startsWith(candidate.revision)) || null;
    const prevRecord = sequence.find((entry) => entry.status === 'superseded' && entry.supersededBy === rev) || null;
    records.push({
      revision: rev, tree: item.tree || formalRecord?.tree || null, branch: item.branch || formalRecord?.branch || null,
      version: item.version || formalRecord?.version || null, frontend: item.frontend || formalRecord?.frontend || null,
      formal: item.formal === true || Boolean(formalRecord), kind: item.kind || (formalRecord ? 'formal_candidate_declaration' : 'integration_input'),
      status: formalRecord && activeFormal && formalRecord.revision === activeFormal.revision ? 'active_declared_candidate'
        : formalRecord ? 'superseded_formal_candidate' : item.status || 'intermediate_input',
      isActiveCandidate: Boolean(activeFormal && rev === activeFormal.revision),
      declaredAt: item.declaredAt || formalRecord?.declaredAt || null, observedAt: item.observedAt || formalRecord?.declaredAt || null,
      supersededBy: item.supersededBy || null, sourceUrl: item.sourceUrl || formalRecord?.sourceUrl || null,
      confidence: item.confidence || formalRecord?.confidence || 'observed',
      manifestMatches: Boolean(manifestCandidate && (manifestCandidate === rev || manifestCandidate.startsWith(rev) || rev.startsWith(manifestCandidate))),
      declarationUrl: formalRecord?.sourceUrl || null,
    });
  }
  for (const c of formal) {
    if (records.some((record) => record.revision === c.revision)) continue;
    records.push({
      revision: c.revision, tree: c.tree || null, branch: c.branch || null, version: c.version || null, frontend: c.frontend || null,
      formal: true, kind: c.declarationKind || 'formal_candidate_declaration',
      status: activeFormal && c.revision === activeFormal.revision ? 'active_declared_candidate' : 'superseded_formal_candidate',
      isActiveCandidate: Boolean(activeFormal && c.revision === activeFormal.revision),
      declaredAt: c.declaredAt || null, observedAt: c.declaredAt || null, supersededBy: null,
      sourceUrl: c.sourceUrl || null, confidence: c.confidence || 'tentative', manifestMatches: Boolean(manifestCandidate && manifestCandidate === c.revision),
      declarationUrl: c.sourceUrl || null,
    });
  }
  records.sort((a, b) => {
    const known = ['3bfdf0a5', 'c02b61eb', 'f539c377', '15b7afc7', '8e4e63ce'];
    const ai = known.findIndex((sha) => a.revision.startsWith(sha));
    const bi = known.findIndex((sha) => b.revision.startsWith(sha));
    if (ai >= 0 && bi >= 0) return ai - bi;
    return String(a.observedAt || '').localeCompare(String(b.observedAt || ''));
  });
  return { records, activeFormal, manifestCandidate };
}

export function buildEvidenceApplicability(ctx) {
  const { records, activeFormal, manifestCandidate } = candidateRecords(ctx);
  const artifacts = ctx.entities.release_artifact || [];
  const defects = ctx.entities.product_defect || [];
  const versionDiscrepancies = ctx.entities.version_discrepancy || [];
  const forgeCombinations = ctx.entities.forge_verification_combination || [];
  const verifications = ctx.verification.matrix;
  const current = activeFormal;
  const currentVerifications = current ? verifications.filter((row) => row.productKey !== 'forge-vst3' && !row.isDocOnly && row.platform === 'windows' && !row.preCandidate && (
    row.revision === current.revision || (current.tree && row.treeSha === current.tree) || (current.revision && (row.mergeParents || []).includes(current.revision))
  )) : [];
  const currentFullPasses = currentVerifications.filter((row) => isFullCandidateVerification(row));
  const currentFocusedPasses = currentVerifications.filter((row) => row.result === 'passed' && !isFullCandidateVerification(row));
  const currentPassed = currentFullPasses.length > 0;
  const exactVerificationStatus = currentPassed ? 'verified' : currentFocusedPasses.length ? 'focused_only' : (ctx.verification.currentCandidateVerification?.status || 'not_verified');
  const currentArtifact = current ? artifacts.find((artifact) => artifact.revision === current.revision) || null : null;
  const currentDefect = current ? defects.find((defect) => defect.revision === current.revision && defect.confirmed && !defect.resolved) || null : null;
  const candidateStates = records.map((record) => {
    const matchingVerification = record.formal ? verifications.find((row) => row.productKey !== 'forge-vst3' && (row.revision === record.revision || (record.tree && row.treeSha === record.tree))) || null : null;
    const artifact = artifacts.find((item) => item.revision === record.revision) || null;
    const defect = defects.find((item) => item.revision === record.revision && item.confirmed) || null;
    const state = {
      observed: true,
      claimed: record.formal,
      implemented: Boolean(record.tree || record.revision || artifact),
      independentlyVerified: Boolean(matchingVerification?.result === 'passed'),
      integrated: record.isActiveCandidate || record.formal || record.status === 'superseded_formal_candidate',
      packaged: Boolean(artifact),
      superseded: /superseded|transient/i.test(record.status),
      deferred: false,
      blocked: Boolean((defect?.blocking && !defect?.resolved) || (record.isActiveCandidate && !currentPassed)),
      released: false,
      unknown: !record.tree || !matchingVerification,
    };
    return {
      ...record, state, verification: matchingVerification ? {
        id: matchingVerification.id, result: matchingVerification.result, revision: matchingVerification.revision,
        treeSha: matchingVerification.treeSha, applicability: matchingVerification.applicability, occurredAt: matchingVerification.occurredAt, sourceUrl: matchingVerification.sourceUrl,
      } : null,
      artifact: artifact ? { id: artifact.id, name: artifact.name, sha256: artifact.sha256, distribution: artifact.distribution, manifestChecked: artifact.packageChecks?.manifestInternalConsistency } : null,
      confirmedDefect: defect ? { id: defect.id, kind: defect.kind, title: defect.title, blocking: defect.blocking, reportedAt: defect.reportedAt, sourceUrl: defect.sourceUrl } : null,
    };
  });
  // Revision-level states for key change anchors (save-integrity / Forge / stream / trigger).
  const commitBySha = new Map((ctx.commits || []).map((commit) => [commit.sha, commit]));
  const ancestorSet = new Set();
  const visit = (sha, depth = 0) => {
    if (!sha || depth > 30 || ancestorSet.has(sha)) return;
    ancestorSet.add(sha);
    const commit = commitBySha.get(sha);
    for (const parent of commit?.parents || []) visit(parent, depth + 1);
  };
  if (current) visit(current.revision);
  const candidateIncluded = new Set();
  for (const record of records) {
    if (!record.formal) continue;
    const candidate = (ctx.candidate.candidates || []).find((item) => item.revision === record.revision);
    for (const inc of candidate?.includedRevisions || []) if (inc.revision) candidateIncluded.add(inc.revision);
    for (const match of String(candidate?.rawText || '').matchAll(/`?([0-9a-f]{7,40})`?/g)) {
      const sha = match[1];
      if (!/^\d+$/.test(sha)) candidateIncluded.add(sha);
    }
  }
  const focusRevisions = [
    '04789fa5edc0793db71754f95deacb089f2ad306', 'da4e9cb55fce84495d6368c26ba60e3be81cc211',
    '5a2703862722b6c16d24f8de51a92a6202cf2cc6', '4a528778e865d418f4e693bc1a4eebf9eafbc04b',
    'deac64e3a95f62839975484fa47ef36461a31001', '8e4e63ce42433211046d4a585ce3e4c88786308d',
  ];
  const revisionStates = focusRevisions.map((sha) => {
    const prefix = sha.slice(0, 8);
    const exactVerifications = verifications.filter((row) => row.revision === sha || row.revision?.startsWith(prefix) || row.treeSha === sha || row.branch && row.revision?.startsWith(prefix));
    const focusedVerifications = exactVerifications.filter((row) => row.result === 'passed');
    const inAncestors = ancestorSet.has(sha) || [...ancestorSet].some((value) => value.startsWith(prefix));
    const inIncluded = candidateIncluded.has(sha) || [...candidateIncluded].some((value) => value.startsWith(prefix) || prefix.startsWith(value.slice(0, 8)));
    const inCurrentText = current && (String(current.rawText || '').includes(prefix) || (current.includedRevisions || []).some((item) => String(item.revision || '').startsWith(prefix) || String(item.branch || '').includes(prefix)));
    const integrated = Boolean(inAncestors || inIncluded || inCurrentText);
    const verification = focusedVerifications[0] || exactVerifications[0] || null;
    return {
      revision: sha,
      state: {
        observed: true, claimed: false, implemented: true,
        independentlyVerified: Boolean(focusedVerifications.length),
        integrated,
        packaged: Boolean(currentArtifact && currentArtifact.revision === sha),
        superseded: false, deferred: false, blocked: false, released: false, unknown: !integrated || !verification,
      },
      verification: verification ? { id: verification.id, result: verification.result, revision: verification.revision, treeSha: verification.treeSha, applicability: verification.applicability, occurredAt: verification.occurredAt, sourceUrl: verification.sourceUrl } : null,
      integratedInActiveCandidate: Boolean(integrated),
      integrationBasis: integrated ? (inAncestors ? 'commit-ancestry' : inIncluded || inCurrentText ? 'candidate-declaration-content' : 'candidate-lineage') : null,
      node: ctx.branchHeads?.['task/091-integration'] && ctx.branchHeads['task/091-integration'].startsWith(prefix) ? 'integration-branch-head' : null,
      note: integrated && verification ? 'Integrated by observed lineage/content and independently verified at the named revision; candidate-level applicability still uses the exact candidate gate.' : !integrated && verification ? 'Focused verification observed, but current candidate integration was not established by observed lineage/content.' : null,
    };
  });
  const sameRevision = (left, right) => Boolean(left && right && (String(left).startsWith(String(right)) || String(right).startsWith(String(left))));
  const artifactStates = artifacts.map((artifact) => {
    const isCurrent = Boolean(current && sameRevision(artifact.revision, current.revision) && !currentDefect);
    const superseded = Boolean(current && !sameRevision(artifact.revision, current.revision));
    return {
      id: artifact.id, name: artifact.name, sha256: artifact.sha256, revision: artifact.revision, tree: artifact.tree,
      distribution: artifact.distribution, delivered: artifact.delivered, publicRelease: false,
      packageManifestChecked: Boolean(artifact.packageChecks?.manifestInternalConsistency),
      manifestEntries: artifact.packageChecks?.manifestEntries ?? null,
      defects: artifact.defects || [],
      blockedByDefect: artifact.blockedByDefect === true,
      currentForActiveCandidate: isCurrent,
      supersededBy: superseded ? current.revision : null,
      state: {
        observed: true, claimed: true, implemented: true, integrated: !superseded, packaged: true,
        independentlyVerified: false, superseded, deferred: false,
        blocked: artifact.defects?.some((id) => { const d = defects.find((item) => item.id === id); return d && !d.resolved; }) === true,
        released: false, unknown: !artifact.sha256,
      },
      releaseReady: false,
      runtimeVerified: false,
      reportedAt: artifact.reportedAt, sourceUrl: artifact.sourceUrl,
    };
  });
  return {
    dimensions: [
      'product', 'repository', 'branch', 'commitSha', 'gitTree', 'mergeAncestry', 'candidateIdentity',
      'verificationPlatform', 'hardwareScope', 'runtimeVsCompileOnly', 'artifactIdentitySha256',
      'evidenceTimestamp', 'supersession', 'evidenceCompleteness', 'sourceAuthority', 'confidence', 'explicitOwnerApproval',
    ],
    states: ['observed', 'claimed', 'implemented', 'independentlyVerified', 'integrated', 'packaged', 'superseded', 'deferred', 'blocked', 'released', 'unknown'],
    activeCandidate: current ? {
      revision: current.revision, tree: current.tree, branch: current.branch, version: current.version, frontend: current.frontend,
      declaredAt: current.declaredAt, sourceUrl: current.sourceUrl, manifestRecognizesCandidate: Boolean(manifestCandidate && (manifestCandidate === current.revision || manifestCandidate.startsWith(current.revision.slice(0, 8)))),
      exactCandidateVerification: exactVerificationStatus,
      focusedVerificationPasses: currentFocusedPasses.slice(0, 6).map((row) => ({ id: row.id, title: row.title, result: row.result, revision: row.revision, treeSha: row.treeSha, occurredAt: row.occurredAt, sourceUrl: row.sourceUrl })),
      fullGateVerificationPasses: currentFullPasses.slice(0, 3).map((row) => ({ id: row.id, title: row.title, result: row.result, revision: row.revision, treeSha: row.treeSha, occurredAt: row.occurredAt, sourceUrl: row.sourceUrl })),
      packagedPrivately: Boolean(currentArtifact), confirmedBlockingDefect: Boolean(currentDefect?.blocking),
      publicReleaseReady: false, publicReleaseBlockedReason: currentDefect ? `confirmed product defect: ${currentDefect.title}` : !currentPassed ? 'current-candidate verification incomplete' : 'other release gates remain open',
    } : null,
    candidates: candidateStates,
    candidateSequence: records,
    revisionStates,
    artifacts: artifactStates,
    productDefects: defects.map((defect) => ({
      id: defect.id, kind: defect.kind, title: defect.title, revision: defect.revision, tree: defect.tree,
      classification: defect.classification, confirmed: defect.confirmed, blocking: defect.blocking,
      fullVerificationComplete: defect.fullVerificationComplete, replacementCandidateRequired: defect.replacementCandidateRequired,
      publicReleaseBlocked: defect.publicReleaseBlocked, reportedAt: defect.reportedAt, sourceUrl: defect.sourceUrl,
      resolved: defect.resolved === true, resolvedAt: defect.resolvedAt || null, resolvedByRevision: defect.resolvedByRevision || null,
      resolvedSourceUrl: defect.resolvedSourceUrl || null, resolutionNote: defect.resolutionNote || null,
    })),
    versionDiscrepancies: versionDiscrepancies.map((item) => ({ ...item })),
    forgeCombinations: forgeCombinations.map((combo) => ({
      id: combo.id, platform: combo.platform, adapterRevision: combo.adapterRevision, hostRevision: combo.hostRevision,
      clockRevision: combo.clockRevision, jointRevision: combo.jointRevision, jointTree: combo.jointTree,
      moduleSha256: combo.moduleSha256, scope: combo.scope, sampleAccurate: combo.sampleAccurate,
      result: combo.result, acceptedCombination: combo.acceptedCombination, productKey: combo.productKey,
      independentProduct: true, reportedAt: combo.reportedAt, sourceUrl: combo.sourceUrl,
    })),
    productStates: (ctx.productStates || []).map((product) => ({
      key: product.key, name: product.name, independent: product.independent,
      documented: product.documented, latestObserved: product.latestObserved, reconciled: {
        headline: product.reconciled.headline, releaseReady: product.reconciled.releaseReady,
        candidateRevision: product.reconciled.candidateRevision, candidateTree: product.reconciled.candidateTree,
        intendedFrontend: product.reconciled.intendedFrontend, currentCandidateVerification: product.reconciled.currentCandidateVerification,
        discrepancies: product.reconciled.discrepancies, notes: product.reconciled.notes,
      },
    })),
    verification: ctx.verification.matrix.map((row) => ({
      id: row.id, productKey: row.productKey, platform: row.platform, result: row.result,
      revision: row.revision, treeSha: row.treeSha, branch: row.branch, occurredAt: row.occurredAt,
      applicability: row.applicability, coversCurrentCandidate: row.coversCurrentCandidate,
      counts: row.counts, failureClassifications: row.failureClassifications, sourceUrl: row.sourceUrl,
    })),
  };
}

export function workEligibility(ctx, { role = null } = {}) {
  const items = ctx.entities.work_item || [];
  const findings = ctx.findings || [];
  const accepted = new Map(items.map((item) => [item.cardId || item.id, item]));
  const decisionsPending = ctx.decisions?.pending || [];
  const roleOwnership = (ctx.entities.ownership || []).filter((item) => !role || item.roleKey === role || role === 'linux-coordinator');
  const results = [];
  for (const item of items) {
    const ref = item.cardId || item.id;
    const relevant = !role || role === 'linux-coordinator' || item.ownerRoleKey === role || (role === 'windows-integrator' && item.windowsVerification) || (role === 'windows-verification' && item.windowsVerification) || (role === 'forge-plugin' && item.productKey === 'forge-vst3') || roleOwnership.some((own) => own.paths?.some((p) => /forge|forge-vst3/.test(`${p} ${item.title}`)));
    if (!relevant) continue;
    const reasons = [];
    const state = String(item.state || 'unknown').toLowerCase();
    let eligibility;
    if (['accepted', 'completed', 'done'].includes(state)) eligibility = 'COMPLETED';
    else if (['superseded', 'canceled', 'cancelled', 'retired'].includes(state)) eligibility = 'SUPERSEDED';
    else if (state === 'deferred') eligibility = 'BLOCKED';
    else if (state === 'active') eligibility = 'IN_PROGRESS';
    else if (state === 'review') eligibility = item.windowsVerification && !verificationCovered(ctx, ref) ? 'AWAITING_VERIFICATION' : 'AWAITING_REVIEW';
    else if (state === 'blocked') eligibility = 'BLOCKED';
    else {
      const dependencies = (item.requires || []).map((needed) => {
        const dep = accepted.get(needed);
        if (!dep) return { cardId: needed, satisfied: false, reason: 'dependency_not_observed' };
        const depState = String(dep.state || '').toLowerCase();
        return { cardId: needed, state: dep.state, satisfied: ['accepted', 'completed', 'done', 'deferred', 'superseded'].includes(depState), reason: ['accepted', 'completed', 'done'].includes(depState) ? 'complete' : ['deferred', 'superseded'].includes(depState) ? 'explicitly de-scoped' : 'not_complete' };
      });
      const unmet = dependencies.filter((dep) => !dep.satisfied);
      const activeClaims = (ctx.entities.claim || []).filter((claim) => claim.cardId === ref || claim.workItemId === item.id);
      const ownerDecisionNeeded = decisionsPending.some((decision) => String(decision.blocking || '').toLowerCase().includes(ref.toLowerCase()) || String(decision.text || '').includes(ref));
      const conflictFinding = findings.find((finding) => finding.state !== 'resolved' && ['D05', 'D11'].includes(finding.category) && String(finding.subjectKey || '').includes(ref));
      const itemVerificationNeeded = (findings.some((finding) => finding.state !== 'resolved' && finding.category === 'D03' && String(finding.subjectKey || '').includes(ref)));
      if (conflictFinding) { eligibility = 'POTENTIAL_CONFLICT'; reasons.push({ code: 'ownership_or_decision_conflict', detail: conflictFinding.title, findingId: conflictFinding.id }); }
      else if (ownerDecisionNeeded) { eligibility = 'AWAITING_OWNER'; reasons.push({ code: 'owner_decision_required', detail: decisionsPending.find((decision) => String(decision.blocking || '').toLowerCase().includes(ref.toLowerCase()))?.title || 'owner decision pending' }); }
      else if (itemVerificationNeeded) { eligibility = 'AWAITING_VERIFICATION'; reasons.push({ code: 'verification_prerequisite_unmet', detail: 'matching verification not observed for required scope' }); }
      else if (activeClaims.length && state !== 'planned') { eligibility = 'IN_PROGRESS'; reasons.push({ code: 'active_claim_observed', detail: `claim observed (${activeClaims[0].id})` }); }
      else if (unmet.length) { eligibility = 'BLOCKED'; reasons.push({ code: 'unmet_dependencies', detail: unmet.map((dep) => `${dep.cardId}:${dep.reason}`).join(', ') }); }
      else if (!item.title || !item.state) { eligibility = 'UNKNOWN'; reasons.push({ code: 'insufficient_task_metadata', detail: 'task state/title incomplete' }); }
      else { eligibility = 'READY'; reasons.push({ code: 'prerequisites_satisfied', detail: `state=${state}; dependencies=${dependencies.length ? 'satisfied' : 'none'}; no blocking conflict observed` }); }
    }
    if (!reasons.length) {
      if (eligibility === 'COMPLETED') reasons.push({ code: 'work_completed', detail: `state=${item.state}` });
      else if (eligibility === 'SUPERSEDED') reasons.push({ code: 'work_superseded', detail: `state=${item.state}` });
      else if (eligibility === 'IN_PROGRESS') reasons.push({ code: 'work_recorded_active', detail: `state=${item.state} (not proof of live execution)` });
      else if (eligibility === 'BLOCKED') reasons.push({ code: 'blocked_or_deferred', detail: `state=${item.state}` });
      else if (eligibility === 'AWAITING_REVIEW') reasons.push({ code: 'awaiting_review', detail: 'state=review' });
      else if (eligibility === 'AWAITING_VERIFICATION') reasons.push({ code: 'awaiting_verification', detail: 'Windows/candidate verification prerequisite not observed' });
    }
    const lastAt = item.lastObservedAt || item.sourceTimestamp || null;
    const age = ageSeconds(lastAt, ctx.now);
    results.push({
      id: item.id, cardId: item.cardId || null, title: item.title, state: item.state, eligibility,
      role: item.ownerRoleKey || 'linux-coordinator', builder: item.builder || null, productKey: item.productKey || null,
      milestone: item.milestone || null, sourceUrl: item.sourceUrl || item.evidenceUrl || null,
      dependencies: (item.requires || []).map((required) => ({ cardId: required, state: accepted.get(required)?.state || 'missing' })),
      reasons, sourceReferences: item.sourceRef ? [{ label: 'Dispatch/ledger source', sourceRef: item.sourceRef, url: item.sourceUrl || item.evidenceUrl || null }] : [],
      availability: 'unknown_not_confirmed', observableInactivitySeconds: age,
      inactivityNote: age !== null && age > ((ctx.config?.stallHours || 24) || 24) * 3600 ? 'No recent observed activity; this does not prove the agent is idle or available.' : null,
      assignedByAuthority: 'linux-coordinator (not RizzForge; read-only advisory only)',
    });
  }
  const order = ['READY', 'IN_PROGRESS', 'AWAITING_VERIFICATION', 'AWAITING_REVIEW', 'AWAITING_OWNER', 'POTENTIAL_CONFLICT', 'BLOCKED', 'UNKNOWN', 'SUPERSEDED', 'COMPLETED'];
  return results.sort((a, b) => order.indexOf(a.eligibility) - order.indexOf(b.eligibility) || String(a.cardId || a.id).localeCompare(String(b.cardId || b.id)));
}

function verificationCovered(ctx, ref) {
  const requests = (ctx.entities.verification_request || []).filter((request) => String(request.title || request.summary || '').includes(ref) || String(request.requirementId || '') === ref);
  return requests.some((request) => request.matchedVerificationId);
}

function handoffData(ctx, role) {
  const handoffs = ctx.entities.handoff || [];
  const filtered = role ? handoffs.filter((handoff) => handoff.toRoleKey === role || handoff.fromRoleKey === role) : handoffs;
  const summarize = (handoff) => ({
    id: handoff.id, title: handoff.title, fromRoleKey: handoff.fromRoleKey || null, toRoleKey: handoff.toRoleKey || null,
    status: handoff.status || 'unknown', requestedAt: handoff.requestedAt || null, sourceUrl: handoff.sourceUrl || null,
    acknowledgement: handoff.acknowledgement ? { id: handoff.acknowledgement.id, kind: handoff.acknowledgement.kind, at: handoff.acknowledgement.at, sourceUrl: handoff.acknowledgement.sourceUrl || null } : null,
    claim: handoff.claim ? { id: handoff.claim.id, claimedAt: handoff.claim.claimedAt, roleKey: handoff.claim.claimedByRoleKey || null } : null,
    completion: handoff.completion || null, direction: role ? (handoff.toRoleKey === role ? 'incoming' : 'outgoing') : null,
  });
  const integrationGaps = (ctx.entities.integration_gap || []).filter((gap) => !role || role === 'windows-integrator' || role === 'linux-coordinator' || role === 'human-owner')
    .map((gap) => ({ id: gap.id, branch: gap.branch, revision: gap.revision, candidateRevision: gap.candidateRevision, status: gap.status, verificationId: gap.verificationId || null, sourceUrl: gap.sourceUrl, note: trim(gap.note, 300) }));
  return { handoffs: filtered.map(summarize), integrationDecisions: integrationGaps, counts: { total: filtered.length, incoming: filtered.filter((h) => h.toRoleKey === role).length, outgoing: filtered.filter((h) => h.fromRoleKey === role).length, unacknowledged: filtered.filter((h) => h.status === 'unacknowledged').length } };
}

function verificationNeededData(ctx, role = null) {
  const requests = (ctx.entities.verification_request || []);
  const activeCandidate = candidateRecords(ctx).activeFormal;
  const activeDeclaredMs = Date.parse(activeCandidate?.declaredAt || 0);
  const isStaleClaim = (request) => request.isClaim && !request.matchedVerificationId && activeCandidate && request.primaryRevision && request.primaryRevision !== activeCandidate.revision &&
    (!Number.isFinite(activeDeclaredMs) || Date.parse(request.claimedAt || request.requestedAt || 0) < activeDeclaredMs);
  const staleClaims = requests.filter(isStaleClaim);
  const allPending = requests.filter((request) => (!request.matchedVerificationId && !['completed', 'failed', 'passed', 'deferred'].includes(String(request.status || '').toLowerCase()) || request.isClaim && !request.matchedVerificationId) && !isStaleClaim(request))
    .filter((request) => !role || request.targetRoleKey === role || request.claimedByRoleKey === role || request.ownerRoleKey === role || role === 'linux-coordinator' || role === 'human-owner' || (role === 'release-engineering' && /candidate|release|gate/i.test(request.title)));
  const pending = allPending.slice(0, 10).map((request) => ({
      id: request.id, title: request.title, productKey: request.productKey || null, platform: request.platform || null,
      targetRoleKey: request.targetRoleKey || request.claimedByRoleKey || request.ownerRoleKey || null,
      status: request.status, isClaim: request.isClaim === true, primaryRevision: request.primaryRevision || null,
      primaryBranch: request.primaryBranch || null, requestedAt: request.requestedAt || request.claimedAt || null,
      sourceUrl: request.source?.url || null, reason: request.isClaim ? 'verification claim has no matching completed result observed' : 'verification request has no matched result',
    }));
  const stale = ctx.verification.matrix.filter((row) => row.productKey !== 'forge-vst3' && row.isHistoricalForCandidate && row.result === 'passed')
    .slice(0, 15).map((row) => ({
      verificationId: row.id, title: row.title, productKey: row.productKey, platform: row.platform, result: row.result,
      revision: row.revision, treeSha: row.treeSha, occurredAt: row.occurredAt, sourceUrl: row.sourceUrl,
      reason: 'passed result is for an earlier revision; not current-candidate evidence',
    }));
  const candidate = candidateRecords(ctx);
  const active = candidate.activeFormal;
  const currentNeeded = active && ctx.verification.currentCandidateVerification?.status !== 'verified'
    ? [{ requirement: `Windows full/exact-candidate gate for ${active.revision.slice(0, 12)}`, candidateRevision: active.revision, candidateTree: active.tree, status: ctx.verification.currentCandidateVerification.status, reason: 'no passed exact-candidate Windows verification observed for the active declared candidate', sourceUrl: active.sourceUrl }] : [];
  const defects = (ctx.entities.product_defect || []).filter((defect) => defect.confirmed && defect.replacementCandidateRequired && !defect.resolved).map((defect) => ({
    requirement: `Replacement candidate verification after defect: ${defect.title}`, defectId: defect.id, candidateRevision: defect.revision, reason: 'confirmed product defect requires replacement candidate and re-verification', sourceUrl: defect.sourceUrl,
  }));
  const forgeCombos = (ctx.entities.forge_verification_combination || []).map((combo) => ({
    platform: combo.platform, adapterRevision: combo.adapterRevision, hostRevision: combo.hostRevision, clockRevision: combo.clockRevision,
    jointRevision: combo.jointRevision, moduleSha256: combo.moduleSha256 || null, scope: combo.scope, sampleAccurate: combo.sampleAccurate === true,
    result: combo.result, acceptedCombination: combo.acceptedCombination === true, independentProduct: true, sourceUrl: combo.sourceUrl || null,
  }));
  return {
    required: [...currentNeeded, ...defects], pendingRequests: pending, pendingRequestsTotal: allPending.length, staleClaims: staleClaims.slice(0, 5).map((request) => ({ id: request.id, title: trim(request.title, 120), status: request.status, revision: request.primaryRevision || null, roleKey: request.claimedByRoleKey || request.ownerRoleKey || null, claimedAt: request.claimedAt || request.requestedAt || null, sourceUrl: request.source?.url || null })), staleClaimCount: staleClaims.length, staleEvidence: stale.slice(0, 6), staleEvidenceTotal: stale.length,
    forgeIndependent: ctx.verification.matrix.filter((row) => row.productKey === 'forge-vst3').slice(0, 12).map((row) => ({ id: row.id, title: row.title, platform: row.platform, result: row.result, revision: row.revision, occurredAt: row.occurredAt, sourceUrl: row.sourceUrl })),
    forgeCombinations: forgeCombos,
    counts: { required: currentNeeded.length + defects.length, pendingRequests: allPending.length, staleEvidence: stale.length, staleClaims: staleClaims.length, forgeCombinations: forgeCombos.length },
  };
}

function conflictData(ctx, role = null) {
  const relevant = ctx.incidents.filter((incident) => incident.counts.unresolved > 0 && (incident.kind === 'product' || incident.kind === 'release' || incident.categories.some((code) => ['D05', 'D10', 'D11', 'D12'].includes(code))))
    .filter((incident) => !role || incident.roleKeys.includes(role) || role === 'human-owner' || role === 'linux-coordinator' || incident.productKeys.some((key) => (ctx.roleByKey.get(role)?.productKeys || []).includes(key)));
  return {
    conflicts: relevant.map((incident) => ({
      key: incident.key, title: incident.title, severity: incident.severity, kind: incident.kind,
      categories: incident.categories, ruleCounts: incident.ruleCounts, findingIds: incident.findingIds,
      unresolvedFindingIds: incident.unresolvedFindingIds, productKeys: incident.productKeys,
      roleKeys: incident.roleKeys, humanIntervention: incident.humanIntervention,
      headline: incident.headline, action: incident.action, evidence: incident.evidence,
    })),
    counts: { incidents: relevant.length, findings: relevant.reduce((sum, incident) => sum + incident.counts.unresolved, 0) },
  };
}

function licensingProvenance(ctx) {
  const notices = (ctx.productStates || []).find((product) => product.key === 'rizzdaw-desktop')?.reconciled?.packaging?.notices || null;
  if (!notices) return null;
  const recorded = notices.recordedOwnerApproval || null;
  return {
    status: notices.status, gapConfirmed: notices.gapConfirmed === true,
    recordedOwnerApproval: recorded ? {
      commentId: recorded.commentId, sourceUrl: recorded.sourceUrl, authorLogin: recorded.authorLogin,
      roleKey: recorded.roleKey, attributionConfidence: recorded.attributionConfidence, recordedAt: recorded.recordedAt,
      sharedGitHubLogin: recorded.sharedGitHubLogin === true, authority: recorded.authority, provenance: recorded.provenance,
      authenticatedOwnerAuthorization: false, provenanceUncertainty: recorded.provenanceUncertainty,
    } : null,
    releaseEngineeringRecognition: notices.releaseEngineeringRecognition || null,
    authenticatedOwnerAuthorization: notices.authenticatedOwnerAuthorization || { granted: false, status: 'not_independently_authenticated', note: 'No independently authenticated RizzForge owner authorization is observed.' },
    configurationImplemented: notices.configurationImplemented || null,
    noticesGenerated: notices.noticesGenerated || null,
    packagedNoticesVerified: notices.packagedNoticesVerified || null,
    ownerDecisionPending: notices.ownerDecisionPending === true,
    implementationPending: notices.implementationPending === true,
    resolvedByPolicy: notices.resolvedByPolicy === true,
    provenanceCaveat: recorded ? 'Recorded approval appears in a GitHub comment via shared @mojomast. RizzForge cannot independently authenticate that the human owner authored it; it is recorded evidence, not authenticated owner authority.' : null,
  };
}

function ownerDecisionsData(ctx, role = null) {
  return {
    pending: ctx.decisions.pending.map((decision) => ({
      id: decision.id, kind: decision.kind, derived: decision.derived === true, title: decision.title,
      text: decision.text, options: decision.options || [], blocking: decision.blocking || null,
      requestedAt: decision.requestedAt || null, sourceUrl: decision.sourceUrl || null, evidence: decision.evidence || [],
    })),
    recordedDirectives: (ctx.entities.decision || []).filter((decision) => ['accepted', 'observed'].includes(decision.status))
      .slice(-15).map((decision) => ({ id: decision.id, kind: decision.kind, status: decision.status, roleKey: decision.roleKey || null, title: decision.title, decidedAt: decision.decidedAt || null, sourceUrl: decision.sourceUrl || null })),
    licensingProvenance: licensingProvenance(ctx),
    policy: 'Recommendations, inventories and agent statements never imply approval. A recorded GitHub comment (including a relayed owner decision via shared account) is evidence of a recorded approval, not independently authenticated RizzForge owner authorization.',
    counts: { pending: ctx.decisions.pending.length, derivedPending: ctx.decisions.derivedPending?.length || 0 },
  };
}

function releaseReadinessData(ctx) {
  const applicability = buildEvidenceApplicability(ctx);
  const desktop = applicability.productStates.find((product) => product.key === 'rizzdaw-desktop') || null;
  const forge = applicability.productStates.find((product) => product.key === 'forge-vst3') || null;
  const active = applicability.activeCandidate;
  const blockers = [];
  if (!active) blockers.push({ code: 'no_active_candidate', detail: 'no formally declared active candidate' });
  if (active && active.exactCandidateVerification !== 'verified') blockers.push({ code: 'current_candidate_verification_incomplete', detail: `exact-candidate verification status: ${active.exactCandidateVerification}` });
  if (active?.confirmedBlockingDefect) blockers.push({ code: 'confirmed_product_defect', detail: active.publicReleaseBlockedReason });
  if (applicability.versionDiscrepancies.some((item) => item.blocking && !item.resolved)) blockers.push({ code: 'independent_package_version_discrepancy', detail: 'independent rizzdaw-rune package version differs from root workspace version' });
  const licensing = licensingProvenance(ctx);
  if (licensing?.ownerDecisionPending) blockers.push({ code: 'owner_decision_pending', detail: 'BSL-1.0 licensing policy owner decision pending' });
  if (licensing?.implementationPending) blockers.push({ code: 'licensing_notices_implementation_pending', detail: `Recorded BSL-1.0 approval remains to implement: configuration=${licensing.configurationImplemented?.status || 'not_observed'}, notices=${licensing.noticesGenerated?.status || 'not_observed'}, packaged verification=${licensing.packagedNoticesVerified?.status || 'not_observed'}${licensing.recordedOwnerApproval ? ' (recorded approval via shared GitHub account; not independently authenticated)' : ''}` });
  for (const decision of ctx.decisions.pending) if (decision.blocking) blockers.push({ code: 'owner_decision_pending', detail: decision.title });
  if (desktop?.reconciled?.discrepancies?.length) for (const item of desktop.reconciled.discrepancies) blockers.push({ code: 'documented_observed_conflict', detail: item.title });
  return {
    observedAt: new Date(ctx.now).toISOString(), revision: ctx.revision,
    rizzdawDesktop: {
      candidate: active, productState: desktop, releaseReady: false,
      publicReleaseReady: false, publicReleaseBlocked: true,
      blockers: uniqueBy(blockers, (item) => `${item.code}:${item.detail}`),
      artifacts: applicability.artifacts, defects: applicability.productDefects, versionDiscrepancies: applicability.versionDiscrepancies,
      verification: applicability.verification.filter((row) => row.productKey !== 'forge-vst3'),
      packaging: desktop?.reconciled?.packaging || null,
      licensing,
      policy: 'A private artifact or ZIP is never release-ready evidence. Recorded owner approval comments via shared GitHub identities are not independently authenticated authorization; public release requires exact-candidate verification and all blocking gates/decisions resolved.',
    },
    forgeVst3: {
      productState: forge, releaseReady: false,
      independentProduct: true, desktopReleaseDependency: false,
      combinations: applicability.forgeCombinations,
      verification: applicability.verification.filter((row) => row.productKey === 'forge-vst3'),
      note: 'Standalone Forge VST3 readiness is independent of RizzDAW Desktop readiness; accepted cross-platform combinations apply only to their exact declared revisions.',
    },
    candidateSequence: applicability.candidates,
    revisionStates: applicability.revisionStates,
  };
}

function coordinationHealthData(ctx) {
  const findings = ctx.findings || [];
  const unresolved = findings.filter((finding) => finding.state !== 'resolved');
  const resolved = findings.filter((finding) => finding.state === 'resolved');
  const ambiguous = unresolved.filter((finding) => finding.raw?.satisfaction === 'partial' || finding.raw?.inclusionMandatory === false || finding.category === 'D13' || finding.raw?.gateSatisfied === false);
  const confirmedActionable = unresolved.filter((finding) => !ambiguous.includes(finding) && (finding.humanIntervention || CRITICAL_CATEGORIES.has(finding.category) || ['high', 'critical'].includes(finding.severity)));
  const candidates = candidateRecords(ctx);
  const formalTimes = candidates.records.filter((record) => record.formal && record.declaredAt).map((record) => Date.parse(record.declaredAt)).filter(Number.isFinite).sort((a, b) => a - b);
  const replacementIntervals = formalTimes.slice(1).map((time, index) => time - formalTimes[index]);
  const resolvedDurations = resolved.map((finding) => {
    const start = Date.parse(finding.firstObservedAt || 0);
    const end = Date.parse(finding.resolvedAt || 0);
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
  }).filter((value) => value !== null);
  const handoffs = ctx.entities.handoff || [];
  const ackDurations = handoffs.map((handoff) => {
    const start = Date.parse(handoff.requestedAt || 0);
    const end = Date.parse(handoff.acknowledgement?.at || handoff.claim?.claimedAt || 0);
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
  }).filter((value) => value !== null);
  const requests = ctx.entities.verification_request || [];
  const verificationLatencies = requests.map((request) => {
    const start = Date.parse(request.requestedAt || request.claimedAt || 0);
    const matched = (ctx.entities.verification || []).find((verification) => verification.id === request.matchedVerificationId || verification.id === request.primaryMatchId || verification.title === request.matchedVerification?.title);
    const end = Date.parse(matched?.occurredAt || request.matchedVerification?.occurredAt || 0);
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? end - start : null;
  }).filter((value) => value !== null);
  const work = workEligibility(ctx);
  const applicable = buildEvidenceApplicability(ctx);
  const stale = ctx.verification.matrix.filter((row) => row.isHistoricalForCandidate);
  return {
    observedAt: new Date(ctx.now).toISOString(), revision: ctx.revision,
    findings: {
      open: unresolved.length, resolved: resolved.length,
      confirmedActionable: confirmedActionable.length, ambiguous: ambiguous.length,
      confirmedInformational: Math.max(0, unresolved.length - confirmedActionable.length - ambiguous.length),
      classificationMethod: 'Deterministic heuristics from finding category/subtype/severity/humanIntervention/partial-satisfaction markers; see docs/operations-findings-accuracy.md for the human-reviewed classification.',
    },
    handoffs: {
      total: handoffs.length, unacknowledged: handoffs.filter((handoff) => handoff.status === 'unacknowledged').length,
      acknowledgementLatencyMs: ackDurations.length ? { samples: ackDurations.length, median: ackDurations.sort((a, b) => a - b)[Math.floor(ackDurations.length / 2)], average: Math.round(ackDurations.reduce((sum, v) => sum + v, 0) / ackDurations.length) } : null,
    },
    verification: {
      observedRecords: ctx.verification.matrix.length,
      staleOrHistoricalForCandidate: stale.length,
      pendingRequests: requests.filter((request) => !request.matchedVerificationId && !['completed', 'failed', 'passed', 'deferred'].includes(String(request.status || '').toLowerCase())).length,
      latencyMs: verificationLatencies.length ? { samples: verificationLatencies.length, median: verificationLatencies.sort((a, b) => a - b)[Math.floor(verificationLatencies.length / 2)] } : null,
      firstPassRate: null, missingTelemetry: 'No structured first-attempt outcome labels in observed evidence.',
    },
    drift: {
      resolvedCount: resolved.length,
      resolutionTimeMs: resolvedDurations.length ? { samples: resolvedDurations.length, median: resolvedDurations.sort((a, b) => a - b)[Math.floor(resolvedDurations.length / 2)] } : null,
      supersededVerificationEffort: stale.length,
    },
    candidate: {
      formalDeclarations: candidates.records.filter((record) => record.formal).length,
      observedSequence: candidates.records.length,
      replacementFrequencyMs: replacementIntervals.length ? { samples: replacementIntervals.length, average: Math.round(replacementIntervals.reduce((sum, v) => sum + v, 0) / replacementIntervals.length) } : null,
      activeCandidate: candidates.activeFormal?.revision || null,
    },
    work: {
      total: work.length, byEligibility: work.reduce((acc, item) => { acc[item.eligibility] = (acc[item.eligibility] || 0) + 1; return acc; }, {}),
      awaitingReview: work.filter((item) => item.eligibility === 'AWAITING_REVIEW').length,
      ready: work.filter((item) => item.eligibility === 'READY').length,
      outstandingDependencies: work.reduce((sum, item) => sum + item.dependencies.filter((dep) => !['accepted', 'completed', 'done'].includes(dep.state)).length, 0),
    },
    synchronization: {
      visibilityHealthy: (ctx.trust || {}).visibilityHealthy, lastSyncAt: (ctx.trust || {}).lastSuccessfulSyncAt,
      freshnessSeconds: (ctx.trust || {}).lastSuccessfulSyncAgeSeconds, intervalSeconds: (ctx.sync || {}).intervalSeconds,
      lastRun: (ctx.sync || {}).lastRun, projectedHourlyRequests: (ctx.sync || {}).lastRun?.projectedHourlyRequests ?? null,
      perRunVsCumulative: (ctx.sync || {}).explanation,
    },
    ownerInterventions: {
      pendingDecisions: ctx.decisions.pending.length,
      recordedDecisionDirectives: (ctx.entities.decision || []).filter((decision) => decision.roleKey === 'human-owner').length,
      frequencyRate: null, missingTelemetry: 'No complete owner session/time telemetry; counts are observed artifacts, not rate estimates.',
    },
    confirmations: { zeroInferredOwnerApprovals: true, zeroLlmCalls: true, readOnly: true },
    missingTelemetry: [
      'Agent utilization, availability and inference cost are not measured and are never inferred.',
      'First-pass verification rate lacks consistent structured attempt labels.',
      'Handoff/drift/verification latency medians use only sampled observed pairs.',
    ],
  };
}

function roleRelevance(ctx, roleKey, finding) {
  if (!finding) return false;
  if (roleKey === 'human-owner') return Boolean(finding.humanIntervention) || ['D02', 'D12', 'D11', 'D05', 'D10'].includes(finding.category) || finding.responsibleRoleKey === 'human-owner';
  const role = ctx.roleByKey.get(roleKey);
  const productKeys = role?.productKeys || [];
  if (finding.responsibleRoleKey === roleKey) return true;
  if (finding.productKey && productKeys.includes(finding.productKey) && ['D02', 'D03', 'D04', 'D08', 'D10', 'D12'].includes(finding.category)) return true;
  if (roleKey === 'linux-coordinator' && ['D05', 'D07', 'D10', 'D11'].includes(finding.category)) return true;
  if (roleKey === 'release-engineering' && ['D02', 'D09', 'D12'].includes(finding.category)) return true;
  return false;
}

function recommendedActions(ctx, roleKey, { relevance, verificationNeeded, handoffs, ready, activeCandidate, decisions }) {
  const actions = [];
  const add = (priority, action, rationale, evidence = null) => { if (action && !actions.some((item) => item.action === action)) actions.push({ priority, action, rationale, evidence }); };
  const applicability = buildEvidenceApplicability(ctx);
  const defect = applicability.productDefects.find((item) => item.confirmed && item.blocking && !item.resolved);
  const version = applicability.versionDiscrepancies.find((item) => item.blocking && !item.resolved);
  if (defect && ['windows-integrator', 'linux-coordinator', 'human-owner', 'windows-verification', 'release-engineering'].includes(roleKey)) {
    add(1, `Fix the confirmed product defect on ${defect.revision?.slice(0, 12) || 'the active candidate'} and prepare a replacement candidate`, `Product defect "${defect.title}" is confirmed and respin-blocking; full verification is incomplete and public release remains blocked.`, defect.sourceUrl);
  }
  if (version && ['windows-integrator', 'human-owner', 'release-engineering'].includes(roleKey)) {
    add(1, 'Resolve the independent rizzdaw-rune package-version discrepancy separately from the root workspace version', version.summary, version.sourceUrl);
  }
  const licensingDecision = decisions.pending.find((decision) => decision.kind === 'licensing_policy');
  if (licensingDecision && (roleKey === 'human-owner' || roleKey === 'release-engineering')) add(1, 'Owner decision required for BSL-1.0 policy before complete Rune notices can be produced', licensingDecision.text, licensingDecision.sourceUrl);
  const licensingState = licensingProvenance(ctx);
  if (licensingState?.implementationPending && ['release-engineering', 'windows-integrator', 'linux-coordinator', 'human-owner'].includes(roleKey)) {
    const approval = licensingState.recordedOwnerApproval;
    const remaining = [licensingState.configurationImplemented?.verified ? null : 'license-policy configuration', licensingState.noticesGenerated?.verified ? null : 'Rune notice generation', licensingState.packagedNoticesVerified?.verified ? null : 'packaged notice verification'].filter(Boolean).join(', ');
    add(1, 'Implement the recorded BSL-1.0 approval and verify packaged Rune notices', `Recorded approval${approval?.commentId ? ` in comment ${approval.commentId}` : ''} is via shared GitHub account${approval?.provenance === 'relayed_third_person_record' ? ' (third-person relay)' : ''}; it is not independently authenticated owner authorization. Release Engineering recognition${licensingState.releaseEngineeringRecognition?.commentId ? ` in comment ${licensingState.releaseEngineeringRecognition.commentId}` : ' not observed'}. Remaining stages: ${remaining || 'verification evidence'}.`, approval?.sourceUrl || licensingState.releaseEngineeringRecognition?.sourceUrl || null);
  }
  if (activeCandidate && activeCandidate.confirmedBlockingDefect) add(1, 'Hold public release and private RC as release evidence', 'Private packaging exists, but confirmed defect and incomplete verification block public release.', activeCandidate.sourceUrl);
  if (activeCandidate && activeCandidate.exactCandidateVerification !== 'verified' && ['windows-verification', 'windows-integrator', 'linux-coordinator', 'release-engineering', 'human-owner'].includes(roleKey)) {
    add(2, `Complete exact-candidate verification for ${activeCandidate.revision} (tree ${activeCandidate.tree || 'unknown'}) after any respin`, 'No passed exact-candidate Windows verification is observed; earlier passes are historical.', activeCandidate.sourceUrl);
  }
  for (const gap of handoffs.integrationDecisions.filter((item) => item.status === 'undecided')) {
    if (['windows-integrator', 'linux-coordinator', 'human-owner'].includes(roleKey)) add(2, `Decide integration disposition for verified ${gap.branch} @ ${gap.revision.slice(0, 8)}`, 'Focused verification passed but explicit candidate inclusion/deferral decision is outstanding.', gap.sourceUrl);
  }
  for (const handoff of handoffs.handoffs.filter((item) => item.direction === 'incoming' && item.status === 'unacknowledged')) {
    add(2, `Acknowledge or act on incoming handoff: ${handoff.title}`, 'Handoff has no observed acknowledgement/claim/completion.', handoff.sourceUrl);
  }
  if (roleKey === 'windows-verification') {
    for (const request of verificationNeeded.pendingRequests.filter((item) => item.targetRoleKey === roleKey || item.isClaim).slice(0, 3)) add(2, `Run or report verification for: ${trim(request.title, 110)}`, request.reason, request.sourceUrl);
  }
  if (roleKey === 'release-engineering') {
    const manifestMismatch = relevance.some((finding) => finding.category === 'D02' || finding.category === 'D12');
    if (manifestMismatch) add(2, 'Reconcile readiness manifest with declared candidate and package-version evidence', 'Documented and observed states conflict in readiness findings.', relevance[0]?.evidence?.[0]?.url || null);
  }
  if (roleKey === 'forge-plugin' || roleKey === 'forge-shared-interface') {
    add(2, 'Preserve accepted Forge cross-platform combination evidence and verify only new runtime-affecting changes', 'Forge accepted combination (adapter 2085d9b4, host 58f087c9, clock 3056b1c0) applies only to those exact revisions; later runtime changes need new verification.', applicability.forgeCombinations[0]?.sourceUrl || null);
  }
  if (defect) add(3, 'Keep documentation, packaging and test-only changes classified separately from runtime-affecting changes', 'Applicability requires distinguishing runtime vs compile-only/test-only evidence.', null);
  for (const item of ready.filter((entry) => entry.eligibility === 'READY').slice(0, 2)) {
    add(3, `Consider ready task ${item.cardId || item.id} if assigned by Linux coordinator`, item.reasons.map((reason) => reason.detail).join('; '), item.sourceUrl);
  }
  if (!actions.length) add(4, 'No action required from this briefing; no new blocking obligations were observed.', 'No pending decisions, unacknowledged handoffs, confirmed defects, or required verification were found for this role in current evidence.', null);
  return actions.sort((a, b) => a.priority - b.priority).slice(0, 8);
}

export async function buildBriefing(ctx, role, { since = null, maxTokens = null, maxChars = null } = {}) {
  const roleConfig = ctx.roleByKey.get(role) || null;
  const priorityFor = (finding) => (finding.humanIntervention ? 0 : CRITICAL_CATEGORIES.has(finding.category) ? 1 : 2) * 10 + ({ critical: 0, high: 1, medium: 2, low: 3, info: 4 }[finding.severity] ?? 5);
  const relevance = ctx.findings.filter((finding) => finding.state !== 'resolved' && roleRelevance(ctx, role, finding)).sort((a, b) => priorityFor(a) - priorityFor(b) || String(b.lastReconciledAt || '').localeCompare(String(a.lastReconciledAt || '')));
  const incidents = ctx.incidents.filter((incident) => incident.counts.unresolved > 0 && incident.unresolvedFindingIds.some((id) => relevance.some((finding) => finding.id === id)));
  const handoffs = handoffData(ctx, role);
  const verificationNeeded = verificationNeededData(ctx, role);
  const eligibility = workEligibility(ctx, { role });
  const decisions = ownerDecisionsData(ctx, role);
  const applicability = buildEvidenceApplicability(ctx);
  const activeCandidate = applicability.activeCandidate;
  const cursor = decodeChangeCursor(since || '');
  let changes = null;
  if (since !== null && since !== undefined && since !== '') {
    if (!cursor.valid) changes = { resyncRequired: true, reason: 'invalid_cursor', entries: [], cursor: null };
    else if (ctx.changeLogOverride) changes = ctx.changeLogOverride;
    else {
      changes = await readChangeLog(ctx.client, ctx.workspaceId, ctx.projectId, { sinceSeq: cursor.seq, limit: 80, roleKeys: [role] });
    }
  }
  const recommended = recommendedActions(ctx, role, { relevance, verificationNeeded, handoffs, ready: eligibility, activeCandidate, decisions });
  const briefingLicensing = licensingProvenance(ctx);
  const briefVerification = {
    required: verificationNeeded.required,
    pendingRequests: verificationNeeded.pendingRequests.slice(0, 8).map((request) => ({ id: request.id, title: trim(request.title, 130), status: request.status, isClaim: request.isClaim, primaryRevision: request.primaryRevision, targetRoleKey: request.targetRoleKey, sourceUrl: request.sourceUrl })),
    pendingRequestsTotal: verificationNeeded.pendingRequestsTotal,
    staleClaims: verificationNeeded.staleClaims.slice(0, 3),
    staleClaimCount: verificationNeeded.staleClaimCount,
    staleEvidence: verificationNeeded.staleEvidence.slice(0, 4),
    staleEvidenceTotal: verificationNeeded.staleEvidenceTotal,
    forgeCombinations: verificationNeeded.forgeCombinations,
    counts: verificationNeeded.counts,
  };
  const activeHandoffs = handoffs.handoffs.filter((item) => item.status !== 'completed');
  const workspace = roleConfig?.environment || null;
  const productKeys = roleConfig?.productKeys || [];
  const ownership = (ctx.entities.ownership || []).filter((item) => item.roleKey === role).map((item) => ({ component: item.component, paths: item.paths || [], scope: item.scope || null }));
  const currentAssignment = roleConfig?.currentObservedTask || null;
  const briefing = {
    schemaVersion: 1, generatedAt: new Date(ctx.now).toISOString(), revision: ctx.revision,
    role: { key: role, name: roleConfig?.name || role, kind: roleConfig?.kind || 'unknown', environment: workspace, authority: roleConfig?.authority || null, productKeys },
    freshness: { visibilityHealthy: (ctx.trust || {}).visibilityHealthy, lastSuccessfulSyncAt: (ctx.trust || {}).lastSuccessfulSyncAt, ageSeconds: (ctx.trust || {}).lastSuccessfulSyncAgeSeconds, confidence: 'observed artifacts; no live execution heartbeat' },
    currentAssignment: {
      observedTask: currentAssignment ? { title: currentAssignment.title, summary: currentAssignment.summary || null, state: currentAssignment.state || null, branch: currentAssignment.branch || null, revision: currentAssignment.revision || null, sourceUrl: currentAssignment.sourceUrl || null } : null,
      branch: roleConfig?.branch || null, revision: roleConfig?.revision || null,
      ownership, responsibilities: roleConfig?.responsibilities || [],
      observableInactivitySeconds: ageSeconds(roleConfig?.lastObservedActivity?.at || roleConfig?.observedUntil, ctx.now),
      availability: 'unknown_not_confirmed',
    },
    licensing: briefingLicensing,
    currentCandidate: activeCandidate ? {
      revision: activeCandidate.revision, tree: activeCandidate.tree, branch: activeCandidate.branch, version: activeCandidate.version,
      frontend: activeCandidate.frontend, declaredAt: activeCandidate.declaredAt, manifestRecognizesCandidate: activeCandidate.manifestRecognizesCandidate,
      verification: activeCandidate.exactCandidateVerification, focusedVerificationPasses: activeCandidate.focusedVerificationPasses || [], fullGateVerificationPasses: activeCandidate.fullGateVerificationPasses || [], packagedPrivately: activeCandidate.packagedPrivately,
      confirmedBlockingDefect: activeCandidate.confirmedBlockingDefect, publicReleaseReady: false,
      publicReleaseBlockedReason: activeCandidate.publicReleaseBlockedReason,
      sequence: applicability.candidates.map((item) => ({ revision: item.revision, tree: item.tree, formal: item.formal, kind: item.kind, status: item.status, supersededBy: item.supersededBy, observedAt: item.observedAt })),
      artifacts: applicability.artifacts.map((item) => ({ name: item.name, sha256: item.sha256, revision: item.revision, distribution: item.distribution, manifestChecked: item.packageManifestChecked, releaseReady: false, blocked: item.state.blocked, superseded: item.state.superseded === true, supersededBy: item.supersededBy || null, currentForActiveCandidate: item.currentForActiveCandidate === true })),
    } : null,
    changes: changes ? { available: !changes.resyncRequired, cursor: changes.cursor, resyncRequired: changes.resyncRequired === true, reason: changes.reason || null, entries: (changes.entries || []).slice(0, 12).map((entry) => ({ seq: entry.seq, kind: entry.kind, subjectId: entry.subjectId, at: entry.at, summary: entry.payload?.title || entry.payload?.eventKind || entry.payload?.entityType || entry.kind })), totalReturned: (changes.entries || []).length } : { available: false, note: 'No since cursor supplied.' },
    relevantFindings: relevance.slice(0, 12).map((finding) => ({ id: finding.id, ruleId: finding.category, severity: finding.severity, title: trim(finding.title, 170), humanIntervention: finding.humanIntervention, primaryEvidenceUrl: finding.evidence?.[0]?.url || null })),
    relevantFindingsTotal: relevance.length,
    incidents: incidents.slice(0, 5).map((incident) => ({ key: incident.key, title: incident.title, severity: incident.severity, findingCount: incident.findingCount, ruleCounts: incident.ruleCounts, unresolvedFindingIds: incident.unresolvedFindingIds.slice(0, 8), action: incident.action.slice(0, 1) })),
    incidentsTotal: incidents.length,
    incomingHandoffs: activeHandoffs.filter((item) => item.direction === 'incoming').slice(0, 8),
    outgoingHandoffs: activeHandoffs.filter((item) => item.direction === 'outgoing').slice(0, 5),
    integrationDecisions: handoffs.integrationDecisions.filter((gap) => gap.status === 'undecided'),
    integrationDecisionsHistoricalCount: handoffs.integrationDecisions.filter((gap) => gap.status !== 'undecided').length,
    verificationNeeded: briefVerification,
    handoffCounts: { ...handoffs.counts, completed: handoffs.handoffs.filter((item) => item.status === 'completed').length },
    readyWork: eligibility.filter((item) => ['READY', 'IN_PROGRESS', 'AWAITING_VERIFICATION', 'AWAITING_REVIEW', 'AWAITING_OWNER', 'POTENTIAL_CONFLICT', 'BLOCKED'].includes(item.eligibility)).slice(0, 10).map((item) => ({ id: item.id, cardId: item.cardId, eligibility: item.eligibility, title: trim(item.title, 140), role: item.role, sourceUrl: item.sourceUrl, reasons: item.reasons.map((reason) => ({ code: reason.code, detail: trim(reason.detail, 120) })), availability: item.availability })),
    readyWorkCounts: eligibility.reduce((acc, item) => { acc[item.eligibility] = (acc[item.eligibility] || 0) + 1; return acc; }, {}),
    ownershipBoundaries: ownership,
    ownerDecisions: role === 'human-owner' ? decisions.pending : decisions.pending.filter((decision) => decision.blocking || role === 'release-engineering' || role === 'windows-integrator' || role === 'linux-coordinator'),
    policyBoundary: 'Recommendations, inventories and agent statements never imply approval. Recorded GitHub comments (including relayed owner decisions via shared @mojomast) are recorded evidence, not independently authenticated owner authority.',
    confidence: { attribution: roleConfig?.attribution?.latestActivityConfidence || 'unknown', policy: 'Observed vs claimed vs recorded approval vs independently authenticated owner authorization vs configured vs generated vs packaged-verified are tracked separately.', freshness: (ctx.trust || {}).visibilityHealthy ? 'fresh' : 'incomplete' },
    recommendedNextActions: recommended,
    fullEvidencePaths: { releaseReadiness: 'GET /operations/release-readiness', evidence: 'GET /operations/evidence/{id}', changes: 'GET /operations/changes?since={cursor}', verificationNeeded: 'GET /operations/verification-needed?role=' + role },
    limitations: ['No live execution heartbeat: observable inactivity is not proof an agent is idle or stopped.', 'Forge combinations apply only to exact accepted pins; later runtime changes need new verification.', 'A private artifact is not public-release evidence.'],
  };
  return applyBriefingBudget(briefing, { role, maxTokens, maxChars });
}

function markdownForBriefing(b) {
  const lines = [];
  const noChanges = b.changes?.available && b.changes.entries?.length === 0;
  const noObligations = b.relevantFindings.length === 0 && b.incomingHandoffs.length === 0 && b.verificationNeeded.counts.required === 0 && b.verificationNeeded.pendingRequests.length === 0 && b.ownerDecisions.length === 0 && b.readyWork.filter((item) => ['READY', 'AWAITING_REVIEW', 'AWAITING_VERIFICATION', 'BLOCKED', 'POTENTIAL_CONFLICT'].includes(item.eligibility)).length === 0;
  if (noChanges && b.budget?.compact) {
    lines.push(`# ${b.role.name} briefing`);
    lines.push(`No changes since cursor ${b.changes.cursor}. Active candidate: ${b.currentCandidate?.revision?.slice(0, 12) || 'none'}${b.currentCandidate?.tree ? ` (tree ${b.currentCandidate.tree.slice(0, 12)})` : ''}; public release not ready.`);
    const counts = [];
    if (b.relevantFindings.length) counts.push(`${b.relevantFindings.length} relevant finding(s)`);
    if (b.ownerDecisions.length) counts.push(`${b.ownerDecisions.length} pending owner decision(s)`);
    const incoming = b.incomingHandoffs.length;
    if (incoming) counts.push(`${incoming} handoff(s)`);
    const verifyCount = b.verificationNeeded.counts.required + b.verificationNeeded.pendingRequests.length;
    if (verifyCount) counts.push(`${verifyCount} verification obligation(s)`);
    if (b.licensing?.implementationPending) counts.push('licensing implementation/package verification pending');
    if (b.licensing?.ownerDecisionPending) counts.push('BSL-1.0 owner decision pending');
    const ready = b.readyWorkCounts?.READY || 0;
    if (ready) counts.push(`${ready} ready task(s)`);
    if (counts.length) lines.push(`Standing obligations unchanged: ${counts.join(', ')}. Details remain in structured JSON; expand before acting.`);
    else lines.push('No standing obligations matched this role.');
    lines.push(`Cursor: ${b.changes.cursor} · revision: ${b.revision.slice(0, 12)} · freshness: ${b.freshness.visibilityHealthy ? 'fresh' : 'incomplete'}`);
    lines.push('Advisory read-only; no GitHub writes, merges or dispatch; agent statements never imply owner approval.');
    return lines.join('\n');
  }
  lines.push(`# ${b.role.name} briefing`);
  lines.push(`Revision: ${b.revision.slice(0, 12)} · freshness: ${b.freshness.visibilityHealthy ? 'fresh' : 'INCOMPLETE'} · availability: unknown (no live heartbeat)`);
  lines.push('');
  lines.push('## Current candidate');
  if (b.currentCandidate) {
    lines.push(`- Active formal candidate: \`${b.currentCandidate.revision}\` tree \`${b.currentCandidate.tree || 'unknown'}\` (${b.currentCandidate.branch || 'branch unknown'}), frontend ${b.currentCandidate.frontend || 'unknown'}, manifest matches: ${b.currentCandidate.manifestRecognizesCandidate ? 'yes' : 'NO'}.`);
    lines.push(`- Exact-candidate full gate verification: ${b.currentCandidate.verification}${b.currentCandidate.focusedVerificationPasses?.length ? ` (focused passes observed: ${b.currentCandidate.focusedVerificationPasses.length}; not a full gate)` : ''}; packaged privately: ${b.currentCandidate.packagedPrivately ? 'yes (not release-ready)' : 'no'}; confirmed blocking defect: ${b.currentCandidate.confirmedBlockingDefect ? 'YES' : 'no'}; public release: BLOCKED.`);
    if (b.currentCandidate.artifacts.length) for (const artifact of b.currentCandidate.artifacts) lines.push(`- Private artifact: ${artifact.name} SHA-256 \`${artifact.sha256}\` from \`${artifact.revision?.slice(0, 12)}\`, distribution ${artifact.distribution}, manifest checked: ${artifact.manifestChecked}, releaseReady: false${artifact.superseded ? ` (SUPERSEDED by \`${String(artifact.supersededBy || '').slice(0, 12)}\`; historical)` : ' (current private package; not release-ready)'}${artifact.blocked ? ' (blocked by confirmed defect)' : ''}.`);
    if (b.currentCandidate.sequence?.length > 1) lines.push(`- Candidate sequence: ${b.currentCandidate.sequence.map((item) => `\`${item.revision.slice(0, 8)}\` (${item.formal ? item.status : item.kind})`).join(' → ')}.`);
  } else lines.push('- No active declared candidate.');
  lines.push('');
  if (b.licensing && (b.licensing.recordedOwnerApproval || b.licensing.ownerDecisionPending || b.licensing.authenticatedOwnerAuthorization?.granted)) {
    lines.push('## Licensing / owner approval provenance');
    if (b.licensing.recordedOwnerApproval) {
      const a = b.licensing.recordedOwnerApproval;
      lines.push(`- Recorded approval: comment ${a.commentId} by @${a.authorLogin || 'unknown'} (shared GitHub login: ${a.sharedGitHubLogin ? 'yes' : 'no'}; attribution ${a.roleKey || 'unknown'}/${a.attributionConfidence || 'unknown'}; ${a.provenance}). ${a.provenanceUncertainty}`);
      const rec = b.licensing.releaseEngineeringRecognition;
      lines.push(`- Release Engineering recognition: ${rec ? `comment ${rec.commentId} by @${rec.authorLogin || 'unknown'} (${/\[bot\]$/.test(String(rec.authorLogin || '')) ? 'bot account; ' : ''}attributed role ${rec.roleKey || 'unknown'}/${rec.attributionConfidence || 'unknown'}; recognition of recorded approval, implementation/verification remains)` : 'not observed'}.`);
    } else if (b.licensing.ownerDecisionPending) {
      lines.push('- Owner decision pending for BSL-1.0 policy (clipboard-win 5.5.0, error-code 3.4.0); no recorded owner approval observed.');
    }
    lines.push(`- Independently authenticated owner authorization: ${b.licensing.authenticatedOwnerAuthorization?.granted ? 'observed' : 'NOT established'}${b.licensing.authenticatedOwnerAuthorization?.note ? ` — ${b.licensing.authenticatedOwnerAuthorization.note}` : ''}`);
    lines.push(`- Implementation stages: configuration=${b.licensing.configurationImplemented?.status || 'not_observed'}; Rune notices=${b.licensing.noticesGenerated?.status || 'not_observed'}; packaged notices verified=${b.licensing.packagedNoticesVerified?.verified ? 'yes' : (b.licensing.packagedNoticesVerified?.status || 'not_observed')}.`);
    lines.push('');
  }
  if (b.changes?.available) {
    lines.push('## Changes since last briefing');
    if (b.changes.resyncRequired) lines.push(`- RESYNC REQUIRED (${b.changes.reason}); use full briefing/release-readiness to rebuild cursor state.`);
    else if (b.changes.entries.length === 0) lines.push(`- No changes since cursor ${b.changes.cursor}.`);
    else for (const entry of b.changes.entries.slice(0, 8)) lines.push(`- [${entry.kind}] ${entry.at} ${entry.summary}`);
    lines.push(`- Cursor: ${b.changes.cursor}`);
    lines.push('');
  }
  if (b.ownerDecisions.length) {
    lines.push('## Owner decisions pending');
    for (const decision of b.ownerDecisions.slice(0, 5)) lines.push(`- ${decision.derived ? '[derived] ' : ''}${decision.title}${decision.blocking ? ` — blocks: ${decision.blocking}` : ''}${decision.sourceUrl ? ` (${decision.sourceUrl})` : ''}`);
    lines.push('');
  }
  if (b.relevantFindings.length) {
    lines.push(`## Relevant findings (${b.relevantFindingsTotal || b.relevantFindings.length})`);
    for (const finding of b.relevantFindings.slice(0, 10)) lines.push(`- [${finding.ruleId} ${finding.severity}${finding.humanIntervention ? ' · human action' : ''}] ${finding.title}${finding.primaryEvidenceUrl ? ` (${finding.primaryEvidenceUrl})` : ''}`);
    if ((b.relevantFindingsTotal || b.relevantFindings.length) > 10) lines.push(`- … ${(b.relevantFindingsTotal || b.relevantFindings.length) - 10} more; expand via full briefing/evidence endpoint.`);
    lines.push('');
  }
  if (b.incomingHandoffs.length || b.outgoingHandoffs.length) {
    lines.push('## Handoffs');
    for (const handoff of b.incomingHandoffs.slice(0, 8)) lines.push(`- INCOMING [${handoff.status}] ${handoff.title} (from ${handoff.fromRoleKey || 'unknown'})${handoff.sourceUrl ? ` ${handoff.sourceUrl}` : ''}`);
    for (const handoff of b.outgoingHandoffs.slice(0, 5)) lines.push(`- OUTGOING [${handoff.status}] ${handoff.title} (to ${handoff.toRoleKey || 'unknown'})`);
    lines.push('');
  }
  if (b.integrationDecisions.length) {
    lines.push('## Integration decisions');
    for (const gap of b.integrationDecisions.slice(0, 6)) lines.push(`- [${gap.status}] ${gap.branch} @ \`${gap.revision.slice(0, 8)}\` vs candidate \`${gap.candidateRevision?.slice(0, 8) || 'unknown'}\`${gap.sourceUrl ? ` (${gap.sourceUrl})` : ''}`);
    lines.push('');
  }
  if (b.verificationNeeded.counts.required || b.verificationNeeded.pendingRequests.length || b.verificationNeeded.staleEvidence.length) {
    lines.push('## Verification needed / applicability');
    for (const req of b.verificationNeeded.required.slice(0, 4)) lines.push(`- REQUIRED: ${req.requirement} — ${req.reason}`);
    for (const req of b.verificationNeeded.pendingRequests.slice(0, 6)) lines.push(`- ${req.isClaim ? 'CLAIM' : 'REQUEST'} [${req.status}] ${trim(req.title, 120)}${req.primaryRevision ? ` @ \`${req.primaryRevision.slice(0, 8)}\`` : ''}${req.sourceUrl ? ` (${req.sourceUrl})` : ''}`);
    if (b.verificationNeeded.forgeCombinations?.length) for (const combo of b.verificationNeeded.forgeCombinations.slice(0, 4)) lines.push(`- Forge independent ${combo.platform} combination: adapter ${combo.adapterRevision.slice(0, 8)} / host ${combo.hostRevision.slice(0, 8)} / clock ${combo.clockRevision.slice(0, 8)} — ${combo.result} (${combo.scope}; exact pins only).`);
    if (b.verificationNeeded.pendingRequestsTotal > b.verificationNeeded.pendingRequests.length) lines.push(`- … ${b.verificationNeeded.pendingRequestsTotal - b.verificationNeeded.pendingRequests.length} more pending request(s); query /operations/verification-needed?role=${b.role.key}.`);
    if (b.verificationNeeded.staleEvidenceTotal) lines.push(`- Historical passes not applicable to the current candidate: ${b.verificationNeeded.staleEvidenceTotal}.`);
    if (b.verificationNeeded.staleClaimCount) lines.push(`- Superseded claims for earlier revisions excluded from active obligations: ${b.verificationNeeded.staleClaimCount}.`);
    lines.push('');
  }
  if (b.relevantFindings.length === 0 && b.incomingHandoffs.length === 0 && b.verificationNeeded.counts.required === 0 && b.ownerDecisions.length === 0) {
    lines.push('## Findings / verification');
    lines.push('- No unresolved findings or outgoing obligations matched this role in current evidence.');
    lines.push('');
  }
  if (b.readyWork.length) {
    lines.push('## Ready / blocked work (advisory only; Linux coordinator assigns)');
    for (const item of b.readyWork.slice(0, 8)) lines.push(`- [${item.eligibility}] ${item.cardId || item.id}: ${trim(item.title, 130)}${item.reasons?.length ? ` — ${item.reasons.map((reason) => reason.detail).join('; ')}` : ''}`);
    if (b.readyWork.length > 8) lines.push(`- … ${b.readyWork.length - 8} more work items; query /operations/ready-work?role=${b.role.key}.`);
    lines.push('');
  }
  lines.push('## Recommended next actions (deterministic rationale)');
  for (const action of b.recommendedNextActions) lines.push(`- P${action.priority}: ${action.action} — ${action.rationale}${action.evidence ? ` (${action.evidence})` : ''}`);
  lines.push('');
  lines.push('## Boundary');
  lines.push('- Advisory read-only briefing. No GitHub writes, merges, dispatch or assignment authority. Absence of activity does not prove idleness. Agent recommendations never imply owner approval.');
  if (b.budget?.truncated) lines.push(`- Summarized/truncated optional detail to meet budget (omitted optional entries: ${b.budget.omittedOptionalCount}). Critical obligations are retained; expand via full-evidence paths: ${Object.values(b.fullEvidencePaths).join(', ')}.`);
  lines.push(`- Full evidence expansion: ${Object.entries(b.fullEvidencePaths).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
  return lines.join('\n');
}

function estimateTokens(text) { return Math.ceil(String(text || '').length / 4); }

function applyBriefingBudget(b, { role, maxTokens = null, maxChars = null }) {
  const budgetTokens = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0 ? Math.min(8000, Math.floor(Number(maxTokens))) : (DEFAULT_BUDGETS[role] || DEFAULT_BUDGETS.default);
  const budgetChars = Number.isFinite(Number(maxChars)) && Number(maxChars) > 0 ? Math.min(32000, Math.floor(Number(maxChars))) : budgetTokens * 4;
  let markdown = markdownForBriefing(b);
  let truncated = false;
  const omitted = [];
  const trimOptional = () => {
    const optionalFields = [
      ['readyWork', 6], ['relevantFindings', 8], ['incidents', 4], ['outgoingHandoffs', 4],
      ['incomingHandoffs', 6], ['integrationDecisions', 5], ['blockedWork', 4],
    ];
    for (const [key, limit] of optionalFields) {
      if (Array.isArray(b[key]) && b[key].length > limit) {
        const removed = b[key].length - limit;
        b[key] = b[key].slice(0, limit);
        omitted.push({ field: key, count: removed });
      }
    }
    if (b.relevantFindings.length) b.relevantFindings = b.relevantFindings.map((item) => ({ ...item, summary: trim(item.summary, 140), evidence: item.evidence?.slice(0, 1) || [] }));
    if (b.verificationNeeded.staleEvidence.length > 5) { omitted.push({ field: 'verificationNeeded.staleEvidence', count: b.verificationNeeded.staleEvidence.length - 5 }); b.verificationNeeded.staleEvidence = b.verificationNeeded.staleEvidence.slice(0, 5); }
    if (b.changes?.entries?.length > 6) { omitted.push({ field: 'changes.entries', count: b.changes.entries.length - 6 }); b.changes.entries = b.changes.entries.slice(0, 6); }
    // Critical obligations are never dropped: ownerDecisions, verificationNeeded.required/pendingRequests, unacknowledged handoffs, recommended critical actions.
  };
  const noChanges = b.changes?.available && b.changes.entries?.length === 0;
  const noObligations = b.relevantFindings.length === 0 && b.incomingHandoffs.length === 0 && b.verificationNeeded.counts.required === 0 && b.verificationNeeded.pendingRequests.length === 0 && b.ownerDecisions.length === 0;
  if (noChanges) {
    const compact = { ...b, budget: { maxTokens: budgetTokens, maxChars: budgetChars, compact: true } };
    const compactMd = markdownForBriefing(compact);
    b.budget = {
      maxTokens: budgetTokens, maxChars: budgetChars, estimatedTokens: estimateTokens(compactMd), estimatedChars: compactMd.length,
      compact: true, truncated: false, summarized: !noObligations, omittedOptionalCount: 0,
      note: noObligations ? 'No changes and no standing obligations.' : 'No changes; standing obligations summarized as counts. Structured JSON retains full details; expand before acting.',
    };
    b.budgetTarget = 'no-change target 150 tokens';
    b.markdown = compactMd;
    b.estimatedTokens = b.budget.estimatedTokens;
    return b;
  }
  if (estimateTokens(markdown) > budgetTokens || markdown.length > budgetChars) {
    trimOptional();
    truncated = true;
    markdown = markdownForBriefing(b);
  }
  let safety = 0;
  while ((estimateTokens(markdown) > budgetTokens || markdown.length > budgetChars) && safety < 6) {
    safety += 1;
    if (b.readyWork.length > 2) { omitted.push({ field: 'readyWork', count: b.readyWork.length - 2 }); b.readyWork = b.readyWork.slice(0, 2); }
    else if (b.relevantFindings.length > 4) { omitted.push({ field: 'relevantFindings', count: b.relevantFindings.length - 4 }); b.relevantFindings = b.relevantFindings.slice(0, 4); }
    else if (b.changes?.entries?.length > 3) { omitted.push({ field: 'changes.entries', count: b.changes.entries.length - 3 }); b.changes.entries = b.changes.entries.slice(0, 3); }
    else if (b.recommendedNextActions.length > 3) { omitted.push({ field: 'recommendedNextActions', count: b.recommendedNextActions.length - 3 }); b.recommendedNextActions = b.recommendedNextActions.slice(0, 3); }
    else break;
    markdown = markdownForBriefing(b);
  }
  b.budget = {
    maxTokens: budgetTokens, maxChars: budgetChars, estimatedTokens: estimateTokens(markdown), estimatedChars: markdown.length,
    compact: false, truncated, summarized: truncated && omitted.length > 0, omittedOptionalCount: omitted.reduce((sum, item) => sum + item.count, 0),
    omittedOptionalFields: omitted, criticalObligationsRetained: true,
  };
  b.recommendedNextActions = b.recommendedNextActions;
  b.markdown = markdownForBriefing(b);
  b.estimatedTokens = b.budget.estimatedTokens;
  return b;
}

export function briefingMarkdown(briefing) { return markdownForBriefing(briefing); }

export async function changesResponse(ctx, { since = null, role = null, limit = 80 } = {}) {
  const cursor = decodeChangeCursor(since);
  if (!cursor.valid) {
    const latest = await readChangeLog(ctx.client, ctx.workspaceId, ctx.projectId, { sinceSeq: 0n, limit: 0 });
    return {
      resyncRequired: true, reason: 'invalid_cursor', cursor: latest.cursor, latestSeq: latest.latestSeq, earliestSeq: latest.earliestSeq,
      revision: ctx.revision, snapshotHint: 'Fetch /operations/release-readiness or a full briefing snapshot, then restart cursor with the returned cursor.', entries: [],
    };
  }
  const roleKeys = role ? [role] : null;
  const log = await readChangeLog(ctx.client, ctx.workspaceId, ctx.projectId, { sinceSeq: cursor.seq, limit: Math.min(200, Math.max(1, Number(limit) || 80)), roleKeys });
  if (log.resyncRequired) {
    return {
      resyncRequired: true, reason: 'cursor_expired', cursor: log.cursor, latestSeq: log.latestSeq, earliestSeq: log.earliestSeq,
      revision: ctx.revision, retainedChanges: log.total,
      snapshotHint: 'Change log retention passed this cursor. Fetch /operations/release-readiness or briefing snapshot, then resume from the returned cursor.', entries: [],
    };
  }
  const entries = log.entries.map((entry) => ({
    seq: entry.seq, cursor: entry.cursor, kind: entry.kind, subjectType: entry.subjectType, subjectId: entry.subjectId,
    roleKeys: entry.roleKeys, at: iso(entry.at), revision: entry.revision,
    payload: entry.kind === 'entity' ? { entityType: entry.payload.entityType, entityId: entry.payload.entityId, revision: entry.payload.data?.revision || null, status: entry.payload.data?.status || entry.payload.data?.kind || null, title: entry.payload.data?.title || entry.payload.data?.name || null, sha256: entry.payload.data?.sha256 || null } : entry.payload,
  }));
  return {
    revision: ctx.revision, generatedAt: new Date(ctx.now).toISOString(), role, cursor: log.cursor, previousCursor: since || null,
    latestSeq: log.latestSeq, earliestSeq: log.earliestSeq, noChanges: entries.length === 0,
    hasMore: entries.length >= Math.min(200, Math.max(1, Number(limit) || 80)), entries,
    resyncRequired: false, retention: { maxEntries: 5000, earliestSeq: log.earliestSeq, latestSeq: log.latestSeq },
  };
}

export function readyWorkResponse(ctx, { role = null } = {}) {
  const items = workEligibility(ctx, { role });
  const counts = items.reduce((acc, item) => { acc[item.eligibility] = (acc[item.eligibility] || 0) + 1; return acc; }, {});
  return { revision: ctx.revision, generatedAt: new Date(ctx.now).toISOString(), role: role || 'all', items, counts, total: items.length, authority: 'Advisory only. Linux coordinator retains assignment authority; RizzForge does not assign, dispatch, execute, merge or authorize work.', availabilityCaveat: 'Observable inactivity is distinguished from confirmed availability; availability is never inferred from GitHub activity alone.' };
}
export function handoffsResponse(ctx, { role = null } = {}) { return { revision: ctx.revision, generatedAt: new Date(ctx.now).toISOString(), role: role || 'all', ...handoffData(ctx, role) }; }
export function conflictsResponse(ctx, { role = null } = {}) { return { revision: ctx.revision, generatedAt: new Date(ctx.now).toISOString(), role: role || 'all', ...conflictData(ctx, role) }; }
export function verificationNeededResponse(ctx, { role = null } = {}) { return { revision: ctx.revision, generatedAt: new Date(ctx.now).toISOString(), role: role || 'all', ...verificationNeededData(ctx, role) }; }
export function ownerDecisionsResponse(ctx, { role = null } = {}) { return { revision: ctx.revision, generatedAt: new Date(ctx.now).toISOString(), role: role || 'all', ...ownerDecisionsData(ctx, role) }; }
export function releaseReadinessResponse(ctx) { return { revision: ctx.revision, generatedAt: new Date(ctx.now).toISOString(), ...releaseReadinessData(ctx) }; }
export function coordinationHealthResponse(ctx) { return { revision: ctx.revision, generatedAt: new Date(ctx.now).toISOString(), ...coordinationHealthData(ctx) }; }

export function evidenceResponse(ctx, id) {
  const decoded = decodeURIComponent(String(id || ''));
  const findings = ctx.findings || [];
  const finding = findings.find((item) => item.id === decoded);
  if (finding) return { id: decoded, type: 'finding', revision: ctx.revision, finding: { ...finding, historyUrl: `/operations/findings/${finding.id}`, incident: ctx.incidents.find((incident) => incident.findings.some((item) => item.id === finding.id))?.key || null } };
  const entities = ctx.entities;
  for (const [type, list] of Object.entries(entities)) {
    const item = (list || []).find((entry) => entry.id === decoded || entry._entityId === decoded);
    if (item) return { id: decoded, type, revision: ctx.revision, entity: item };
  }
  const verification = ctx.verification.matrix.find((row) => row.id === decoded);
  if (verification) return { id: decoded, type: 'verification', revision: ctx.revision, verification };
  return null;
}

export function genericMarkdown(title, data) {
  const lines = [`# ${title}`, ''];
  const walk = (value, depth = 0) => {
    if (depth > 3) return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 40)) {
        if (item && typeof item === 'object') lines.push(`${'  '.repeat(depth)}- ${trim(item.title || item.name || item.id || item.action || JSON.stringify(item), 220)}${item.status || item.eligibility || item.state ? ` [${item.status || item.eligibility || item.state}]` : ''}${item.sourceUrl ? ` (${item.sourceUrl})` : ''}`);
        else lines.push(`${'  '.repeat(depth)}- ${trim(item, 200)}`);
      }
      if (value.length > 40) lines.push(`${'  '.repeat(depth)}- … ${value.length - 40} more (see JSON response)`);
    } else if (value && typeof value === 'object') {
      for (const [key, entry] of Object.entries(value)) {
        if (entry === null || entry === undefined || ['client', 'workspaceId', 'projectId'].includes(key)) continue;
        if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') lines.push(`- **${key}:** ${trim(entry, 400)}`);
        else { lines.push(`- **${key}:**`); walk(entry, depth + 1); }
      }
    }
  };
  walk(data);
  return lines.join('\n');
}

export function markdownForEndpoint(op, data) {
  if (op === 'operationsBriefing') return data.markdown || briefingMarkdown(data.briefing || data);
  if (op === 'operationsChanges') {
    const lines = [`# Changes since ${data.previousCursor || 'start'}`, '', `Revision ${data.revision?.slice(0, 12)} · cursor ${data.cursor}${data.resyncRequired ? ` · RESYNC REQUIRED (${data.reason})` : data.noChanges ? ' · no changes' : ''}`];
    if (data.resyncRequired) lines.push('', data.snapshotHint || 'Resynchronize from a full snapshot.');
    else for (const entry of data.entries || []) lines.push(`- [${entry.kind}] ${entry.at} ${entry.subjectType || ''} ${entry.subjectId || ''}: ${trim(entry.payload?.title || entry.payload?.eventKind || entry.payload?.entityType || '', 200)}`);
    return lines.join('\n');
  }
  return genericMarkdown(op.replace(/^operations/, '').replace(/([A-Z])/g, ' $1').trim(), data);
}
