// Assemble role state, work items, products, milestones and the chronological
// timeline from extracted observations. Everything here is derived shadow state.

import { isProductionPath, primaryProductKey, productForText, productMap, productsForBranch, repositoryList, roleProductKeys, trackedBranch } from './config.mjs';
import { sha256, truncate } from './evidence.mjs';
import { extractActionableSubjects } from './actionable-subjects.mjs';
import {
  firstLine, inferProductKey, normalizeText, parseTableBlocks, stripMarkdown,
} from './parsing.mjs';
import { branchNameFromText } from './parsing.mjs';



function ledgerStateMap(ledger) {
  const map = new Map();
  for (const row of ledger?.rows || []) {
    // Later rows in the ledger describe the current state.
    map.set(row.card, row);
  }
  return map;
}

function buildWorkItems(config, { dispatch, ledger, pulls, repository }) {
  const states = ledgerStateMap(ledger);
  const cards = new Map((dispatch?.cards || []).map((card) => [card.id, card]));
  const items = [];
  const seen = new Set();
  const addCard = (id, card) => {
    const row = states.get(id) || null;
    const state = row?.state || 'planned';
    const dispatcher = (config.roles || []).find((role) => role.dispatchAuthority === true) || (config.roles || []).find((role) => /coordinator/i.test(`${role.key} ${role.name}`)) || null;
    const ownerRoleKey = dispatcher?.key || null;
    const builderMap = config.conventions?.builderLabels || {};
    const builderLabel = row?.builder ? (builderMap[row.builder] || `${row.builder} worker`) : (card?.tier === 'integrator' ? (dispatcher?.name || 'coordinator') : card?.tier ? `${card.tier} worker` : null);
    const title = card?.outcome ? `${id} · ${truncate(card.outcome, 180)}` : row?.scope ? `${id} · ${truncate(row.scope, 160)}` : `${id} · ${card?.packet || 'work package'}`;
    items.push({
      id: `card:${id}`, cardId: id, kind: 'work_package',
      title,
      summary: row?.scope ? truncate(row.scope, 400) : (card?.outcome || ''),
      state, status: state,
      productKey: primaryProductKey(config),
      milestone: card?.milestone || (config.milestones || []).find((item) => (item.patterns || [item.key]).some((pattern) => { try { return new RegExp(pattern).test(id); } catch { return false; } }))?.key || (config.milestones || [])[0]?.key || null,
      lane: card?.lane || null,
      taskId: row?.task || null,
      tier: card?.tier || null,
      builder: builderLabel,
      builderCode: row?.builder || null,
      reviewer: row?.reviewer || card?.review || null,
      requires: card?.requires || [],
      owns: card?.owns || [],
      cr: card?.cr || 'none',
      windowsVerification: card?.windows_verification === true,
      ownerRoleKey,
      evidenceUrl: row?.evidenceUrl || (dispatch?.docUrl || null),
      sourceUrl: row?.evidenceUrl || (dispatch?.docUrl || null),
      acceptanceEvidence: row?.acceptanceEvidence || null,
      sourceRef: dispatch?.docRefSha || null,
      firstObservedAt: null, lastObservedAt: null,
      confidence: row ? 'confirmed' : 'strongly_inferred',
      extractionMethod: row ? 'ledger_table' : 'dispatch_json',
    });
    seen.add(id);
  };
  for (const [id, card] of cards.entries()) addCard(id, card);
  for (const [id] of states.entries()) if (!seen.has(id)) addCard(id, null);
  return items;
}

function buildMilestones(config, workItems, statusReports) {
  const byMilestone = new Map();
  for (const item of workItems) {
    const key = item.milestone;
    if (!byMilestone.has(key)) byMilestone.set(key, { key, items: [] });
    byMilestone.get(key).items.push(item);
  }
  const labels = Object.fromEntries((config.milestones || []).map((item) => [item.key, item.label || item.key]));
  const milestones = [];
  for (const [key, group] of [...byMilestone.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const counts = {};
    for (const item of group.items) counts[item.state] = (counts[item.state] || 0) + 1;
    const total = group.items.length;
    const accepted = (counts.accepted || 0);
    const latestReport = statusReports.filter((report) => report.milestone === key && report.accepted !== null)
      .sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)))[0] || null;
    milestones.push({
      id: `milestone:${key}`, key, productKey: (config.milestones || []).find((item) => item.key === key)?.productKey || primaryProductKey(config), title: labels[key] || key,
      total, accepted, review: counts.review || 0, active: counts.active || 0, blocked: counts.blocked || 0,
      planned: counts.planned || 0, deferred: counts.deferred || 0,
      remaining: total - accepted, progressPct: total ? Math.round((accepted / total) * 1000) / 10 : null,
      latestReport: latestReport ? { accepted: latestReport.accepted, total: latestReport.total, at: latestReport.occurredAt, sourceUrl: latestReport.sourceUrl, title: latestReport.title } : null,
    });
  }
  return milestones;
}

function classifyComment(comment, { verificationIds, claimByComment, ackByComment, decisionByComment, statusByComment }) {
  const commentId = String(comment.commentKey).split(':')[1];
  if (verificationIds.has(commentId)) return 'verification_report';
  if (claimByComment.has(commentId)) return 'verification_claim';
  if (decisionByComment.has(commentId)) return 'decision';
  if (statusByComment.has(commentId)) return 'status_report';
  if (ackByComment.has(commentId)) return 'acknowledgement';
  if (/Accountable agent\s*\|\s*Scope and first action|Please reply with role/i.test(comment.body || '')) return 'handoff';
  if (/\b(?:owner resolution|resolved at|fixed at)\b/i.test(comment.body || '')) return 'resolution';
  return 'comment';
}

function rolesForPaths(config, paths = []) {
  const keys = new Set();
  const normalized = paths.map(p => String(p || '').replace(/^\.\//, ''));
  for (const role of config?.roles || []) {
    for (const component of role.components || []) {
      if ((component.paths || []).some(prefix => normalized.some(path => path === prefix.replace(/\/$/, '') || path.startsWith(prefix)))) keys.add(role.key);
    }
  }
  if (!keys.size) {
    for (const product of config?.products || []) {
      if ((product.productionPaths || []).some(prefix => normalized.some(path => path === prefix.replace(/\/$/, '') || path.startsWith(prefix)))) {
        for (const role of config?.roles || []) if ((role.productKeys || []).includes(product.key)) keys.add(role.key);
      }
    }
  }
  return [...keys].sort();
}

function buildEvents(config, repository, { comments, pulls, commits, documents, releases, tags, verifications, actionableSubjects = [], decisionIds, claimIds, ackIds, statusIds, now }) {
  const events = new Map();
  const add = (eventKey, kind, occurredAt, fields = {}) => {
    if (!occurredAt) return;
    const payload = fields.payload || {};
    const contentHash = sha256({ kind, occurredAt, title: fields.title || '', summary: fields.summary || '', roleKey: fields.roleKey || null, roleKeys: fields.roleKeys || [], revision: fields.revision || null, payload });
    const existing = events.get(eventKey);
    if (existing) {
      // Same logical event observed again: keep first observed, update content fields idempotently.
      events.set(eventKey, { ...existing, ...fields, kind, occurredAt, contentHash, observedAt: existing.observedAt });
    } else {
      events.set(eventKey, {
        eventKey, repoId: repository.id, kind, occurredAt, observedAt: fields.observedAt || new Date(now).toISOString(),
        actorLogin: fields.actorLogin || null, actorId: fields.actorId || null, roleKey: fields.roleKey || null,
        roleKeys: fields.roleKeys || [],
        sourceType: fields.sourceType || null, sourceId: fields.sourceId || null, sourceUrl: fields.sourceUrl || null,
        revision: fields.revision || null, title: truncate(fields.title || '', 260), summary: truncate(fields.summary || '', 700),
        payload, contentHash,
      });
    }
  };
  const subjectByEventKey = new Map(actionableSubjects.map(subject => [subject.eventKey, subject]));
  const verificationCommentIds = new Map();
  for (const verification of verifications) {
    if (verification.source?.type === 'comment') {
      const key = `#${verification.source.id}`;
      const arr = verificationCommentIds.get(verification.source.id) || [];
      arr.push(verification);
      verificationCommentIds.set(verification.source.id, arr);
    }
  }
  const ackByComment = new Map();
  for (const id of ackIds || []) ackByComment.set(id, true);
  for (const comment of comments) {
    const commentId = String(comment.commentKey).split(':')[1];
    if (comment.attribution?.automation === 'devin-review') {
      add(`comment:${comment.commentKey}`, 'automated_review', comment.createdAt, {
        actorLogin: comment.authorLogin, actorId: comment.authorId, sourceType: comment.kind, sourceId: comment.commentKey,
        sourceUrl: comment.htmlUrl, title: firstLine(comment.body, 160), summary: firstLine(comment.body, 400),
        payload: { pullNumber: comment.pullNumber, automation: comment.attribution.automation },
      });
      continue;
    }
    const verificationsForComment = verificationCommentIds.get(commentId) || [];
    let kind = classifyComment(comment, {
      verificationIds: new Set(verificationsForComment.map(() => commentId)),
      claimByComment: new Set(claimIds || []), ackByComment,
      decisionByComment: new Set(decisionIds || []), statusByComment: new Set(statusIds || []),
    });
    if (verificationsForComment.length) kind = 'verification_report';
    const revision = verificationsForComment[0]?.sourceRevision || verificationsForComment[0]?.primaryRevision || null;
    const subject = subjectByEventKey.get(`comment:${comment.commentKey}`) || null;
    const actionablePayload = subject ? {
      action: subject.action, actionable: subject.actionable, requestedAction: subject.requestedAction,
      productKey: subject.productKey, affectedRoleKeys: subject.affectedRoleKeys, responsibleRoleKey: subject.responsibleRoleKey,
      previousRevision: subject.previousRevision, currentRevision: subject.currentRevision, targetRevision: subject.targetRevision,
      targetBranch: subject.targetBranch, supersededEvidence: subject.supersededEvidence,
      verificationRequirements: subject.verificationRequirements, artifactSha256: subject.artifactSha256, artifactNames: subject.artifactNames,
      transfer: subject.transfer, executionCompleted: subject.executionCompleted, executionStatus: subject.executionStatus,
      result: subject.result, testOutcomes: subject.testOutcomes, complianceOutcome: subject.complianceOutcome,
      outstandingHardwareChecks: subject.outstandingHardwareChecks, reproducibilityLimitations: subject.reproducibilityLimitations,
      nonFinal: subject.nonFinal, closedAssessment: subject.closedAssessment, closedScopes: subject.closedScopes, doNotRepeat: subject.doNotRepeat,
      sourceEvidence: subject.sourceEvidence, confidence: subject.confidence, urgency: subject.urgency, dedupeKey: subject.dedupeKey,
    } : null;
    add(`comment:${comment.commentKey}`, kind, comment.createdAt, {
      actorLogin: comment.authorLogin, actorId: comment.authorId, roleKey: subject?.responsibleRoleKey || comment.roleKey,
      roleKeys: subject?.affectedRoleKeys?.length ? subject.affectedRoleKeys : (comment.roleKey ? [comment.roleKey] : []),
      sourceType: comment.kind, sourceId: comment.commentKey, sourceUrl: comment.htmlUrl,
      revision: subject?.targetRevision || revision,
      title: subject?.whatChanged || firstLine(comment.body, 200),
      summary: subject ? truncate([subject.requestedAction, subject.targetRevision ? `@ ${subject.targetRevision.slice(0, 12)}` : null, subject.result ? `result=${subject.result}` : null].filter(Boolean).join(' — ') || firstLine(comment.body, 500), 700) : firstLine(comment.body, 500),
      payload: {
        commentId: subject?.commentId || commentId, pullNumber: comment.pullNumber, authorLogin: comment.authorLogin, attributionConfidence: comment.attribution?.confidence,
        attributionRationale: comment.attribution?.rationale, updatedAt: comment.updatedAt,
        subject: actionablePayload, roleKeys: subject?.affectedRoleKeys?.length ? subject.affectedRoleKeys : (comment.roleKey ? [comment.roleKey] : []),
        verifications: verificationsForComment.map((item) => ({ id: item.id, title: item.title, result: item.result, platform: item.platform, counts: item.counts })),
      },
    });
  }
  for (const verification of verifications) {
    if (verification.source?.type === 'pull_request') {
      add(`verification:${verification.id}`, 'verification_report', verification.occurredAt, {
        roleKey: verification.roleKey, sourceType: 'pull_request', sourceId: verification.source.id,
        sourceUrl: verification.source.url, revision: verification.primaryRevision,
        title: verification.title, summary: verification.summary,
        payload: { result: verification.result, platform: verification.platform, counts: verification.counts },
      });
    }
  }
  for (const pull of pulls) {
    const url = pull.htmlUrl || `${repository.htmlUrl}/pull/${pull.number}`;
    add(`pull:${pull.number}:opened`, 'pull_request_opened', pull.createdAt, {
      actorLogin: pull.authorLogin, roleKey: pull.ownerRoleKey, sourceType: 'pull_request', sourceId: `pull:${pull.number}`,
      sourceUrl: url, revision: pull.headSha, title: `PR #${pull.number}: ${pull.title}`, summary: truncate(pull.title, 500),
      payload: { number: pull.number, headRef: pull.headRef, baseRef: pull.baseRef, authorLogin: pull.authorLogin, attributionConfidence: pull.attribution?.confidence },
    });
    if (pull.merged && pull.mergedAt) {
      add(`pull:${pull.number}:merged`, 'pull_request_merged', pull.mergedAt, {
        actorLogin: pull.mergedBy || pull.authorLogin, roleKey: pull.ownerRoleKey, sourceType: 'pull_request', sourceId: `pull:${pull.number}`,
        sourceUrl: url, revision: pull.mergeCommitSha || pull.headSha, title: `PR #${pull.number} merged: ${pull.title}`, summary: truncate(pull.title, 500),
        payload: { number: pull.number, mergeCommitSha: pull.mergeCommitSha },
      });
    } else if (pull.state === 'closed' && pull.closedAt) {
      add(`pull:${pull.number}:closed`, 'pull_request_closed', pull.closedAt, {
        actorLogin: pull.authorLogin, roleKey: pull.ownerRoleKey, sourceType: 'pull_request', sourceId: `pull:${pull.number}`,
        sourceUrl: url, revision: pull.headSha, title: `PR #${pull.number} closed: ${pull.title}`, summary: truncate(pull.title, 500),
        payload: { number: pull.number },
      });
    } else if (pull.updatedAt && pull.createdAt && pull.updatedAt !== pull.createdAt) {
      add(`pull:${pull.number}:updated`, 'pull_request_updated', pull.updatedAt, {
        actorLogin: pull.authorLogin, roleKey: pull.ownerRoleKey, sourceType: 'pull_request', sourceId: `pull:${pull.number}`,
        sourceUrl: url, revision: pull.headSha, title: `PR #${pull.number} updated: ${pull.title}`, summary: truncate(pull.title, 500),
        payload: { number: pull.number, headSha: pull.headSha },
      });
    }
  }
  for (const commit of commits) {
    if (!commit.sha || !commit.committedAt) continue;
    const files = (commit.files || []).map((file) => file.path);
    const roleKeys = rolesForPaths(config, files);
    add(`commit:${commit.sha}`, 'commit', commit.committedAt, {
      actorLogin: commit.authorLogin, roleKeys, sourceType: 'commit', sourceId: commit.sha, sourceUrl: commit.htmlUrl,
      revision: commit.sha, title: firstLine(commit.message, 200), summary: firstLine(commit.message, 500),
      payload: { treeSha: commit.treeSha, parents: commit.parents, files: files.slice(0, 40), changedFiles: files.length, roleKeys, message: truncate(commit.message, 1000) },
    });
  }
  for (const doc of documents) {
    if (!doc.path) continue;
    const ref = doc.refSha || doc.ref || 'main';
    const roleKeys = rolesForPaths(config, [doc.path]);
    add(`doc:${doc.path}:${ref}:${(doc.blobSha || '').slice(0, 12)}`, 'document', doc.refHeadCommittedAt || doc.sourceTimestamp || doc.observedAt, {
      sourceType: 'document', roleKeys, sourceId: `doc:${doc.path}@${doc.ref}`, sourceUrl: doc.htmlUrl,
      revision: doc.refSha || null, title: `Document observed: ${doc.path} @ ${doc.ref}`,
      summary: `Authoritative source revision ${String(doc.refSha || '').slice(0, 12) || ref} for ${doc.path}`,
      payload: { path: doc.path, ref: doc.ref, refSha: doc.refSha, blobSha: doc.blobSha, authoritative: doc.authoritative, roleKeys },
    });
  }
  for (const release of releases) {
    if (!release.tagName) continue;
    add(`release:${release.tagName}`, 'release', release.publishedAt, {
      sourceType: 'release', sourceId: release.tagName, sourceUrl: release.htmlUrl, title: `Release ${release.tagName}: ${release.name || ''}`,
      summary: release.publishedAt ? `Published ${release.publishedAt}` : 'Release record', payload: { tagName: release.tagName, prerelease: release.prerelease, assets: release.assets?.length || 0 },
    });
  }
  for (const tag of tags) {
    if (!tag.name || !tag.commitSha) continue;
    // A Git tag has no intrinsic commit/tag timestamp in this import; never use
    // the observation time as a chronological event (old tags would dominate
    // recent activity). Only emit dated tag events when the source supplies one.
    const tagDate = tag.sourceTimestamp || tag.publishedAt || tag.committedAt || tag.date || null;
    if (!tagDate) continue;
    add(`tag:${tag.name}`, 'tag', tagDate, {
      sourceType: 'tag', sourceId: tag.name, sourceUrl: `${repository.htmlUrl}/releases/tag/${encodeURIComponent(tag.name)}`,
      revision: tag.commitSha, title: `Tag ${tag.name}`, summary: `Tag points at ${tag.commitSha.slice(0, 12)}`, payload: { commitSha: tag.commitSha },
    });
  }
  // Collapse generic PR metadata churn when a specific actionable comment or
  // verification event describes the same PR in the same observation window.
  const specificByPull = new Map();
  for (const event of events.values()) {
    if (event.kind === 'pull_request_updated') continue;
    const pull = event.payload?.pullNumber || (String(event.sourceId || '').startsWith('pull:') ? Number(String(event.sourceId).slice(5)) : null);
    if (!pull) continue;
    if (!specificByPull.has(pull)) specificByPull.set(pull, []);
    specificByPull.get(pull).push(event);
  }
  for (const [key, event] of [...events.entries()]) {
    if (event.kind !== 'pull_request_updated') continue;
    const pull = event.payload?.number;
    const near = (specificByPull.get(pull) || []).some(other => Math.abs(Date.parse(other.occurredAt || 0) - Date.parse(event.occurredAt || 0)) <= 5000);
    if (near) events.delete(key);
  }
  return [...events.values()].sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)) || a.eventKey.localeCompare(b.eventKey));
}

export function finalizeModel(config, input) {
  const {
    repository, branches, commits, pulls, comments, documents, releases, tags, checks, documentsResult,
    verifications, verificationRequests, releaseBlockers, release, ownership, ownershipDoc, ownershipDeclarations,
    tempWorkersDoc, handoffs, acknowledgements, statusReports, claims, decisions, reportingDefects, reportingResolutions,
    dispatch, ledger, forgeGate, documentEntities, ambiguousRecords, corrections, resolver, now, candidateSignals, packagingSignals, artifactSignals,
  } = input;
  const nowIso = new Date(now).toISOString();
  const products = productMap(config);
  const workItems = buildWorkItems(config, { dispatch, ledger, pulls, repository });
  const milestones = buildMilestones(config, workItems, statusReports);
  // Link work items to active observations by card/task id mentions in comments.
  const commentText = comments.map((comment) => ({ at: comment.createdAt, text: `${comment.body} ${comment.pullNumber ? `PR #${comment.pullNumber}` : ''}` }));
  for (const item of workItems) {
    const regex = new RegExp(`\\b(?:${item.cardId}|${item.taskId || '____'})\\b`);
    const mentions = commentText.filter((entry) => regex.test(entry.text)).map((entry) => entry.at).filter(Boolean).sort();
    if (mentions.length) { item.firstObservedAt = mentions[0]; item.lastObservedAt = mentions.at(-1); }
    if (item.state === 'active' || item.state === 'review' || item.state === 'blocked') {
      const latestDoc = dispatch?.docUrl || null;
      if (!item.lastObservedAt) item.lastObservedAt = ownershipDoc?.snapshotAt || nowIso;
    }
  }

  // Merge product definitions with readiness documents.
  const readinessProducts = new Map((documentsResult.products || []).map((product) => [product.key, product]));
  const productEntities = config.products.map((product) => {
    const rs = readinessProducts.get(product.key) || {};
    const ctor = { ...product, ...rs, key: product.key, name: product.name, independent: product.independent === true, configured: true };
    ctor.blockers = releaseBlockers.filter((item) => item.productKey === product.key && item.gateType !== 'forge_requirement' && item.gateType !== 'known_defect');
    ctor.requirements = releaseBlockers.filter((item) => item.productKey === product.key && item.gateType === 'forge_requirement');
    ctor.knownDefects = releaseBlockers.filter((item) => item.productKey === product.key && item.gateType === 'known_defect');
    ctor.openBlockers = ctor.blockers.filter((item) => !['passed', 'closed', 'done', 'resolved'].includes(item.status));
    ctor.verificationRequests = verificationRequests.filter((item) => !item.isClaim && item.productKey === product.key);
    ctor.verifications = verifications.filter((item) => item.productKey === product.key && !item.isDocOnly);
    ctor.sharedSurfaces = config.sharedSurfaces.filter((surface) => (surface.relatedProducts || [surface.product]).includes(product.key));
    return ctor;
  });
  for (const product of documentsResult.products || []) {
    if (!productEntities.some((item) => item.key === product.key)) productEntities.push(product);
  }
  const latestCandidate = candidateSignals?.latestCandidate || null;
  const declaredProductKeys = new Set();
  for (const product of productEntities) {
    const branchMatches = latestCandidate?.branch && (product.branchPatterns || []).some((pattern) => new RegExp(pattern).test(latestCandidate.branch));
    const isPrimary = product.independent !== true;
    if (branchMatches || !declaredProductKeys.size && isPrimary) {
      product.declaredCandidate = latestCandidate;
      product.candidateDeclarations = (candidateSignals?.candidates || []).filter((candidate) => !candidate.branch || !(product.branchPatterns || []).length || (product.branchPatterns || []).some((pattern) => new RegExp(pattern).test(candidate.branch)));
      if (isPrimary) declaredProductKeys.add(product.key);
    }
  }
  if (!declaredProductKeys.size) {
    const fallback = productEntities.find((product) => product.independent !== true) || productEntities[0];
    if (fallback) { fallback.declaredCandidate = latestCandidate; fallback.candidateDeclarations = candidateSignals?.candidates || []; }
  }

  // Ownership entities include configured components + doc declarations.
  const ownershipEntities = [];
  for (const role of config.roles) {
    for (const component of role.components || []) {
      const paths = component.paths || [];
      const matchedIndependent = config.products.find((product) => product.independent === true && paths.some((path) => isProductionPath(product, path) || (product.productionPaths || []).some((prefix) => path.startsWith(prefix))));
      const matchedByText = productForText(config, `${component.name || ''} ${paths.join(' ')}`, { fallback: null });
      ownershipEntities.push({
        id: `ownership:config:${role.key}:${component.key}`, roleKey: role.key, componentKey: component.key,
        component: component.name, paths, scope: component.name, productKey: matchedIndependent?.key || matchedByText || primaryProductKey(config),
        transferStatus: 'active', sourceUrl: null, confidence: 'strongly_inferred', extractionMethod: 'config',
      });
    }
  }
  for (const [index, item] of (ownership || []).entries()) {
    if (!item.roleKey) continue;
    ownershipEntities.push({
      id: `ownership:doc:${item.roleKey}:${index}`, roleKey: item.roleKey, componentKey: null,
      component: item.component, paths: [], scope: item.component, transferStatus: item.transferStatus,
      productKey: productForText(config, `${item.component || ''} ${item.scope || ''}`, { fallback: primaryProductKey(config) }),
      sourceUrl: item.sourceUrl, docRefSha: item.docRefSha, confidence: 'confirmed', extractionMethod: 'ownership_markdown',
    });
  }
  for (const decl of ownershipDeclarations || []) {
    ownershipEntities.push({
      id: `ownership:declaration:${decl.id}`, roleKey: decl.roleKey, componentKey: null,
      component: 'Declared scope', paths: [], scope: decl.scope, transferStatus: 'active',
      productKey: productForText(config, `${decl.scope || ''}`, { fallback: primaryProductKey(config) }), sourceUrl: decl.sourceUrl, confidence: 'strongly_inferred', extractionMethod: 'coordination_table',
    });
  }

  // Sessions & identity links.
  const sessionRoles = new Map();
  for (const pull of pulls) if (pull.ownerRoleKey) for (const session of pull.sessions || []) sessionRoles.set(session, { roleKey: pull.ownerRoleKey, sourceUrl: pull.htmlUrl, subject: `pull:${pull.number}` });
  for (const comment of comments) if (comment.roleKey && !comment.attribution?.automation) {
    for (const session of comment.attribution?.session ? [comment.attribution.session] : []) sessionRoles.set(session, { roleKey: comment.roleKey, sourceUrl: comment.htmlUrl, subject: comment.commentKey });
  }
  const loginRoleCounts = new Map();
  for (const role of config.roles) for (const login of role.githubLogins || []) loginRoleCounts.set(login, (loginRoleCounts.get(login) || 0) + 1);

  const roleIds = new Set(config.roles.map((role) => role.key));
  const verificationByComment = new Map();
  for (const verification of verifications) {
    if (verification.source?.type === 'comment') {
      const id = String(verification.source.id);
      if (!verificationByComment.has(id)) verificationByComment.set(id, []);
      verificationByComment.get(id).push(verification);
    }
  }
  const claimCommentIds = new Set(claims.map((claim) => String(claim.source.id)));
  const ackCommentIds = new Set((acknowledgements || []).map((ack) => String(ack.sourceId)));
  const decisionCommentIds = new Set(decisions.filter((d) => String(d.sourceId || '').startsWith('issue_comment:')).map((d) => String(d.sourceId).split(':')[1]));
  const statusCommentIds = new Set(statusReports.map((report) => String(report.sourceId)));

  // Role activity and state.
  const roles = [];
  const identityLinks = [];
  const assignments = [];
  for (const roleConfig of config.roles) {
    const roleComments = comments.filter((comment) => comment.roleKey === roleConfig.key && !comment.attribution?.automation);
    const rolePulls = pulls.filter((pull) => pull.ownerRoleKey === roleConfig.key);
    const roleVerifications = verifications.filter((verification) => verification.roleKey === roleConfig.key);
    const roleStatusReports = statusReports.filter((report) => report.roleKey === roleConfig.key);
    const roleAcks = (acknowledgements || []).filter((ack) => ack.roleKey === roleConfig.key);
    const events = [];
    for (const comment of roleComments) {
      const id = String(comment.commentKey).split(':')[1];
      const isReport = verificationByComment.has(id);
      const isClaim = claimCommentIds.has(id);
      const isDecision = decisionCommentIds.has(id);
      const isStatus = statusCommentIds.has(id);
      const isAck = ackCommentIds.has(id);
      const kind = isReport ? 'verification_report' : isClaim ? 'verification_claim' : isStatus ? 'status_report' : isDecision ? 'decision' : isAck ? 'acknowledgement' : 'comment';
      const verification = verificationByComment.get(id)?.[0] || null;
      const commentHeading = firstLine(comment.body, 200);
      const eventTitle = commentHeading && /(?:verification|report|retest|addendum|validation)/i.test(commentHeading)
        ? commentHeading : (verification?.title || commentHeading);
      events.push({
        at: comment.createdAt || comment.updatedAt, kind, title: eventTitle,
        summary: verification ? `${verification.result.toUpperCase()} · ${verification.platform}${verification.counts?.passed != null ? ` · ${verification.counts.passed}${verification.counts.total != null ? `/${verification.counts.total}` : ''} passed` : ''}`
          : firstLine(comment.body, 400),
        sourceUrl: comment.htmlUrl, sourceId: comment.commentKey, pullNumber: comment.pullNumber,
        revision: verification?.primaryRevision || null, branch: verification?.branch || null,
        treeSha: verification?.treeSha || null, result: verification?.result || null,
        confidence: comment.attribution?.confidence || 'unknown', rationale: comment.attribution?.rationale || null,
      });
    }
    for (const pull of rolePulls) {
      events.push({
        at: pull.updatedAt || pull.createdAt, kind: 'pull_request', title: `PR #${pull.number}: ${pull.title}`,
        summary: `${pull.state}${pull.merged ? ' · merged' : ''} · ${pull.headRef || 'branch'}`,
        sourceUrl: pull.htmlUrl, sourceId: `pull:${pull.number}`, pullNumber: pull.number,
        revision: pull.headSha, branch: pull.headRef, state: pull.state,
        confidence: pull.attribution?.confidence || 'unknown', rationale: pull.attribution?.rationale || null,
      });
    }
    for (const verification of roleVerifications) {
      if (verification.source?.type === 'pull_request') {
        events.push({
          at: verification.occurredAt, kind: 'verification_report', title: verification.title,
          summary: verification.summary, sourceUrl: verification.source?.url || null, sourceId: verification.source?.id || verification.id,
          revision: verification.primaryRevision, branch: verification.branch, result: verification.result,
          confidence: verification.confidence, rationale: 'self-validation published in pull request body',
        });
      }
    }
    const roleBranchHeads = branches.filter((branch) => (roleConfig.branchPatterns || []).some((pattern) => new RegExp(pattern).test(branch.name)) && branch.headSha)
      .map((branch) => {
        const commit = commits.find((item) => item.sha === branch.headSha);
        const pull = pulls.find((item) => item.headRef === branch.name && item.headSha === branch.headSha);
        const at = commit?.committedAt || pull?.updatedAt || null;
        return { branch: branch.name, revision: branch.headSha, commit, at, pull };
      }).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    for (const head of roleBranchHeads.slice(0, 4)) {
      if (!head.at) continue;
      events.push({
        at: head.at, kind: 'branch_head', title: head.commit ? firstLine(head.commit.message, 200) : `Branch head ${head.branch}`,
        summary: `${head.branch} @ ${head.revision.slice(0, 12)}`, sourceUrl: head.commit?.htmlUrl || `${repository.htmlUrl}/tree/${encodeURIComponent(head.branch)}`,
        sourceId: `branch:${head.branch}`, revision: head.revision, branch: head.branch, treeSha: head.commit?.treeSha || null,
        confidence: 'strongly_inferred', rationale: `branch convention for ${roleConfig.name}`,
      });
    }
    events.sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const latest = events[0] || null;
    const openPulls = rolePulls.filter((pull) => pull.state === 'open' && !pull.merged).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    const latestVerification = roleVerifications.slice().sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')))[0] || null;
    const latestBranch = roleBranchHeads[0] || null;
    const currentPull = openPulls[0] || null;
    const currentObservedTask = currentPull ? {
      title: `PR #${currentPull.number}: ${currentPull.title}`, state: currentPull.draft ? 'draft pull request' : 'open pull request',
      sourceUrl: currentPull.htmlUrl, observedAt: currentPull.updatedAt, branch: currentPull.headRef, revision: currentPull.headSha,
      confidence: currentPull.attribution?.confidence || 'unknown', basis: currentPull.attribution?.rationale || null,
    } : latest ? {
      title: latest.title, state: `last observed: ${latest.kind.replace(/_/g, ' ')}`, sourceUrl: latest.sourceUrl,
      observedAt: latest.at, branch: latest.branch || latestBranch?.branch || null, revision: latest.revision || latestBranch?.revision || null,
      confidence: latest.confidence || 'unknown', basis: latest.rationale || null,
    } : null;
    const ownedBlockers = releaseBlockers.filter((item) => item.ownerRoleKey === roleConfig.key && !['passed', 'closed', 'done', 'resolved', 'explicitly_deferred'].includes(item.status));
    const ownedRequests = verificationRequests.filter((item) => !item.isClaim && item.ownerRoleKey === roleConfig.key && !['completed', 'failed', 'passed', 'deferred'].includes(item.status));
    const incomingHandoffs = handoffs.filter((item) => item.toRoleKey === roleConfig.key && item.status !== 'completed');
    const outstandingRequests = [
      ...ownedBlockers.slice(0, 5).map((item) => ({ id: item.id, title: item.title, state: item.status, kind: item.gateType, sourceUrl: item.docUrl || item.evidence?.[0]?.url || null })),
      ...ownedRequests.slice(0, 5).map((item) => ({ id: item.id, title: item.title, state: item.status, kind: 'verification_request', sourceUrl: item.source?.url || null })),
      ...incomingHandoffs.slice(0, 3).map((item) => ({ id: item.id, title: item.title, state: item.status, kind: 'handoff', sourceUrl: item.sourceUrl })),
    ].slice(0, 10);
    const recentlyCompleted = roleVerifications.filter((item) => item.result === 'passed')
      .sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || ''))).slice(0, 4)
      .map((item) => ({ id: item.id, title: item.title, at: item.occurredAt, sourceUrl: item.source?.url || null, summary: item.summary, revision: item.primaryRevision }));
    if (roleConfig.kind === 'human' && !recentlyCompleted.length) {
      for (const decision of decisions.filter((item) => item.roleKey === roleConfig.key).sort((a, b) => String(b.decidedAt || '').localeCompare(String(a.decidedAt || ''))).slice(0, 3)) {
        recentlyCompleted.push({ id: decision.id, title: truncate(decision.title, 160), at: decision.decidedAt, sourceUrl: decision.sourceUrl, summary: 'owner directive' });
      }
    }
    const roleBranch = currentPull?.headRef || latest?.branch || latestBranch?.branch || null;
    const roleRevision = currentPull?.headSha || latest?.revision || latestBranch?.revision || null;
    const role = {
      id: `role:${roleConfig.key}`, key: roleConfig.key, name: roleConfig.name, kind: roleConfig.kind,
      environment: roleConfig.environment, responsibilities: roleConfig.responsibilities,
      authority: roleConfig.authority, ownerRoleKey: roleConfig.ownerRoleKey || null,
      primary: roleConfig.kind === 'persistent',
      attribution: {
        latestActivityConfidence: latest?.confidence || 'unknown', rationale: latest?.rationale || (latest ? null : 'no GitHub activity observed for this role; absence of activity does not imply the role is inactive'),
        githubLogins: roleConfig.githubLogins || [], sharedLogin: roleConfig.sharedLogin === true,
        liveExecution: 'not_determined',
        note: 'Observed GitHub activity records artifacts, not a live execution session or heartbeat.',
      },
      currentObservedTask,
      lastObservedActivity: latest ? { ...latest, note: 'Observed artifact; not proof the agent is currently running.' } : null,
      branch: roleBranch, revision: roleRevision, relatedBranches: roleBranchHeads.slice(0, 5).map((head) => ({ branch: head.branch, revision: head.revision, at: head.at })),
      dependencies: [...new Set([
        ...incomingHandoffs.map((item) => `Handoff: ${item.title} (${item.status})`),
        ...(roleConfig.dependencies || []),
      ])].slice(0, 8),
      outstandingRequests, recentlyCompleted,
      observedActivityCount: events.length,
      observedSince: events.length ? events.at(-1).at : null,
      observedUntil: latest?.at || null,
      activityNote: latest ? null : 'No GitHub activity observed in the imported evidence window. This does not establish that the role has stopped working.',
      identityLinks: [],
      productKeys: roleProductKeys(config, roleConfig.key),
    };
    roles.push(role);
    // Identity links for configured logins, branch conventions, sessions and corrections.
    for (const login of roleConfig.githubLogins || []) {
      const shared = (loginRoleCounts.get(login) || 0) > 1;
      const signed = roleComments.filter((comment) => comment.authorLogin === login && ['confirmed', 'strongly_inferred'].includes(comment.attribution?.confidence)).length;
      identityLinks.push({
        id: `identity:login:${roleConfig.key}:${login}`, roleKey: roleConfig.key, type: 'github_login', githubLogin: login,
        sharedLogin: shared, confidence: shared ? (signed > 0 ? 'strongly_inferred' : 'tentative') : 'confirmed',
        rationale: shared ? `GitHub account @${login} is shared by multiple roles; attribution relies on explicit signatures, branch conventions or human corrections.` : 'Dedicated GitHub identity.',
        evidenceCount: signed,
        evidenceUrls: roleComments.filter((comment) => comment.authorLogin === login).slice(-3).map((comment) => comment.htmlUrl).filter(Boolean),
      });
    }
    for (const pattern of roleConfig.branchPatterns || []) {
      const matched = roleBranchHeads.filter((head) => new RegExp(pattern).test(head.branch));
      if (!matched.length) continue;
      identityLinks.push({
        id: `identity:branch:${roleConfig.key}:${pattern}`, roleKey: roleConfig.key, type: 'branch_pattern', pattern,
        branches: matched.map((head) => ({ branch: head.branch, revision: head.revision })),
        confidence: 'strongly_inferred', rationale: `Branch naming convention configured for ${roleConfig.name}.`,
        evidenceUrls: matched.slice(0, 3).map((head) => head.commit?.htmlUrl || `${repository.htmlUrl}/tree/${encodeURIComponent(head.branch)}`),
      });
    }
    for (const [session, info] of sessionRoles.entries()) {
      if (info.roleKey !== roleConfig.key) continue;
      identityLinks.push({
        id: `identity:session:${roleConfig.key}:${session.slice(0, 16)}`, roleKey: roleConfig.key, type: 'session', sessionId: session,
        confidence: 'strongly_inferred', rationale: 'Devin session link found in an artifact attributed to this role.',
        evidenceUrls: info.sourceUrl ? [info.sourceUrl] : [],
      });
    }
    for (const correction of corrections.filter((item) => item.roleKey === roleConfig.key)) {
      identityLinks.push({
        id: `identity:correction:${roleConfig.key}:${correction.id || correction.subjectKey}`,
        roleKey: roleConfig.key, type: 'human_override', subjectType: correction.subjectType, subjectKey: correction.subjectKey,
        confidence: correction.confidence || 'confirmed', rationale: `Human correction: ${truncate(correction.reason || '', 220)}`,
        evidenceUrls: [],
      });
    }
    if (roleConfig.kind === 'persistent' && currentObservedTask) {
      assignments.push({
        id: `assignment:${roleConfig.key}:current`, roleKey: roleConfig.key, title: currentObservedTask.title,
        state: currentObservedTask.state, sourceUrl: currentObservedTask.sourceUrl, observedAt: currentObservedTask.observedAt,
        branch: currentObservedTask.branch || roleBranch, revision: currentObservedTask.revision || roleRevision,
        confidence: currentObservedTask.confidence, basis: currentObservedTask.basis,
      });
    }
  }

  // Temporary workers: config + ownership document + active builder workers from the ledger.
  const tempWorkerMap = new Map();
  for (const role of config.roles.filter((item) => item.kind === 'temporary')) {
    tempWorkerMap.set(role.name, {
      id: `temp:${role.key}`, name: role.name.replace(/^Temporary worker · /, ''), roleKey: role.key,
      kind: 'temporary', ownerRoleKey: role.ownerRoleKey || (config.roles.find((item) => item.dispatchAuthority)?.key) || null, responsibilities: role.responsibilities,
      environment: role.environment, status: 'configured (release status from ownership map)',
      assignments: [], sourceUrl: null, confidence: 'confirmed',
    });
  }
  for (const worker of tempWorkersDoc || []) {
    const existing = [...tempWorkerMap.values()].find((item) => item.name.toLowerCase() === worker.name.toLowerCase() || item.name.toLowerCase().includes(worker.name.toLowerCase()));
    const entry = existing || { id: worker.id, name: worker.name, kind: 'temporary', ownerRoleKey: config.roles.find((item) => item.dispatchAuthority)?.key || null, responsibilities: [] };
    entry.lastAssignment = worker.lastAssignment;
    entry.handoff = worker.handoff;
    entry.status = worker.status === 'released' ? 'released (per ownership map)' : 'active (per ownership map)';
    entry.sourceUrl = worker.sourceUrl;
    entry.confidence = 'confirmed';
    tempWorkerMap.set(entry.name, entry);
  }
  for (const builder of config.conventions?.builderWorkers || []) {
    const tasks = workItems.filter((item) => item.builder && item.builder.includes(builder.split(' ')[0]) && ['active', 'review'].includes(item.state));
    if (!tasks.length) continue;
    tempWorkerMap.set(builder, {
      id: `temp:builder:${builder.toLowerCase().replace(/\s+/g, '-')}`, name: builder, kind: 'temporary',
      ownerRoleKey: config.roles.find((item) => item.dispatchAuthority)?.key || null, responsibilities: ['Parallel card implementation under coordinator dispatch and review'],
      environment: 'Worker session (observed through ledger assignment)', status: 'active tasks observed in ledger; not a live heartbeat',
      assignments: tasks.slice(0, 12).map((task) => ({ cardId: task.cardId, taskId: task.taskId, title: task.title, state: task.state, milestone: task.milestone })),
      sourceUrl: dispatch?.docUrl || null, confidence: 'strongly_inferred',
    });
  }
  const tempWorkers = [...tempWorkerMap.values()];

  // Ambiguity list includes pulls without an owner role.
  const ambiguous = [...(ambiguousRecords || [])];
  for (const pull of pulls) {
    if (pull.ownerRoleKey) continue;
    ambiguous.push({
      id: `pull:${pull.number}`, authorLogin: pull.authorLogin, createdAt: pull.createdAt, pullNumber: pull.number,
      url: pull.htmlUrl, excerpt: `PR #${pull.number}: ${pull.title}`, candidates: [], confidence: pull.attribution?.confidence || 'unknown',
      rationale: pull.attribution?.rationale || 'no role attribution matched',
    });
  }

  // Actionable subjects bind extracted requests/handoffs/decisions/assessments
  // to exact comment anchors and target roles for events, completeness and
  // compact coordination responses.
  const actionableSubjects = extractActionableSubjects(comments, {
    config, requests: verificationRequests || [], handoffs: handoffs || [], verifications: verifications || [],
    decisions: decisions || [], claims: claims || [], acknowledgements: acknowledgements || [], now,
  });
  // Events/timeline.
  const timelineEvents = buildEvents(config, repository, {
    comments, pulls, commits, documents, releases, tags, verifications, actionableSubjects,
    decisionIds: [...decisionCommentIds], claimIds: [...claimCommentIds], ackIds: [...ackCommentIds], statusIds: [...statusCommentIds], now,
  });

  // Dispatch/ledger summary metadata.
  const dispatchSummary = dispatch ? {
    id: `dispatch:${dispatch.docRefSha || dispatch.docRef}`,
    docUrl: dispatch.docUrl, docRef: dispatch.docRef, docRefSha: dispatch.docRefSha,
    totalCards: dispatch.cards.length,
    milestones: [...new Set(dispatch.cards.map((card) => card.milestone))],
    baseline: dispatch.baseline || null,
    rules: dispatch.rules || null,
    maxParallel: dispatch.max_parallel || null,
  } : null;

  return {
    generatedAt: nowIso,
    repository: {
      id: repository.id, alias: repository.alias, owner: repository.owner, name: repository.name,
      fullName: repository.fullName || `${repository.owner}/${repository.name}`, defaultBranch: repository.defaultBranch,
      htmlUrl: repository.htmlUrl,
    },
    roles, identityLinks, tempWorkers, ambiguousRecords: ambiguous,
    assignments, ownership: ownershipEntities,
    products: productEntities, milestones, workItems,
    verifications: verifications.map((verification) => ({
      ...verification,
      mergeParents: verification.mergeParents || verification.revisions?.mergeParents || [],
      integrationCommit: verification.integrationCommit || verification.revisions?.integrationCommit || null,
      treeSha: verification.treeSha || verification.revisions?.treeSha || null,
      sourceRevisions: verification.sourceRevisions || verification.revisions?.labels || [],
      branch: verification.branch || verification.revisions?.primaryBranch || null,
      sourceRevision: verification.sourceRevision || verification.primaryRevision || verification.revisions?.primaryRevision || null,
    })),
    verificationRequests, releaseBlockers,
    decisions, handoffs, acknowledgements: acknowledgements || [], statusReports, claims, actionableSubjects,
    release: release ? {
      ...release,
      noRcSelected: ownershipDoc?.noRcSelected === true,
      acknowledgedSixRoles: ownershipDoc?.acknowledged === true,
      baselineRows: ownershipDoc?.baselineRows || [],
      declaredCandidate: latestCandidate,
      candidateDeclarations: candidateSignals?.candidates || [],
    } : null,
    candidateDeclarations: candidateSignals?.candidates || [],
    candidateSequence: candidateSignals?.candidateSequence || [],
    latestCandidate,
    releaseArtifacts: artifactSignals?.releaseArtifacts || [],
    productDefects: artifactSignals?.productDefects || [],
    versionDiscrepancies: artifactSignals?.versionDiscrepancies || [],
    forgeCombinations: artifactSignals?.forgeCombinations || [],
    candidateGateFindings: candidateSignals?.gateFindings || [],
    integrationGaps: candidateSignals?.integrationGaps || [],
    packagingReviews: packagingSignals?.packagingReviews || [],
    respinUpdates: packagingSignals?.respinUpdates || [],
    pins: documentsResult.pins || [],
    documents: documentEntities,
    reportingDefects, reportingResolutions,
    gates: {
      dispatch: dispatchSummary,
      ledger: ledger ? { docUrl: ledger.docUrl, docRef: ledger.docRef, docRefSha: ledger.docRefSha, rows: ledger.rows.length, states: ledger.rows.reduce((acc, row) => { acc[row.state] = (acc[row.state] || 0) + 1; return acc; }, {}) } : null,
      forgeGate: forgeGate ? { docUrl: forgeGate.docUrl, docRef: forgeGate.docRef, docRefSha: forgeGate.docRefSha, requirements: forgeGate.requirements, sourceId: forgeGate.sourceId } : null,
    },
    parseErrors: documentsResult.parseErrors || [],
    documentAcceptanceClaims: documentsResult.documentAcceptanceClaims || [],
    timelineEvents,
    branches, commits, pulls, checks, releases, tags,
    _comments: comments.map((comment) => ({
      commentKey: comment.commentKey, kind: comment.kind, pullNumber: comment.pullNumber, issueNumber: comment.issueNumber,
      authorLogin: comment.authorLogin, body: comment.body, createdAt: comment.createdAt, updatedAt: comment.updatedAt,
      htmlUrl: comment.htmlUrl, roleKey: comment.roleKey || null, attribution: comment.attribution || null,
    })),
    _coordinationTexts: [
      ...comments.filter((comment) => !comment.attribution?.automation).map((comment) => ({
        at: comment.createdAt, roleKey: comment.roleKey || null, sourceUrl: comment.htmlUrl || null,
        text: normalizeText(comment.body).slice(0, 12000),
      })),
      ...pulls.map((pull) => ({
        at: pull.updatedAt || pull.createdAt, roleKey: pull.ownerRoleKey || null, sourceUrl: pull.htmlUrl || null,
        text: normalizeText(`${pull.title}\n${pull.body || ''}`).slice(0, 16000),
      })),
      ...(documentsResult.documentEntities || []).filter((doc) => doc.authoritative).map((doc) => ({
        at: doc.refHeadCommittedAt || doc.observedAt, roleKey: null, sourceUrl: doc.sourceUrl,
        text: normalizeText(doc.content).slice(0, 24000),
      })),
    ],
  };
}
