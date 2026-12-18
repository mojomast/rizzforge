// Attribution and observation extraction from comments, reviews and handoffs.
// Shared GitHub accounts are disambiguated with explicit signatures, branch
// conventions, session links and human corrections, with visible confidence.

import {
  branchNameFromText, createShaResolver, extractClaimFromText, extractFullShas, extractLimitations,
  extractRequestsFromText, extractSessions, firstLine, inferProductKey, looksLikeVerificationReport,
  matchRoleBySignature, normalizeText, parseStatusReport, parseVerificationText, roleKeyFromOwner,
  splitVerificationChunks, stripMarkdown,
} from './parsing.mjs';
import { truncate } from './evidence.mjs';
import { primaryProductKey, productsForBranch, roleByKey, roleProductKeys } from './config.mjs';

export const BOT_REVIEW_PATTERN = /I'll fix CI failures|Devin Review analyzed|devin-pr-monitoring-controls|Stop Devin from responding|Devin automatically fixed|Devin Review found|Open in Devin Desktop|View findings.*Devin Review/i;

function fillFallbackProduct(parsed, roleKey, config = null) {
  const keys = roleProductKeys(config, roleKey);
  if (keys.length === 1) return keys[0];
  return primaryProductKey(config);
}

export function applyCorrection(corrections, { recordKey, login, pullNumber }, roles) {
  if (!Array.isArray(corrections)) return null;
  const valid = (roleKey) => roles.some((role) => role.key === roleKey);
  for (const correction of corrections) {
    const shortCommentKey = String(recordKey).replace(/^comment:(?:issue_comment|review|review_comment):/, 'comment:');
    const match = correction.subjectType === 'record' && (correction.subjectKey === recordKey || correction.subjectKey === shortCommentKey ||
        correction.subjectKey === `comment:issue_comment:${String(recordKey).split(':').at(-1)}`)
      || correction.subjectType === 'login' && login && correction.subjectKey === login
      || correction.subjectType === 'pull' && pullNumber != null && correction.subjectKey === `pull:${pullNumber}`;
    if (match && valid(correction.roleKey)) {
      return {
        roleKey: correction.roleKey,
        confidence: correction.confidence || 'confirmed',
        rationale: `human correction: ${truncate(correction.reason || 'attribution override', 220)}`,
        overridden: true,
        correctionId: correction.id || null,
      };
    }
  }
  return null;
}

export function buildSessionRoleMap(config, pulls, comments) {
  const map = new Map();
  for (const pull of pulls) {
    if (!pull.ownerRoleKey) continue;
    for (const session of pull.sessions || []) map.set(session, pull.ownerRoleKey);
  }
  for (const comment of comments) {
    if (comment.attribution?.roleKey && ['confirmed', 'strongly_inferred'].includes(comment.attribution.confidence)) {
      for (const session of extractSessions(comment.body)) if (!map.has(session)) map.set(session, comment.attribution.roleKey);
    }
  }
  return map;
}

function confidenceForSignature(config, roleKey, result, authorLogin) {
  // matchRoleBySignature already accounts for whether the author login is a
  // known (possibly shared) identity for the attributed role.
  return result;
}

export function attributeComment(config, comment, { pull, sessionRoles, corrections }) {
  if (comment.kind === 'review' && BOT_REVIEW_PATTERN.test(comment.body)) {
    return { roleKey: null, confidence: 'confirmed', rationale: 'automated review bot output, not a logical role', automation: 'devin-review' };
  }
  const signatureForBot = matchRoleBySignature(config, comment.body, comment.authorLogin);
  if (BOT_REVIEW_PATTERN.test(comment.body) && comment.authorLogin === 'devin-ai-integration[bot]' && !signatureForBot.roleKey && !/Verification Status|Claiming|acknowledged/i.test(comment.body)) {
    return { roleKey: null, confidence: 'confirmed', rationale: 'automated review bot output, not a logical role', automation: 'devin-review' };
  }
  const corrected = applyCorrection(corrections, { recordKey: `comment:${comment.commentKey}`, login: comment.authorLogin, pullNumber: comment.pullNumber }, config.roles);
  if (corrected) return corrected;
  const bySignature = confidenceForSignature(config, null, matchRoleBySignature(config, comment.body, comment.authorLogin), comment.authorLogin);
  if (bySignature.roleKey) return bySignature;
  if (bySignature.confidence === 'conflicting') return bySignature;
  for (const session of extractSessions(comment.body)) {
    if (sessionRoles?.has(session)) {
      return {
        roleKey: sessionRoles.get(session), confidence: 'strongly_inferred',
        rationale: `session link maps to ${sessionRoles.get(session)}`, session,
      };
    }
  }
  const roles = config.roles;
  const login = comment.authorLogin;
  const loginRoles = roles.filter((role) => (role.githubLogins || []).includes(login));
  if (login && loginRoles.length === 1) {
    return { roleKey: loginRoles[0].key, confidence: 'strongly_inferred', rationale: 'dedicated GitHub identity' };
  }
  if (login && loginRoles.length > 1) {
    return {
      roleKey: null, confidence: 'unknown',
      rationale: `shared GitHub identity @${login} is used by ${loginRoles.map((r) => r.name).join(', ')}; no explicit role signature`,
      ambiguous: true, candidates: loginRoles.map((r) => r.key),
    };
  }
  return { roleKey: null, confidence: 'unknown', rationale: 'no role signature or identity link matched' };
}

export function attributePull(config, pull, { sessionRoles, corrections }) {
  const corrected = applyCorrection(corrections, { recordKey: `pull:${pull.number}`, pullNumber: pull.number, login: pull.authorLogin }, config.roles);
  if (corrected) return corrected;
  const branchRoles = config.roles.filter((role) => (role.branchPatterns || []).some((pattern) => new RegExp(pattern).test(pull.headRef || '')));
  if (branchRoles.length === 1) {
    return {
      roleKey: branchRoles[0].key, confidence: 'strongly_inferred',
      rationale: `branch ${pull.headRef} matches ${branchRoles[0].name} branch convention`,
      loginMatches: (branchRoles[0].githubLogins || []).includes(pull.authorLogin),
    };
  }
  if (branchRoles.length > 1) {
    return { roleKey: null, confidence: 'conflicting', rationale: `branch ${pull.headRef} matches multiple role branch conventions`, candidates: branchRoles.map((r) => r.key) };
  }
  const bySignature = matchRoleBySignature(config, `${pull.title}\n${pull.body}`, pull.authorLogin);
  if (bySignature.roleKey) return bySignature;
  for (const session of extractSessions(pull.body)) if (sessionRoles?.has(session)) return { roleKey: sessionRoles.get(session), confidence: 'strongly_inferred', rationale: 'session link' };
  return { roleKey: null, confidence: 'unknown', rationale: 'no branch convention, signature or session link matched', ambiguous: Boolean(pull.authorLogin) };
}

export function attributeRecords(config, evidence, { corrections = [] } = {}) {
  const pulls = (evidence.pulls || []).map((pull) => ({ ...pull }));
  // First pass: branch-convention pull attribution seeds the session map.
  const preliminarySessions = new Map();
  for (const pull of pulls) {
    const attr = attributePull(config, pull, { sessionRoles: null, corrections });
    pull.attribution = attr;
    if (attr.roleKey) for (const session of extractSessions(pull.body || '')) preliminarySessions.set(session, attr.roleKey);
  }
  const comments = (evidence.comments || []).map((comment) => ({ ...comment }));
  const sessionRoles = new Map(preliminarySessions);
  for (const pull of pulls) {
    // Re-attribute pulls with session knowledge (a session may reveal a role when a branch is ambiguous).
    if (!pull.attribution?.roleKey) pull.attribution = attributePull(config, pull, { sessionRoles, corrections });
    if (pull.attribution?.roleKey) for (const session of extractSessions(pull.body || '')) sessionRoles.set(session, pull.attribution.roleKey);
  }
  for (const comment of comments) {
    comment.attribution = attributeComment(config, comment, { sessionRoles, corrections });
    if (comment.attribution?.roleKey && roleByKey(config, comment.attribution.roleKey)?.kind !== 'human') {
      for (const session of extractSessions(comment.body)) if (!sessionRoles.has(session)) sessionRoles.set(session, comment.attribution.roleKey);
    }
  }
  return { pulls, comments, sessionRoles };
}

function sourceUrlForComment(repository, comment) {
  if (comment.htmlUrl) return comment.htmlUrl;
  if (comment.pullNumber) return `${repository.htmlUrl}/pull/${comment.pullNumber}#issuecomment-${String(comment.commentKey).split(':')[1]}`;
  return repository.htmlUrl;
}

export function extractVerificationsFromComments(config, repository, comments, pulls, { resolver }) {
  const pullByNumber = new Map(pulls.map((pull) => [pull.number, pull]));
  const commentCountByPull = new Map();
  for (const comment of comments) if (comment.pullNumber) commentCountByPull.set(comment.pullNumber, (commentCountByPull.get(comment.pullNumber) || 0) + 1);
  const verifications = [];
  const reportingDefects = [];
  const reportingResolutions = [];
  for (const comment of comments) {
    if (!comment.attribution?.roleKey) continue;
    if (!comment.pullNumber && !comment.issueNumber) continue;
    const chunks = splitVerificationChunks(comment.body);
    let index = 0;
    for (const chunk of chunks) {
      index += 1;
      const pull = comment.pullNumber ? pullByNumber.get(comment.pullNumber) : null;
      const coordinationThread = pull && (/^(?:plan|docs)\//.test(pull.headRef || '') || (commentCountByPull.get(pull.number) || 0) > 40);
      const roleInfo = roleByKey(config, comment.attribution.roleKey);
      const context = {
        config,
        roleKey: comment.attribution.roleKey,
        platform: roleInfo && /windows/i.test(`${roleInfo.name || ''} ${roleInfo.environment || ''}`) ? 'windows' : undefined,
        branch: null,
        pullHeadRef: pull && !coordinationThread ? pull.headRef : null,
        title: firstLine(chunk, 200),
      };
      if (!looksLikeVerificationReport(chunk, context)) {
        // Non-report comments can still record defect resolution or reporting corrections.
        if (/(?:reporting defect|parity-report|Linux-only|compiled_coverage_present)/i.test(comment.body) && /(?:corrected at|no longer emit|now report|fixed at)\b/i.test(comment.body)) {
          const sha = [...extractFullShas(comment.body), ...resolver.resolvePrefixes(comment.body)][0] || null;
          reportingResolutions.push({
            id: `reporting-resolution:comment:${String(comment.commentKey).split(':')[1]}`,
            occurredAt: comment.createdAt, sourceUrl: sourceUrlForComment(repository, comment),
            sourceId: comment.commentKey, roleKey: comment.attribution.roleKey, revision: sha,
            summary: truncate(stripMarkdown(comment.body), 500),
            rawText: truncate(comment.body, 4000),
          });
        }
        continue;
      }
      const parsed = parseVerificationText(chunk, context);
      const sourceId = `comment:${String(comment.commentKey).split(':')[1]}${chunks.length > 1 ? `#${index}` : ''}`;
      const commentId = String(comment.commentKey).split(':')[1];
      const sourceUrl = sourceUrlForComment(repository, comment);
      let productKey = inferProductKey(config, `${parsed.title}\n${parsed.scope || ''}\n${parsed.summary}\n${parsed.searchText}`, {
        branch: parsed.revisions.primaryBranch || context.pullHeadRef,
        fallback: fillFallbackProduct(parsed, comment.attribution.roleKey, config),
      });
      // Resolve short commit pins (headings often use 8-char pins). Prefer an actual commit pin over a tree hash.
      const shortPins = [];
      const combined = /\b([0-9a-f]{7,12})\b`?\s*\+\s*`?\b([0-9a-f]{7,12})\b/.exec(chunk);
      if (combined) for (const token of [combined[1], combined[2]]) { const resolved = resolver.resolve(token); if (resolved) shortPins.push(resolved); }
      for (const match of chunk.matchAll(/(?:resolved at|pin(?:ned)?(?: at)?|at|revision|commit)\s*`?([0-9a-f]{7,12})`?/gi)) {
        const resolved = resolver.resolve(match[1]);
        if (resolved && !shortPins.includes(resolved)) shortPins.push(resolved);
      }
      let primaryRevision = parsed.revisions.primaryRevision || null;
      const isRealCommitPin = primaryRevision && primaryRevision !== parsed.revisions.treeSha && primaryRevision !== parsed.revisions.integrationCommit;
      const productInfo = (config?.products || []).find((product) => product.key === productKey) || null;
      const independentProduct = productInfo?.independent === true;
      if ((!isRealCommitPin || independentProduct) && shortPins.length) {
        const chosenShort = independentProduct && shortPins.length >= 2 && combined ? shortPins[1] : shortPins[0];
        if (!isRealCommitPin || chosenShort) primaryRevision = chosenShort;
      }
      const branchCandidates = [...(parsed.revisions.branches || [])];
      if (primaryRevision) {
        const branchForSha = [...resolver.branchesByName.values()].find((branch) => branch.headSha === primaryRevision)?.name;
        if (branchForSha && !branchCandidates.includes(branchForSha)) branchCandidates.push(branchForSha);
      }
      let chosenBranch = parsed.revisions.primaryBranch || context.pullHeadRef || null;
      const productBranchMatch = branchCandidates.find((branch) => productsForBranch(config || { products: [] }, branch).some((product) => product.key === productKey));
      if (productBranchMatch) chosenBranch = productBranchMatch;
      const productConfig = (config?.products || []).find((product) => product.key === productKey) || null;
      const inferredPlatform = parsed.platform && parsed.platform !== 'unspecified' ? parsed.platform : (productConfig?.primaryPlatform || productConfig?.platforms?.[0] || parsed.platform);
      const verification = {
        id: `verification:${sourceId}`,
        ...parsed,
        platform: inferredPlatform,
        primaryRevision,
        productKey,
        roleKey: comment.attribution.roleKey,
        verificationRoleKey: comment.attribution.roleKey,
        attribution: comment.attribution,
        occurredAt: comment.createdAt,
        source: { type: 'comment', id: commentId, url: sourceUrl, pullNumber: comment.pullNumber || null, issueNumber: comment.issueNumber || null, revision: primaryRevision },
        extractionMethod: 'deterministic_comment_parser',
        confidence: comment.attribution.confidence === 'confirmed' ? 'confirmed' : 'strongly_inferred',
        sourceRevision: primaryRevision,
        branch: chosenBranch || parsed.revisions.primaryBranch || context.pullHeadRef || null,
        mergeParents: parsed.revisions.mergeParents,
        integrationCommit: parsed.revisions.integrationCommit,
        treeSha: parsed.revisions.treeSha,
        sourceRevisions: parsed.revisions.labels,
      };
      verifications.push(verification);
      if (parsed.scopeDefect) {
        reportingDefects.push({
          id: `scope-defect:${sourceId}`,
          detectedAt: comment.createdAt,
          detectedByVerificationId: verification.id,
          detectedByComment: commentId,
          sourceUrl,
          revision: verification.primaryRevision || verification.sourceRevision,
          treeSha: verification.treeSha || null,
          platform: verification.platform,
          productKey,
          roleKey: verification.roleKey,
          title: 'Windows parity report claimed Linux-only tests were covered on Windows',
          summary: truncate(stripMarkdown(chunk.split('\n').filter((line) => /linux-only|parity|report|covered|finding/i.test(line)).join(' ')), 700),
          rawText: truncate(chunk, 6000),
        });
      }
      if (parsed.resolvesReportingDefect) {
        reportingResolutions.push({
          id: `reporting-resolution:${sourceId}`,
          occurredAt: comment.createdAt,
          sourceUrl,
          sourceId: comment.commentKey,
          roleKey: comment.attribution.roleKey,
          verificationId: verification.id,
          revision: verification.primaryRevision || verification.sourceRevision,
          summary: truncate(stripMarkdown(chunk.split('\n').filter((line) => /resolved|not_run|filtered|corrected|report/i.test(line)).join(' ')), 600),
          rawText: truncate(chunk, 6000),
        });
      }
    }
  }
  return { verifications, reportingDefects, reportingResolutions };
}

export function extractRequestsAndClaims(config, repository, comments, pulls, { resolver, verifications }) {
  const pullByNumber = new Map(pulls.map((pull) => [pull.number, pull]));
  const requests = [];
  const claims = [];
  const statusReports = [];
  for (const comment of comments) {
    if (!comment.attribution?.roleKey && comment.attribution?.confidence === 'confirmed') continue;
    const roleKey = comment.attribution?.roleKey || null;
    const pull = comment.pullNumber ? pullByNumber.get(comment.pullNumber) : null;
    const sourceUrl = sourceUrlForComment(repository, comment);
    const commentId = String(comment.commentKey).split(':')[1];
    const createdAt = comment.createdAt;
    if (roleByKey(config, roleKey)?.reportsProgress === true) {
      const status = parseStatusReport(comment.body, { resolver, config });
      if (status.isProgress || status.isPublication) {
        const milestone = (config?.milestones || []).find((item) => (item.patterns || [item.key]).some((pattern) => new RegExp(pattern, 'i').test(comment.body)))?.key || null;
        statusReports.push({
          id: `status:comment:${commentId}`, roleKey, occurredAt: createdAt, sourceUrl, sourceId: commentId,
          title: status.title, accepted: status.accepted, total: status.total,
          acceptedAlternates: status.acceptedAlternates || [], basis: status.basis || 'reported_progress',
          milestone,
          previewRevision: status.isPublication ? status.previewRevision : null,
          summary: status.summary, kind: status.isPublication ? 'publication' : 'progress',
          productKey: inferProductKey(config, `${comment.body} ${pull?.title || ''}`, { branch: pull?.headRef || null, fallback: primaryProductKey(config) }),
        });
      }
    }
    const inferredProduct = pull ? inferProductKey(config, `${pull.title} ${pull.headRef}`, { branch: pull.headRef, fallback: primaryProductKey(config) }) : primaryProductKey(config);
    const requestList = extractRequestsFromText(comment.body, {
      roleKey, createdAt, sourceUrl, sourceId: commentId, resolver, config, productKey: inferredProduct,
      pullNumber: comment.pullNumber, prHeadRef: pull?.headRef || null,
    });
    for (const request of requestList) { request.roleKey = request.requestedByRoleKey; requests.push(request); }
    const claim = extractClaimFromText(comment.body, {
      roleKey, createdAt, sourceUrl, sourceId: commentId, resolver, config, productKey: inferredProduct,
      pullNumber: comment.pullNumber, prHeadRef: pull?.headRef || null,
    });
    if (claim) {
      // Attach to an existing verification if this claim comment is linked from a report.
      claims.push(claim);
    }
    // Ownership/decision/acknowledgement comments become raw events but are not requests.
  }
  return { requests, claims, statusReports };
}

export function extractHandoffsAndAcks(config, repository, comments, pulls, { verifications, statusReports, claims }) {
  const pullByNumber = new Map(pulls.map((pull) => [pull.number, pull]));
  const handoffs = [];
  const acknowledgements = [];
  const ownershipDeclarations = [];
  const roleAliases = (config.roles || []).map((role) => {
    const labels = [role.key, role.key.replace(/-/g, ' '), role.name, String(role.name || '').replace(/\bagent\b/gi, '').trim(), ...(role.aliases || [])]
      .filter(Boolean).map((label) => String(label).toLowerCase());
    return { key: role.key, labels: [...new Set(labels)] };
  });
  const roleFromCell = (cell) => {
    const lower = String(cell || '').toLowerCase();
    const matched = roleAliases.find((item) => item.labels.some((label) => label.length >= 4 && lower.includes(label)));
    return matched?.key || roleKeyFromOwner(config, cell);
  };
  for (const comment of comments) {
    if (!comment.attribution?.roleKey) continue;
    const body = normalizeText(comment.body);
    const sourceUrl = sourceUrlForComment(repository, comment);
    const commentId = String(comment.commentKey).split(':')[1];
    const roleKey = comment.attribution.roleKey;
    // Acknowledgement or online self-introduction.
    if (/\b(?:acknowledged|acknowledging|online|introducing myself|I read PR #?\d+|UTC start)\b/i.test(body.slice(0, 1600)) &&
        !/^\s*\|/.test(body)) {
      acknowledgements.push({
        id: `ack:comment:${commentId}`, roleKey, occurredAt: comment.createdAt, sourceUrl, sourceId: commentId,
        summary: truncate(firstLine(body, 240), 240),
        kind: /\bclaimed\b|Claiming/i.test(body.slice(0, 800)) ? 'claim' : 'acknowledgement',
        pullNumber: comment.pullNumber,
      });
      if (/\b(?:Claiming|claimed)\b/i.test(body.slice(0, 900))) {
        acknowledgements.at(-1).kind = 'claim';
      }
    } else if (/\bClaiming\b/i.test(body) && /(?:verification|MSVC|regression|review)/i.test(body)) {
      acknowledgements.push({
        id: `ack:comment:${commentId}`, roleKey, occurredAt: comment.createdAt, sourceUrl, sourceId: commentId,
        summary: truncate(firstLine(body, 240), 240), kind: 'claim',
        pullNumber: comment.pullNumber,
      });
    }
    // Ownership declaration table, e.g. "Accountable agent | Scope and first action".
    for (const line of body.split('\n')) {
      if (!/^\s*\|/.test(line) || /^\s*\|?\s*[-: ]+\|/.test(line)) continue;
      const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((cell) => stripMarkdown(cell));
      if (cells.length < 2) continue;
      const targetRole = roleFromCell(cells[0]);
      if (!targetRole || /accountable agent|scope/i.test(cells[0])) continue;
      if (targetRole === roleKey && /\(me\)/i.test(cells[0])) {
        ownershipDeclarations.push({
          id: `ownership:comment:${commentId}:${targetRole}`, roleKey: targetRole, scope: truncate(cells[1], 600),
          occurredAt: comment.createdAt, sourceUrl, sourceId: commentId, pullNumber: comment.pullNumber,
        });
        continue;
      }
      if (!/accountable agent|scope and first action|handoff|first action/i.test(body)) continue;
      handoffs.push({
        id: `handoff:comment:${commentId}:${targetRole}`,
        fromRoleKey: roleKey,
        toRoleKey: targetRole,
        title: `Ownership transition → ${config.roles.find((role) => role.key === targetRole)?.name || targetRole}`,
        requestText: truncate(cells[1], 700),
        requestedAt: comment.createdAt,
        sourceUrl,
        sourceId: commentId,
        pullNumber: comment.pullNumber,
        status: 'unacknowledged',
        acknowledgement: null,
        claim: null,
        completion: null,
        confidence: 'confirmed',
      });
    }
    // Temporary worker handback / transfer statements in ownership map style comments are derived from docs.
  }
  // Match acknowledgements and claims to handoffs addressed to the same role at/after request time.
  for (const handoff of handoffs) {
    const candidates = acknowledgements.filter((ack) => ack.roleKey === handoff.toRoleKey &&
      (!ack.occurredAt || !handoff.requestedAt || Date.parse(ack.occurredAt) >= Date.parse(handoff.requestedAt) - 1000));
    const firstAck = candidates.sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)))[0] || null;
    if (firstAck) {
      handoff.acknowledgement = firstAck;
      handoff.status = firstAck.kind === 'claim' ? 'claimed' : 'acknowledged';
    }
    const claimForRole = claims.filter((claim) => claim.claimedByRoleKey === handoff.toRoleKey &&
      (!claim.claimedAt || !handoff.requestedAt || Date.parse(claim.claimedAt) >= Date.parse(handoff.requestedAt) - 1000))
      .sort((a, b) => String(a.claimedAt).localeCompare(String(b.claimedAt)))[0];
    if (claimForRole) { handoff.claim = claimForRole; handoff.status = 'claimed'; }
  }
  // Completion evidence: reports/PRs published by the receiving role after the handoff.
  for (const handoff of handoffs) {
    const completion = verifications.find((verification) => verification.roleKey === handoff.toRoleKey &&
      (!verification.occurredAt || !handoff.requestedAt || Date.parse(verification.occurredAt) >= Date.parse(handoff.requestedAt))) || null;
    if (completion) { handoff.completion = { id: completion.id, title: completion.title, occurredAt: completion.occurredAt, sourceUrl: completion.source?.url || null }; handoff.status = 'completed'; }
  }
  return { handoffs, acknowledgements, ownershipDeclarations };
}

export function extractCommentAttributions(config, evidence, attributions) {
  // Return compact attribution records for ambiguous comments (no role) for dashboard/override UI.
  const ambiguous = [];
  for (const comment of attributions.comments) {
    if (comment.attribution?.roleKey) continue;
    if (comment.attribution?.automation) continue;
    if (comment.kind !== 'issue_comment') continue;
    if (!/(?:verification|report|claim|request|owner|handoff|assignment|review|branch|revision|pin|PR #)/i.test(comment.body || '')) continue;
    ambiguous.push({
      id: `comment:${String(comment.commentKey).split(':')[1]}`,
      authorLogin: comment.authorLogin,
      createdAt: comment.createdAt,
      pullNumber: comment.pullNumber,
      url: comment.htmlUrl,
      excerpt: truncate(firstLine(comment.body, 240), 240),
      candidates: comment.attribution?.candidates || config.roles.filter((role) => (role.githubLogins || []).includes(comment.authorLogin)).map((role) => role.key),
      confidence: comment.attribution?.confidence || 'unknown',
      rationale: comment.attribution?.rationale || 'no role signature matched',
    });
  }
  return ambiguous.slice(0, 80);
}
