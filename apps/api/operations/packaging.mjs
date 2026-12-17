// Deterministic validation of packaging reviews, candidate respin updates and
// independent-workspace dependency notice coverage. Claims are checked against
// observed repository files where available; missing files remain explicitly
// unvalidated rather than assumed.

import { truncate } from './evidence.mjs';
import { firstLine, normalizeText, stripMarkdown } from './parsing.mjs';

function analyzePackageScript(content) {
  const lines = normalizeText(content).split('\n');
  let buildIndex = lines.findIndex((line) => /cargo\s+build/i.test(line) && /experimental\/rune\/Cargo\.toml/i.test(line) && /studio/i.test(line));
  if (buildIndex < 0) {
    // Flags/manifest may be assembled into an array just above the cargo invocation.
    for (let index = 0; index < lines.length; index += 1) {
      if (!/cargo\s+build/i.test(lines[index])) continue;
      const window = lines.slice(Math.max(0, index - 8), index + 3).join('\n');
      if (/experimental\/rune\/Cargo\.toml/i.test(window) && /studio/i.test(window)) { buildIndex = index; break; }
    }
  }
  const copyIndex = lines.findIndex((line) => /copy-item/i.test(line) && /studio/i.test(line));
  const buildLine = buildIndex >= 0 ? lines[buildIndex].trim() : null;
  const copyLine = copyIndex >= 0 ? lines[copyIndex].trim() : null;
  let previousBuildIndex = -1;
  for (let index = buildIndex - 1; index >= 0; index -= 1) {
    if (/cargo\s+build/i.test(lines[index])) { previousBuildIndex = index; break; }
  }
  const buildWindowStart = Math.max(0, previousBuildIndex + 1, buildIndex - 8);
  const buildWindow = buildIndex >= 0 ? lines.slice(buildWindowStart, buildIndex + 2).join('\n') : '';
  const buildUsesFlags = Boolean(buildLine && (/@(?:runeFlags|flags)\b|--locked|--offline/i.test(buildWindow)));
  const buildHasLocked = Boolean(buildLine && /--locked/i.test(buildWindow));
  const buildHasOffline = Boolean(buildLine && /--offline/i.test(buildWindow));
  const buildHasTargetDir = Boolean(buildLine && /--target-dir/i.test(buildWindow));
  const copyHardcodedTarget = Boolean(copyLine && (/experimental\/rune\/target\/release\/studio/i.test(copyLine) ||
    (/Join-Path\s+\$root/i.test(copyLine) && /experimental\/rune\/target\/release/i.test(copyLine))));
  return {
    lineCount: lines.length,
    buildLine, buildLineNumber: buildIndex >= 0 ? buildIndex + 1 : null,
    copyLine, copyLineNumber: copyIndex >= 0 ? copyIndex + 1 : null,
    buildWindow: truncate(buildWindow, 700),
    buildUsesFlags, buildHasLocked, buildHasOffline, buildHasTargetDir, copyHardcodedTarget,
    studioFlagsAndDedicatedTarget: buildUsesFlags && buildHasTargetDir && !copyHardcodedTarget,
    staleTargetRisk: Boolean(buildLine && copyLine && !buildHasTargetDir && copyHardcodedTarget),
  };
}

function findDocAt(docs, path, revision) {
  if (!revision) return null;
  const rev = String(revision).toLowerCase();
  const short = rev.slice(0, 8);
  const matches = (value) => {
    const candidate = String(value || '').toLowerCase();
    if (candidate.length < 7) return false;
    return candidate.startsWith(short) || short.startsWith(candidate.slice(0, 8)) || candidate.includes(`/${short}`);
  };
  const candidates = (docs || []).filter((doc) => doc.path === path);
  return candidates.find((doc) => matches(doc.ref) || matches(doc.refSha)) || null;
}

function latestDoc(docs, path) {
  return (docs || []).filter((doc) => doc.path === path && !(doc.provenance?.absent))
    .sort((a, b) => {
      const aDate = a.refHeadCommittedAt || '';
      const bDate = b.refHeadCommittedAt || '';
      return String(bDate).localeCompare(String(aDate)) || String(b.observedAt || '').localeCompare(String(a.observedAt || ''));
    })[0] || null;
}

function parseAboutAccepted(content) {
  if (!content) return [];
  const block = /accepted\s*=\s*\[([\s\S]*?)\]/i.exec(content)?.[1] || '';
  return [...block.matchAll(/["']([^"']+)["']/g)].map((match) => match[1]);
}

function parseWorkspaceMembers(content) {
  if (!content) return [];
  const block = /members\s*=\s*\[([\s\S]*?)\]/i.exec(content)?.[1] || '';
  return [...block.matchAll(/["']([^"']+)["']/g)].map((match) => match[1]);
}

function blobUrl(repo, revision, path, lineNumber = null) {
  const ref = revision || 'main';
  const encoded = String(path).split('/').map(encodeURIComponent).join('/');
  return `${repo.htmlUrl || 'https://github.com/mojomast/rizzdaw'}/blob/${ref}/${encoded}${lineNumber ? `#L${lineNumber}` : ''}`;
}

function parseRespinUpdates(comments) {
  const updates = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    if (!/(?:candidate respin|Integration update[^\n]*respin|Respin composition|Composition since)/i.test(body)) continue;
    if (!/(?:respin composition|composition since|responding to the verification findings|Fixed the lockfile defect|Fixed the packaging defect|Licensing finding)/i.test(body)) continue;
    if (/^\s*Claiming\b/i.test(body.slice(0, 300))) continue;
    if (/Candidate commit:\*{0,2}/i.test(body) && /^#{1,4}\s*0\.9\.1 integration candidate/im.test(body)) continue;
    const head = /head\s+`?([0-9a-f]{7,40})`?/i.exec(body)?.[1] || null;
    const branch = /branch\s+`([^`]+)`/i.exec(body)?.[1] || null;
    const mergeCommits = [];
    for (const match of body.matchAll(/merge commits?\s+`?([0-9a-f]{7,40})`?/gi)) mergeCommits.push(match[1]);
    const included = [];
    for (const match of body.matchAll(/(?:\*\*)?Included(?:\*\*)?\s+`?(task\/[A-Za-z0-9._/-]+)`?\s*@\s*`?([0-9a-f]{7,40})`?(?:\s*\(contains[^)]*?`?([0-9a-f]{7,40})`?\))?/gi)) {
      included.push({ branch: match[1], revision: match[2], containsRevision: match[3] || null });
    }
    const lockfileFixed = /fixed the lockfile defect|refreshed to\s+0\.9\.1|cargo check --locked[^\n]{0,120}exit\s*0/i.test(body);
    const packagingFixed = /fixed the packaging defect|dedicated\s+`?--target-dir`?|copies?\s+only from that exact output|studio build now passes/i.test(body);
    const licensingBlock = /Licensing finding[^\n]*\n([\s\S]*?)(?=\n### |$)/i.exec(body)?.[1] || null;
    const licensing = licensingBlock ? {
      policyDecisionRequired: /policy decision|has not decided|notice coverage is incomplete|outside the project's accepted-license/i.test(licensingBlock),
      summary: truncate(stripMarkdown(licensingBlock), 900),
      crates: [...licensingBlock.matchAll(/`([a-z0-9_-]+ \d+\.\d+\.\d+)`/gi)].map((match) => match[1]),
      licenses: [...new Set([...licensingBlock.matchAll(/\b([A-Za-z0-9.-]+-\d+\.\d+)\b/g)].map((match) => match[1]))].filter((value) => /^[A-Z]/.test(value) || /BSD|MIT|Apache|BSL/i.test(value)),
      bsl: /BSL-1\.0/i.test(licensingBlock),
      independentRuneWorkspace: /Rune workspace/i.test(licensingBlock),
      cargoAboutFails: /cargo about[^\n]{0,120}fails/i.test(licensingBlock),
    } : null;
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    updates.push({
      id: `respin:comment:${commentId}`, commentId,
      title: firstLine(body, 220),
      branch, head, mergeCommits, included,
      lockfileFixed, packagingFixed, licensing,
      exactPinPending: /exact pin declared when green|local verification/i.test(body) && !/^(?:##\s*)?0\.9\.1 integration candidate declared/im.test(body),
      reportedAt: comment.createdAt,
      reportedByRoleKey: comment.roleKey || null,
      sourceUrl: comment.htmlUrl || null,
      note: truncate(stripMarkdown(body), 1600),
      rawText: truncate(body, 12000),
    });
  }
  return updates;
}

function timeMs(value) { return typeof value === 'number' ? value : (Date.parse(value || 0) || 0); }

function extractLicensingApprovalProvenance(comments = []) {
  const recorded = [];
  const recognition = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    if (!/BSL-1\.0/i.test(body)) continue;
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    const authorLogin = comment.authorLogin || null;
    const sharedAccount = ['mojomast', 'devin-ai-integration[bot]'].includes(String(authorLogin || ''));
    const approvalWording = /(?:Owner decision received\s*:?[^\n]{0,80}BSL-1\.0[^\n]{0,80}(?:is\s+)?approved|Kyle confirmed acceptance[^.]{0,160}BSL-1\.0|owner (?:has )?(?:approved|accepted)[^.]{0,120}BSL-1\.0|BSL-1\.0[^\n.]{0,40}(?:is\s+)?approved by (?:the )?owner)/i.test(body);
    if (approvalWording && !/(?:not approved|no policy approval|recommend|has not decided|policy decision remains|if approved)/i.test(body)) {
      const thirdPersonRelay = /Owner decision received/i.test(body) && /(?:Kyle|owner)\b/i.test(body) && !/^(?:Owner decision|Decision)\s*:/im.test(body);
      recorded.push({
        id: `recorded-owner-approval:comment:${commentId}`, commentId, sourceUrl: comment.htmlUrl || null,
        authorLogin, roleKey: comment.roleKey || null, attributionConfidence: comment.attribution?.confidence || null,
        recordedAt: comment.createdAt || null, sharedGitHubLogin: sharedAccount,
        authority: 'recorded_owner_approval_relayed', authenticatedOwnerAuthorization: false,
        provenance: thirdPersonRelay ? 'relayed_third_person_record' : 'recorded_github_owner_comment',
        provenanceUncertainty: `Recorded in a GitHub comment by @${authorLogin || 'unknown'} via a shared account used by both the human owner and agents${comment.roleKey ? ` (role attribution: ${comment.roleKey}, confidence ${comment.attribution?.confidence || 'unknown'})` : ''}. RizzForge cannot independently authenticate that the human owner authored the comment.${thirdPersonRelay ? ' The wording is a third-person relay (“Owner decision received… Kyle confirmed…”).' : ''}`,
        note: truncate(stripMarkdown(body), 900),
      });
    }
    if (/(?:owner approval is recorded|owner BSL-1\.0 decision|policy blocker is no longer blocked on an owner decision)/i.test(body) && !approvalWording) {
      recognition.push({
        id: `approval-recognition:comment:${commentId}`, commentId, sourceUrl: comment.htmlUrl || null,
        authorLogin, roleKey: comment.roleKey || null, attributionConfidence: comment.attribution?.confidence || null,
        occurredAt: comment.createdAt || null, note: truncate(stripMarkdown(body), 600),
      });
    }
  }
  recorded.sort((a, b) => timeMs(b.recordedAt) - timeMs(a.recordedAt));
  recognition.sort((a, b) => timeMs(b.occurredAt) - timeMs(a.occurredAt));
  return { recordedOwnerApproval: recorded[0] || null, recordedApprovals: recorded, releaseEngineeringRecognition: recognition[0] || null, recognition };
}

function stageClaim(comments, approvalMs, patterns, exclude) {
  for (const comment of comments.slice().sort((a, b) => timeMs(b.createdAt) - timeMs(a.createdAt))) {
    if (timeMs(comment.createdAt) <= approvalMs) continue;
    const body = normalizeText(comment.body);
    if (!/BSL-1\.0|notices?|about\.toml/i.test(body)) continue;
    if (exclude.test(body)) continue;
    if (patterns.some((pattern) => pattern.test(body))) {
      const id = String(comment.commentKey || '').split(':').at(-1);
      return { sourceUrl: comment.htmlUrl || null, commentId: id, roleKey: comment.roleKey || null, occurredAt: comment.createdAt || null, note: truncate(stripMarkdown(body), 360) };
    }
  }
  return null;
}

function validateLicensingStages({ comments = [], documents = [], repo, approvalRecorded = null, recognition = null }) {
  const approvalMs = timeMs(approvalRecorded?.recordedAt || 0);
  const runeAboutDoc = latestDoc(documents, 'experimental/rune/about.toml');
  const accepted = parseAboutAccepted(runeAboutDoc?.content);
  const configObserved = accepted.some((license) => /BSL-1\.0/i.test(license));
  const configClaim = stageClaim(comments, approvalMs,
    [/experimental\/rune\/about\.toml[^\n]{0,100}(?:updated|adds?|accepts?|includes?)[^\n]{0,40}BSL/i, /(?:updated|configured|implemented|added)[^\n]{0,80}BSL-1\.0[^\n]{0,80}(?:license policy|about\.toml|accepted-license)/i, /license policy (?:configuration )?(?:updated|implemented)[^\n]{0,80}BSL/i],
    /implementing|remains? open|pending|must|needs? to|not yet/i);
  const noticeDocs = (documents || []).filter((doc) => /rune/i.test(doc.path || '') && /notice|third[-_ ]party|license/i.test(doc.path || '') && !/Cargo\.toml|Cargo\.lock|about\.toml/i.test(doc.path || ''));
  const noticeClaim = stageClaim(comments, approvalMs,
    [/(?:Rune[^\n]{0,100}notices?[^\n]{0,100}(?:generated|produced|added|integrated|contain|include))|(?:(?:generated|created|added)[^\n]{0,80}(?:Rune|third-party|third party)[^\n]{0,80}notices?)/i],
    /remains? open|pending|must|needs? to|not yet|blocker/i);
  const packageClaim = stageClaim(comments, approvalMs,
    [/packaged[^\n]{0,100}notices?[^\n]{0,100}(?:verified|confirmed|contain|include|present)|extracted package[^\n]{0,120}notices?[^\n]{0,80}(?:verified|confirmed|present|contain)/i],
    /remains? open|pending|must|needs? to|not yet|blocker/i);
  const configurationImplemented = {
    status: configObserved ? 'observed' : configClaim ? 'claimed' : 'not_observed',
    verified: configObserved, claimed: Boolean(configClaim),
    evidence: runeAboutDoc ? { path: 'experimental/rune/about.toml', ref: runeAboutDoc.ref || null, refSha: runeAboutDoc.refSha || null, acceptedLicenses: accepted, url: blobUrl(repo, runeAboutDoc.refSha || runeAboutDoc.ref, 'experimental/rune/about.toml') } : null,
    claim: configClaim,
    missingEvidence: configObserved ? null : 'No observed experimental/rune/about.toml accepting BSL-1.0 at a resolved ref.',
  };
  const noticesGenerated = {
    status: noticeDocs.length ? 'observed' : noticeClaim ? 'claimed' : 'not_observed',
    verified: noticeDocs.length > 0, claimed: Boolean(noticeClaim),
    evidence: noticeDocs.slice(0, 4).map((doc) => ({ path: doc.path, ref: doc.ref || null, refSha: doc.refSha || null, url: doc.url || blobUrl(repo, doc.refSha || doc.ref, doc.path) })),
    claim: noticeClaim,
    missingEvidence: noticeDocs.length ? null : 'No generated Rune third-party notice/license artifact observed yet.',
  };
  const packagedNoticesVerified = {
    status: packageClaim ? 'claimed' : 'not_observed',
    verified: false, claimed: Boolean(packageClaim), evidence: null, claim: packageClaim,
    missingEvidence: packageClaim ? 'Packaged notice verification is claimed in a comment but independent extracted-package evidence is not observed.' : 'No extracted packaged-notice verification evidence observed yet.',
  };
  const allObserved = configurationImplemented.verified && noticesGenerated.verified && packagedNoticesVerified.verified;
  const complete = Boolean(approvalRecorded && allObserved);
  return {
    recordedOwnerApproval: approvalRecorded,
    releaseEngineeringRecognition: recognition,
    authenticatedOwnerAuthorization: {
      granted: false, status: 'not_independently_authenticated', method: null,
      note: 'No independently authenticated RizzForge owner authorization is observed. GitHub comments, including relayed “Owner decision received” comments via shared @mojomast, are recorded evidence only and are not elevated to authenticated owner authority.',
    },
    configurationImplemented, noticesGenerated, packagedNoticesVerified,
    remainingStages: [
      configurationImplemented.verified ? null : 'configuration implementation',
      noticesGenerated.verified ? null : 'notice generation',
      packagedNoticesVerified.verified ? null : 'packaged notice verification',
    ].filter(Boolean),
    complete,
    provenanceUncertainty: approvalRecorded ? approvalRecorded.provenanceUncertainty : null,
  };
}

function validatePackagingReview(review, docs, respinUpdates, policyDecisions, repo, comments = [], approvalProvenance = {}) {
  const revision = review.reviewedRevision;
  const packageDoc = findDocAt(docs, 'scripts/package.ps1', revision);
  const packageAnalysis = packageDoc ? analyzePackageScript(packageDoc.content) : null;

  const rootCargoDoc = findDocAt(docs, 'Cargo.toml', revision);
  const runeCargoDoc = findDocAt(docs, 'experimental/rune/Cargo.toml', revision);
  const rootAboutDoc = findDocAt(docs, 'about.toml', revision);
  const runeAboutDoc = findDocAt(docs, 'experimental/rune/about.toml', revision);
  const rootMembers = parseWorkspaceMembers(rootCargoDoc?.content);
  const runeIsWorkspace = Boolean(runeCargoDoc && /^\s*\[workspace\]/m.test(runeCargoDoc.content));
  const rootIncludesRune = rootMembers.includes('experimental/rune');
  const runePinnedGit = runeCargoDoc ? /rune\s*=\s*\{[^}]*git\s*=\s*"https:\/\/github\.com\/[^"]+"/i.test(runeCargoDoc.content) : null;
  const acceptedLicenses = parseAboutAccepted(rootAboutDoc?.content);
  const runeAboutPresent = Boolean(runeAboutDoc);
  const runeAboutAcceptsBsl = runeAboutPresent && /\bBSL-1\.0\b/i.test(runeAboutDoc.content);
  const independentRuneWorkspace = runeCargoDoc ? (runeIsWorkspace && !rootIncludesRune) : null;
  const rootAboutCoversRune = rootAboutDoc && rootCargoDoc && runeCargoDoc ? !(independentRuneWorkspace === true) : null;

  const evidence = [];
  if (packageDoc) {
    evidence.push({
      label: `scripts/package.ps1 at ${revision} (Studio build line ${packageAnalysis.buildLineNumber ?? '?'}, copy line ${packageAnalysis.copyLineNumber ?? '?'})`,
      url: blobUrl(repo, revision, 'scripts/package.ps1', packageAnalysis.buildLineNumber),
      path: 'scripts/package.ps1', excerpt: packageAnalysis.buildLine || packageAnalysis.copyLine,
    });
  }
  if (rootCargoDoc) evidence.push({ label: `Root Cargo.toml workspace members at ${revision}`, url: blobUrl(repo, revision, 'Cargo.toml'), path: 'Cargo.toml', excerpt: `members include experimental/rune: ${rootIncludesRune}` });
  if (runeCargoDoc) evidence.push({ label: `Independent Rune workspace Cargo.toml at ${revision}`, url: blobUrl(repo, revision, 'experimental/rune/Cargo.toml'), path: 'experimental/rune/Cargo.toml', excerpt: `workspace: ${runeIsWorkspace}; pinned Rune git dependency: ${runePinnedGit}` });
  if (rootAboutDoc) evidence.push({ label: `Root about.toml accepted licenses at ${revision}`, url: blobUrl(repo, revision, 'about.toml'), path: 'about.toml', excerpt: acceptedLicenses.join(', ') });
  if (runeAboutDoc) evidence.push({ label: `Rune workspace about.toml at ${revision}`, url: blobUrl(repo, revision, 'experimental/rune/about.toml'), path: 'experimental/rune/about.toml', excerpt: runeAboutDoc.content.slice(0, 160) });

  const studioClaim = review.claims.studioTargetDir;
  const noticesClaim = review.claims.runeNotices;
  const studioValidated = Boolean(packageAnalysis);
  const studioConfirmed = studioValidated ? Boolean(packageAnalysis.staleTargetRisk) : null;
  const noticesValidated = Boolean(rootCargoDoc && runeCargoDoc && rootAboutDoc);
  const noticesGapConfirmed = noticesValidated ? Boolean(independentRuneWorkspace && (!runeAboutPresent || !rootAboutCoversRune)) : null;

  // Later respin or branch-head source validation for the packaging fix.
  const respin = [...respinUpdates]
    .filter((update) => Date.parse(update.reportedAt || 0) > Date.parse(review.reviewedAt || 0))
    .filter((update) => update.packagingFixed || update.lockfileFixed || update.licensing)
    .sort((a, b) => String(b.reportedAt || '').localeCompare(String(a.reportedAt || '')))[0] || null;
  const latestScriptDoc = latestDoc(docs, 'scripts/package.ps1');
  const latestScriptAnalysis = latestScriptDoc && latestScriptDoc !== packageDoc ? analyzePackageScript(latestScriptDoc.content) : null;
  const fixedScriptRevision = latestScriptAnalysis?.studioFlagsAndDedicatedTarget ? (latestScriptDoc.refSha || latestScriptDoc.ref || null) : null;
  const licensing = respin?.licensing || null;
  const reviewTime = Date.parse(review.reviewedAt || 0);
  const policyDecision = [...(policyDecisions || [])]
    .filter((decision) => Date.parse(decision.occurredAt || 0) > reviewTime)
    .sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')))[0] || null;
  const policyAccepted = policyDecision?.status === 'accepted';
  const noticesVerified = Boolean(policyDecision?.noticesVerified);
  const recordedOwnerApproval = approvalProvenance.recordedOwnerApproval || null;
  const releaseEngineeringRecognition = approvalProvenance.releaseEngineeringRecognition || null;
  const licensingStages = validateLicensingStages({ comments, documents: docs, repo, approvalRecorded: recordedOwnerApproval, recognition: releaseEngineeringRecognition });
  const effectiveApprovalRecorded = Boolean(recordedOwnerApproval);
  const noticesResolvedByPolicy = Boolean(licensingStages.complete);
  const ownerDecisionPending = Boolean(noticesGapConfirmed && !effectiveApprovalRecorded && !policyAccepted && (licensing?.policyDecisionRequired || licensing?.bsl));
  const implementationPending = Boolean(noticesGapConfirmed && !noticesResolvedByPolicy);
  const studioFixedInSource = Boolean(fixedScriptRevision);
  const studioFixedReported = Boolean(respin?.packagingFixed);

  return {
    validationStatus: studioValidated && noticesValidated ? 'validated' : (studioValidated || noticesValidated ? 'partially_validated' : 'unvalidated'),
    studioClaim: {
      claim: studioClaim, validated: studioValidated, confirmed: studioConfirmed,
      analysis: packageAnalysis, evidenceUrl: packageDoc ? blobUrl(repo, revision, 'scripts/package.ps1', packageAnalysis.buildLineNumber) : null,
      copyEvidenceUrl: packageDoc ? blobUrl(repo, revision, 'scripts/package.ps1', packageAnalysis.copyLineNumber) : null,
      fixReportedAt: respin?.reportedAt || null, fixReportedSourceUrl: respin?.packagingFixed ? respin.sourceUrl : null,
      fixedInSourceRevision: fixedScriptRevision, fixedInSourceRef: latestScriptDoc?.ref || null,
      fixedInSourceEvidenceUrl: fixedScriptRevision ? blobUrl(repo, latestScriptDoc.refSha || fixedScriptRevision, 'scripts/package.ps1', latestScriptAnalysis.buildLineNumber) : null,
      status: studioConfirmed && !studioFixedInSource && !studioFixedReported ? 'confirmed_defect'
        : studioConfirmed && !studioFixedInSource && studioFixedReported ? 'respin_fix_reported_source_unverified'
        : studioConfirmed && studioFixedInSource ? 'source_fixed_pending_declared_candidate'
        : studioConfirmed === false ? 'not_confirmed' : 'unvalidated',
    },
    noticesClaim: {
      claim: noticesClaim, validated: noticesValidated, gapConfirmed: noticesGapConfirmed,
      independentRuneWorkspace, runeIsWorkspace, rootIncludesRune, runePinnedGit,
      acceptedLicenses, runeAboutPresent, runeAboutAcceptsBsl, rootAboutCoversRune,
      licensing, policyDecision, policyAccepted, noticesVerified,
      recordedOwnerApproval, releaseEngineeringRecognition, licensingStages,
      authenticatedOwnerAuthorization: licensingStages.authenticatedOwnerAuthorization,
      configurationImplemented: licensingStages.configurationImplemented,
      noticesGenerated: licensingStages.noticesGenerated,
      packagedNoticesVerified: licensingStages.packagedNoticesVerified,
      ownerDecisionPending, implementationPending,
      policyDecisionRequired: ownerDecisionPending,
      resolvedByPolicy: noticesResolvedByPolicy,
      status: noticesGapConfirmed && noticesResolvedByPolicy ? 'policy_resolved_notices_verified'
        : noticesGapConfirmed && effectiveApprovalRecorded ? 'recorded_owner_approval_implementation_pending'
        : noticesGapConfirmed && policyAccepted && !noticesVerified ? 'policy_accepted_notices_verification_pending'
        : ownerDecisionPending ? 'confirmed_notice_gap_policy_decision_required'
        : noticesGapConfirmed ? 'confirmed_notice_gap'
        : noticesGapConfirmed === false ? 'not_confirmed' : 'unvalidated',
    },
    evidence,
  };
}

export function extractPackagingSignals({ config, repository, comments = [], documents = [], resolver, now = Date.now() }) {
  const respinUpdates = parseRespinUpdates(comments);
  const approvalProvenance = extractLicensingApprovalProvenance(comments);
  const policyDecisions = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    if (!/BSL-1\.0/i.test(body)) continue;
    // Only the human owner can make this licensing-policy decision. Agent
    // inventories/recommendations must never be parsed as owner approval.
    if (comment.roleKey !== 'human-owner') continue;
    if (/(?:has not decided|not decided|remains with|policy not changed|outside the project's accepted-license|needs a policy decision|policy decision remains|recommend(?:s|ed|ation)?\b|no policy approval|not (?:yet )?(?:approved|accepted)|awaiting (?:the )?owner|blocked on (?:the )?owner|if approved|has not decided this|not decided this)/i.test(body)) continue;
    const explicitDecision = /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Decision|Owner decision|Policy decision)\s*:\s*(?:accept|approve|allow)/i.test(body)
      || /\bowner\s+(?:accepts|approved|decided to accept|decision\s*:\s*accept)\b/i.test(body)
      || /\bpolicy\s+(?:is\s+)?updated\b[^\n.]{0,120}BSL-1\.0/i.test(body)
      || /\baccept(?:s|ed)?\s+BSL-1\.0\s+for\b/i.test(body);
    if (!explicitDecision) continue;
    if (!/polic|licen[cs]e|notice|about\.toml/i.test(body)) continue;
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    const excluded = /(?:exclude|remove|defer|reject)[^\n.]{0,60}BSL-1\.0|BSL-1\.0[^\n.]{0,60}(?:excluded|rejected|deferred)/i.test(body);
    const noticesVerified = /(?:separate\s+)?Rune[^\n.]{0,120}notices?[^\n.]{0,80}\b(?:verified|confirmed|generated)\b|\bnotices?\b[^\n.]{0,80}\b(?:verified|confirmed|generated)\b[^\n.]{0,80}Rune/i.test(body);
    policyDecisions.push({
      id: `policy-decision:comment:${commentId}`, commentId,
      status: excluded ? 'rejected_or_deferred' : 'accepted',
      noticesVerified,
      occurredAt: comment.createdAt, roleKey: comment.roleKey || null, sourceUrl: comment.htmlUrl || null,
      note: truncate(stripMarkdown(body), 600),
    });
  }
  const licensingReviews = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    if (!/BSL-1\.0/i.test(body) || !/clipboard-win|error-code/i.test(body)) continue;
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    licensingReviews.push({
      id: `licensing-review:comment:${commentId}`, commentId,
      occurredAt: comment.createdAt, roleKey: comment.roleKey || null, sourceUrl: comment.htmlUrl || null,
      identityVerified: /checksum|SPDX|byte-identical|LICENSE/i.test(body),
      recommendation: /recommend narrow approval|recommend.*approv/i.test(body),
      policyStillPending: /policy not changed|remains with (?:the )?owner|policy decision remains/i.test(body),
      note: truncate(stripMarkdown(body), 900),
    });
  }
  const packagingReviews = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    const revisionMatch = /Packaging review for\s+`?([0-9a-f]{7,40})`?/i.exec(body);
    if (!revisionMatch) continue;
    const rawRevision = revisionMatch[1].toLowerCase();
    const reviewedRevision = resolver.resolve(rawRevision) || rawRevision;
    const studioTargetDir = /(?:package\.ps1|Studio|Rune)/i.test(body) && /(?:hard-coded|CARGO_TARGET_DIR|@flags|explicit target|stale Studio)/i.test(body);
    const runeNotices = /cargo about|Rune notices|Rune workspace|dependency notice|notice coverage/i.test(body);
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    const review = {
      id: `packaging-review:comment:${commentId}`,
      commentId, reviewedRevision, reviewedRawRevision: rawRevision,
      title: firstLine(body, 240),
      claims: {
        studioTargetDir: studioTargetDir ? {
          summary: 'scripts/package.ps1 builds Studio without locked/offline/target flags or an explicit target directory, then copies from hard-coded experimental/rune/target/release; CARGO_TARGET_DIR/configured target can fail or pick up stale Studio bytes.',
          recommendation: 'Pass locked/offline/target flags and a dedicated target directory, and copy from that exact triple-specific output.',
          raw: truncate(stripMarkdown(body), 900),
        } : null,
        runeNotices: runeNotices ? {
          summary: 'Root cargo about generate --workspace does not cover the independent Rune workspace and pinned Rune git dependency; separate Rune notices/dependency coverage for the packaged binary must be confirmed.',
          raw: truncate(stripMarkdown(body), 900),
        } : null,
      },
      reviewedAt: comment.createdAt,
      reviewedByRoleKey: comment.roleKey || null,
      sourceUrl: comment.htmlUrl || null,
      staticReview: /static review only/i.test(body),
      validation: null,
      respin: null,
    };
    review.validation = validatePackagingReview(review, documents, respinUpdates, policyDecisions, repository, comments, approvalProvenance);
    review.validation.licensingReviews = licensingReviews.filter((item) => Date.parse(item.occurredAt || 0) >= Date.parse(review.reviewedAt || 0));
    const matchingRespin = [...respinUpdates].sort((a, b) => String(b.reportedAt || '').localeCompare(String(a.reportedAt || '')))[0] || null;
    review.respin = matchingRespin ? {
      commentId: matchingRespin.commentId, reportedAt: matchingRespin.reportedAt, sourceUrl: matchingRespin.sourceUrl,
      head: matchingRespin.head, branch: matchingRespin.branch, packagingFixed: matchingRespin.packagingFixed,
      lockfileFixed: matchingRespin.lockfileFixed, licensing: matchingRespin.licensing, exactPinPending: matchingRespin.exactPinPending,
    } : null;
    packagingReviews.push(review);
  }
  return { packagingReviews, respinUpdates, policyDecisions, licensingReviews, licensingApprovalProvenance: approvalProvenance };
}
