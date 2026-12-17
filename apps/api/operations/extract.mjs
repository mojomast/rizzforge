// Deterministic reconstruction of the observed development operation.
// Input is raw evidence (comments, documents, PRs, branches, commits); output is
// a normalized shadow model separated from authoritative Rizzforge work records.

import { primaryRepository, productMap, productsForBranch, repositoryList } from './config.mjs';
import { truncate } from './evidence.mjs';
import {
  parseDynamicDocuments, parsePullRequestDocument, resolveDocUrl,
} from './extract-docs.mjs';
import {
  attributeRecords, extractCommentAttributions, extractHandoffsAndAcks, extractRequestsAndClaims,
  extractVerificationsFromComments,
} from './extract-observations.mjs';
import {
  branchNameFromText, coverageGroups, createShaResolver, extractSessions, firstLine,
  normalizeText, tokenSet, topicOverlap, verificationCoversGroup,
} from './parsing.mjs';
import { finalizeModel } from './finalize.mjs';

export function normalizeRepository(config, raw, repoId) {
  const configured = repositoryList(config).find((repo) => repo.id === repoId || repo.alias === repoId) || primaryRepository(config);
  return {
    ...configured,
    ...raw,
    id: raw?.fullName || raw?.full_name || configured.id,
    alias: configured.alias,
    htmlUrl: raw?.htmlUrl || raw?.html_url || `https://github.com/${configured.owner}/${configured.name}`,
  };
}

function verificationTextForMatch(v) {
  return `${v.title} ${v.summary} ${v.scope || ''} ${(v.limitations || []).join(' ')} ${v.searchText || ''}`;
}

function negativeScopeText(v) {
  const text = `${(v.limitations || []).join('\n')}\n${v.scope || ''}\n${v.searchText || ''}`;
  const sentences = normalizeText(text).split(/(?<=[.!?\n])\s+/).filter((sentence) =>
    /(?:future work|not run|not done|not yet|remain(?:s)? open|not claimed|not covered|not implemented|has not|have not|pending|not verified|out of scope|not exercised|delegated|not repeated|no custom)/i.test(sentence));
  return sentences.join(' ');
}

export function requestMatchScore(request, verification) {
  if (!verification || verification.isDocOnly) return null;
  if (request.productKey && verification.productKey && request.productKey !== verification.productKey) return null;
  const requestText = `${request.title} ${request.summary || ''} ${request.searchText || ''} ${(request.evidence || []).map((e) => e.label).join(' ')}`.trim();
  const verificationText = verificationTextForMatch(verification);
  const requiresWindows = /\b(?:windows|msvc)\b/i.test(`${request.title} ${request.requiredVerification || ''} ${request.resolution || ''}`);
  if (requiresWindows && verification.platform !== 'windows') return null;
  const requestRev = request.primaryRevision || null;
  const verificationRevs = [verification.primaryRevision, verification.sourceRevision, verification.treeSha, ...(verification.mergeParents || [])].filter(Boolean);
  let revisionMatch = false;
  if (requestRev && verificationRevs.length) {
    revisionMatch = verificationRevs.includes(requestRev);
    if (!revisionMatch) return null;
  }
  const requestVersion = /\b\d+\.\d+\.\d+\b/.exec(`${request.title || ''} ${request.requiredVerification || ''}`)?.[0];
  if (requestVersion && !verificationText.includes(requestVersion)) return null;
  const requestBranch = request.primaryBranch || request.linkedBranch || null;
  const verificationBranches = [verification.branch, verification.primaryBranch, ...branchNameFromText(verification.searchText || '')].filter(Boolean);
  const branchMatch = Boolean(requestBranch && verificationBranches.includes(requestBranch));
  const reqTokens = tokenSet(`${request.title || ''} ${request.requiredVerification || ''} ${request.resolution || ''} ${request.impact || ''} ${(request.evidence || []).map((e) => e.label).join(' ')}`);
  const titleTokens = tokenSet(`${request.title || ''} ${request.requiredVerification || ''}`);
  const verificationTokens = tokenSet(verificationText);
  const overlap = topicOverlap(reqTokens, verificationTokens);
  const titleOverlap = topicOverlap(titleTokens, verificationTokens);
  const negativeOverlap = topicOverlap(reqTokens, tokenSet(negativeScopeText(verification)));
  if (negativeOverlap.length >= 2 && !revisionMatch) return null;
  // Keyword-only matching requires meaningful title/requirement overlap to avoid boilerplate matches.
  if (!revisionMatch && !branchMatch && (overlap.length < 2 || titleOverlap.length < 2)) return null;
  if (overlap.length === 0 && !revisionMatch && !branchMatch) return null;
  const groups = coverageGroups(`${request.title} ${request.requiredVerification || ''} ${request.resolution || ''} ${request.impact || ''} ${(request.evidence || []).map((e) => e.label).join(' ')}`);
  const covered = groups.filter((group) => verificationCoversGroup(group, verification));
  const uncovered = groups.filter((group) => !covered.includes(group));
  if (groups.length && covered.length === 0) return null;
  // Critical negative assertions: if the verification explicitly says a requested aspect is not run, do not treat it as covered.
  if (groups.includes('physical') && verification.physicalAudio === false) { /* partial only */ }
  if (!groups.length && negativeOverlap.length >= 2) return null;
  const score = (revisionMatch ? 5 : 0) + (branchMatch ? 2 : 0) + overlap.length + (requiresWindows && verification.platform === 'windows' ? 1 : 0);
  return {
    score, revisionMatch, branchMatch, overlap, coveredGroups: covered, uncoveredGroups: uncovered,
    satisfaction: uncovered.length === 0 ? 'full' : 'partial',
  };
}

function linkUnifiedRequests(requests, verifications, claims) {
  for (const request of requests) {
    if (request.status === 'completed' || request.sourceStatus === 'passed') continue;
    const candidates = [];
    for (const verification of verifications) {
      if (!['passed', 'failed'].includes(verification.result)) continue;
      if (verification.result === 'failed' && !/compile failure|E0308|failed/i.test(`${request.title} ${request.searchText || ''}`)) continue;
      const match = requestMatchScore(request, verification);
      if (match) candidates.push({ verification, match });
    }
    candidates.sort((a, b) => b.match.score - a.match.score || String(b.verification.occurredAt || '').localeCompare(String(a.verification.occurredAt || '')));
    const best = candidates[0] || null;
    if (best) {
      request.matchedVerificationIds = candidates.map((item) => item.verification.id);
      request.primaryMatchId = best.verification.id;
      request.matchedVerification = {
        id: best.verification.id, title: best.verification.title, result: best.verification.result,
        counts: best.verification.counts, platform: best.verification.platform, revision: best.verification.primaryRevision,
        treeSha: best.verification.treeSha, occurredAt: best.verification.occurredAt,
        sourceUrl: best.verification.source?.url || null, satisfaction: best.match.satisfaction,
        coveredGroups: best.match.coveredGroups, uncoveredGroups: best.match.uncoveredGroups,
        limitations: best.verification.limitations,
      };
      request.satisfaction = best.match.satisfaction;
      request.coverage = { covered: best.match.coveredGroups, uncovered: best.match.uncoveredGroups };
    }
  }
  for (const claim of claims) {
    const candidates = verifications.filter((verification) => ['passed', 'failed'].includes(verification.result) &&
      (!claim.productKey || !verification.productKey || claim.productKey === verification.productKey) &&
      (!claim.primaryRevision || [verification.primaryRevision, verification.sourceRevision, verification.treeSha, ...(verification.mergeParents || [])].includes(claim.primaryRevision)))
      .sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')));
    if (candidates.length) claim.matchedVerificationId = candidates[0].id;
  }
}

function dedupeRecords(list, keyFn, timeFn = () => 0) {
  const map = new Map();
  for (const item of list || []) {
    if (!item) continue;
    const key = keyFn(item);
    if (key === null || key === undefined) continue;
    const existing = map.get(key);
    if (!existing || timeFn(item) >= timeFn(existing)) map.set(key, item);
  }
  return [...map.values()];
}
const timestampMs = (value) => { const ms = Date.parse(value || 0); return Number.isFinite(ms) ? ms : 0; };

export function extractModel(config, rawEvidence, { corrections = [], now = Date.now() } = {}) {
  const evidence = { ...rawEvidence };
  const repository = normalizeRepository(config, evidence.repository, evidence.repositoryId || config.repositories[0].alias);
  // Idempotent ingestion: duplicate deliveries or re-observed edited records collapse
  // to the latest version by stable source identity before extraction.
  const branches = dedupeRecords((evidence.branches || []).map((branch) => ({ ...branch, headSha: branch.headSha || branch.sha, protected: branch.protected === true })), (branch) => branch.name, (branch) => timestampMs(branch.observedAt));
  const commits = dedupeRecords((evidence.commits || []).map((commit) => ({ ...commit, files: commit.files || [], parents: commit.parents || [] })), (commit) => commit.sha, (commit) => timestampMs(commit.committedAt));
  const pullsRaw = dedupeRecords(evidence.pulls || [], (pull) => String(pull.number), (pull) => timestampMs(pull.updatedAt || pull.createdAt));
  const commentsRaw = dedupeRecords(evidence.comments || [], (comment) => comment.commentKey, (comment) => timestampMs(comment.updatedAt || comment.createdAt));
  const documents = dedupeRecords(evidence.documents || [], (doc) => `${doc.path}|${doc.ref}|${doc.refSha}`, (doc) => timestampMs(doc.observedAt));
  const releases = dedupeRecords(evidence.releases || [], (release) => release.tagName, (release) => timestampMs(release.publishedAt));
  const tags = dedupeRecords(evidence.tags || [], (tag) => tag.name, (tag) => timestampMs(tag.observedAt));
  const checks = dedupeRecords(evidence.checks || [], (check) => `${check.refSha || ''}|${check.kind}|${check.checkKey}`, (check) => timestampMs(check.completedAt || check.startedAt));
  const resolver = createShaResolver({ ...evidence, branches, commits, pulls: pullsRaw, comments: commentsRaw, documents, releases, tags });

  const attributions = attributeRecords(config, { ...evidence, branches, commits, pulls: pullsRaw, comments: commentsRaw }, { corrections });
  const pulls = attributions.pulls.map((pull) => ({
    ...pull,
    sessions: extractSessions(pull.body || ''),
    ownerRoleKey: pull.attribution?.roleKey || null,
    attribution: pull.attribution,
    files: pull.files || [],
  }));
  const comments = attributions.comments.map((comment) => ({
    ...comment,
    roleKey: comment.attribution?.roleKey || null,
    confidence: comment.attribution?.confidence || 'unknown',
  }));
  const skeleton = { branches, pulls, commits, documents };
  const docsResult = parseDynamicDocuments(config, documents, { repository, resolver, model: skeleton });

  const verifications = [];
  const pullDocuments = new Map();
  const pullDecisions = [];
  for (const pull of pulls) {
    const parsed = parsePullRequestDocument(config, pull, { repository, resolver, model: skeleton });
    pullDocuments.set(pull.number, parsed);
    if (parsed.verification) verifications.push(parsed.verification);
    pullDecisions.push(...parsed.decisions);
    pull.limitations = parsed.limitations || [];
  }
  const commentVerificationResult = extractVerificationsFromComments(config, repository, comments, pulls, { resolver });
  verifications.push(...commentVerificationResult.verifications);
  verifications.sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')));

  const requestClaimResult = extractRequestsAndClaims(config, repository, comments, pulls, { resolver, verifications });
  const readinessRequests = docsResult.verificationRequests || [];
  const commentRequests = requestClaimResult.requests.map((request) => ({
    ...request,
    ownerRoleKey: request.roleKey || request.requestedByRoleKey || null,
    targetRoleKey: request.targetRoleKey || null,
    searchText: request.searchText || request.summary,
    sourceStatus: 'open',
    isCommentRequest: true,
    authoritativeStatus: false,
  }));
  const claimsAsRequests = requestClaimResult.claims.map((claim) => ({
    id: claim.id,
    title: claim.title,
    summary: claim.summary,
    status: 'claimed',
    sourceStatus: 'claimed',
    isClaim: true,
    ownerRoleKey: claim.claimedByRoleKey,
    claimedByRoleKey: claim.claimedByRoleKey,
    claimedAt: claim.claimedAt,
    targetRoleKey: claim.claimedByRoleKey,
    productKey: claim.productKey,
    primaryRevision: claim.primaryRevision,
    primaryBranch: claim.primaryBranch,
    revisions: claim.revisions,
    evidence: [],
    requestedAt: claim.claimedAt,
    source: claim.source,
    confidence: claim.confidence,
    searchText: claim.searchText || claim.summary,
  }));
  const verificationRequests = [...readinessRequests, ...commentRequests, ...claimsAsRequests];
  linkUnifiedRequests(verificationRequests, verifications, requestClaimResult.claims);

  // Handoffs use all comments for acknowledgements across PRs, not only PR #7.
  const handoffResult = extractHandoffsAndAcks(config, repository, comments, pulls, {
    verifications, statusReports: requestClaimResult.statusReports, claims: requestClaimResult.claims,
  });
  // Add structured ownership/handoff entries from the ownership document.
  for (const worker of docsResult.tempWorkers || []) {
    const targetRole = /windows/i.test(worker.handoff || '') ? 'windows-integrator' : /release engineering/i.test(worker.handoff || '') ? 'release-engineering' : 'linux-coordinator';
    if (worker.status === 'active') {
      handoffResult.handoffs.push({
        id: `handoff:doc:${worker.id}`, fromRoleKey: 'linux-coordinator', toRoleKey: targetRole,
        title: `Temporary worker transfer → ${worker.name}`, requestText: `${worker.lastAssignment} · ${worker.handoff}`,
        requestedAt: docsResult.fragments?.ownership?.snapshotAt || null,
        sourceUrl: worker.sourceUrl, sourceId: worker.id, status: 'unacknowledged',
        acknowledgement: null, claim: null, completion: null, confidence: 'strongly_inferred',
      });
    }
  }

  const decisions = [...pullDecisions];
  for (const comment of comments) {
    if (!comment.roleKey) continue;
    const body = normalizeText(comment.body);
    const commentId = String(comment.commentKey).split(':')[1];
    const topics = detectDecisionTopicsLocal(body);
    const isOwnerDecision = comment.roleKey === 'human-owner' &&
      /(?:owner (?:decision|priority change|approved|directed)|owner-gated|Decisions for the owner|Owner decisions requested)/i.test(body);
    const isDirective = topics.length > 0 && /\b(?:keep|retain|raise|lower|defer|approve|assign|owns|owner|decision)\b/i.test(body) &&
      ['human-owner', 'linux-coordinator', 'windows-integrator'].includes(comment.roleKey);
    if (isOwnerDecision || (isDirective && comment.pullNumber === 2)) {
      decisions.push({
        id: `decision:comment:${commentId}`,
        title: truncate(firstLine(body, 220), 220),
        text: truncate(body, 5000),
        kind: isOwnerDecision ? 'owner_directive' : 'coordination_directive',
        status: isOwnerDecision ? 'accepted' : 'observed',
        roleKey: comment.roleKey,
        decidedAt: comment.createdAt,
        requestedAt: isOwnerDecision ? comment.createdAt : null,
        sourceUrl: comment.htmlUrl,
        sourceId: comment.commentKey,
        pullNumber: comment.pullNumber,
        topics,
        supersedes: /supersedes|superseding|replaces|priority change|correction to/i.test(body),
        confidence: comment.attribution?.confidence || 'strongly_inferred',
      });
    }
  }
  // PR #7 decision directive from body is already in pullDecisions (accepted_directive).

  const model = finalizeModel(config, {
    repository, branches, commits, pulls, comments, documents, releases, tags, checks,
    documentsResult: docsResult, verifications, verificationRequests,
    releaseBlockers: [...(docsResult.releaseBlockers || []), ...(docsResult.knownDefects || []).map((item) => ({ ...item, gateType: item.gateType || 'known_defect' })), ...(docsResult.forgeRequirements || [])],
    release: docsResult.fragments?.release || null,
    ownership: docsResult.ownership || [], ownershipDoc: docsResult.fragments?.ownership || null,
    ownershipDeclarations: handoffResult.ownershipDeclarations,
    tempWorkersDoc: docsResult.tempWorkers || [],
    handoffs: handoffResult.handoffs, acknowledgements: handoffResult.acknowledgements,
    statusReports: requestClaimResult.statusReports,
    claims: requestClaimResult.claims,
    decisions,
    reportingDefects: commentVerificationResult.reportingDefects,
    reportingResolutions: commentVerificationResult.reportingResolutions,
    dispatch: docsResult.fragments?.dispatch || null,
    ledger: docsResult.fragments?.ledger || null,
    forgeGate: docsResult.fragments?.forgeGate || null,
    documentEntities: docsResult.documentEntities || [],
    ambiguousRecords: extractCommentAttributions(config, { comments, pulls }, attributions),
    corrections, resolver, now,
  });
  return model;
}

function detectDecisionTopicsLocal(text) {
  const value = String(text ?? '').toLowerCase();
  const topics = [];
  const match = /(?:keep|retain|raise|lower|set)\s+(?:the\s+)?(?:whole[- ]window\s+)?(\d+)[- ]stop\b/.exec(value);
  if (match) {
    const before = value.slice(Math.max(0, match.index - 30), match.index);
    const verb = /(raise|lower|increase|decrease)/.exec(before)?.[1] || 'keep';
    topics.push({ topic: 'focus-budget-stops', value: match[1], requirement: verb });
  } else if (/\bkeep\s+24\s+total\b/.test(value)) {
    topics.push({ topic: 'focus-budget-stops', value: '24', requirement: 'keep' });
  }
  if (/\bdefer\b[^\n.]{0,80}genre/i.test(value) || /genre packs?[^\n.]{0,40}defer/i.test(value)) topics.push({ topic: 'additional-genre-packs', value: 'deferred', requirement: 'defer' });
  else if (/\b(?:include|ship|implement)\b[^\n.]{0,60}genre packs?/i.test(value)) topics.push({ topic: 'additional-genre-packs', value: 'included', requirement: 'include' });
  return topics;
}
