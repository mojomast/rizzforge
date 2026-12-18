// Deterministic validation of packaging reviews, candidate respin updates and
// independent-workspace dependency notice coverage. Claims are checked against
// observed repository files where available; missing files remain explicitly
// unvalidated rather than assumed.

import { truncate } from './evidence.mjs';
import { configuredWorkspaces, convention, primaryProduct } from './config.mjs';
import { firstLine, normalizeText, stripMarkdown } from './parsing.mjs';

function analyzePackageScript(content, config = null) {
  const lines = normalizeText(content).split('\n');
  const workspace = configuredWorkspaces(config)[0] || null;
  const manifestNeedle = workspace?.manifestPath || null;
  const workspacePath = workspace?.path || null;
  let buildIndex = lines.findIndex((line) => /(?:cargo|dotnet|npm|go|make|msbuild)\s+(?:build|publish)/i.test(line) && (!manifestNeedle || line.includes(manifestNeedle)));
  if (buildIndex < 0) {
    for (let index = 0; index < lines.length; index += 1) {
      if (!/(?:cargo|dotnet|npm|go|make|msbuild)\s+(?:build|publish)/i.test(lines[index])) continue;
      const window = lines.slice(Math.max(0, index - 8), index + 3).join('\n');
      if (!manifestNeedle || window.includes(manifestNeedle)) { buildIndex = index; break; }
    }
  }
  if (buildIndex < 0) {
    // Generic fallback: choose the last build invocation after an initial root build.
    const allBuilds = lines.map((line, index) => ({ line, index })).filter((item) => /(?:cargo|dotnet|npm|go|make|msbuild)\s+(?:build|publish)/i.test(item.line));
    buildIndex = allBuilds.length > 1 ? allBuilds.at(-1).index : (allBuilds[0]?.index ?? -1);
  }
  const buildLine = buildIndex >= 0 ? lines[buildIndex].trim() : null;
  const binaryName = /--bin[=\s]+([A-Za-z0-9_.-]+)/i.exec(buildLine || '')?.[1]
    || /--bin[=\s]+([A-Za-z0-9_.-]+)/i.exec(lines.slice(Math.max(0, buildIndex - 3), buildIndex + 4).join(' '))?.[1]
    || /-p[=\s]+([A-Za-z0-9_.-]+)/i.exec(buildLine || '')?.[1]
    || null;
  let copyIndex = lines.findIndex((line) => /copy-item/i.test(line) && binaryName && line.includes(binaryName));
  if (copyIndex < 0) copyIndex = lines.findIndex((line) => /copy-item/i.test(line) && /(?:target[\\/](?:release|debug)|targetDir)/i.test(line) && workspacePath && line.includes(workspacePath));
  if (copyIndex < 0) copyIndex = lines.findIndex((line) => /copy-item/i.test(line) && /target[\\/](?:release|debug)/i.test(line));
  const copyLine = copyIndex >= 0 ? lines[copyIndex].trim() : null;
  let previousBuildIndex = -1;
  for (let index = buildIndex - 1; index >= 0; index -= 1) {
    if (/(?:cargo|dotnet|npm|go|make|msbuild)\s+(?:build|publish)/i.test(lines[index])) { previousBuildIndex = index; break; }
  }
  const buildWindowStart = Math.max(0, previousBuildIndex + 1, buildIndex - 8);
  const buildWindow = buildIndex >= 0 ? lines.slice(buildWindowStart, buildIndex + 2).join('\n') : '';
  const buildUsesFlags = Boolean(buildLine && (/@(?:[A-Za-z0-9_-]*flags)\b|--locked|--offline/i.test(buildWindow)));
  const buildHasLocked = Boolean(buildLine && /--locked/i.test(buildWindow));
  const buildHasOffline = Boolean(buildLine && /--offline/i.test(buildWindow));
  const buildHasTargetDir = Boolean(buildLine && /--target-dir/i.test(buildWindow));
  const copyHardcodedTarget = Boolean(copyLine && (
    (workspacePath && copyLine.includes(workspacePath) && /target[\\/](?:release|debug)/i.test(copyLine))
    || /(?:^|[\\/])target[\\/](?:release|debug)[\\/]/i.test(copyLine)
    || (/Join-Path\s+\$root/i.test(copyLine) && /target[\\/](?:release|debug)/i.test(copyLine))
  ) && !/--target-dir|\$targetDir/i.test(copyLine));
  return {
    lineCount: lines.length,
    manifestPath: manifestNeedle,
    binaryName,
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
  if (!repo?.htmlUrl) return null;
  const ref = revision || repo.defaultBranch || 'main';
  const encoded = String(path).split('/').map(encodeURIComponent).join('/');
  return `${repo.htmlUrl}/blob/${ref}/${encoded}${lineNumber ? `#L${lineNumber}` : ''}`;
}

function detectLicenseTokens(text) {
  const matches = [...String(text || '').matchAll(/\b(?:[A-Z][A-Za-z0-9]*(?:[.-][A-Za-z0-9]+)*-[0-9]+(?:\.[0-9]+)*|MIT|ISC|Unlicense|Zlib)\b/g)]
    .map((match) => match[0]);
  return [...new Set(matches)].filter((token) => token !== 'UTF-8' && token !== 'SHA-256' && token !== 'SHA-1');
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function configuredHumanRoleKeys(config) {
  const keys = (config?.roles || []).filter((role) => role.kind === 'human').map((role) => role.key);
  return keys.length ? keys : [];
}

function configuredSharedLogins(config) {
  const logins = new Set();
  for (const role of config?.roles || []) {
    if (role.sharedLogin !== true) continue;
    for (const login of role.githubLogins || []) logins.add(login);
  }
  return [...logins];
}

function workspaceMeta(config, documents = [], revision = null) {
  const configured = configuredWorkspaces(config);
  const rootManifest = convention(config, 'workspaceManifestPath', 'Cargo.toml');
  const rootAbout = convention(config, 'workspaceAboutPath', 'about.toml');
  const scriptPath = convention(config, 'packageScriptPath', 'scripts/package.ps1');
  let workspace = configured[0] || null;
  if (!workspace) {
    const nested = (documents || []).find((doc) => /(?:^|\/)[^/]+\/Cargo\.toml$/.test(doc.path || '') && /^\s*\[workspace\]/m.test(doc.content || ''));
    if (nested) {
      const dir = nested.path.replace(/\/Cargo\.toml$/, '');
      workspace = { path: dir, manifestPath: nested.path, aboutPath: `${dir}/about.toml`, packageName: dir.split('/').filter(Boolean).at(-1) };
    }
  }
  const workspacePath = workspace?.path || null;
  const manifestPath = workspace?.manifestPath || null;
  const aboutPath = workspace?.aboutPath || null;
  const leaf = workspacePath ? (workspacePath.split('/').filter(Boolean).at(-1) || workspacePath) : 'workspace';
  const label = workspace?.packageName || leaf;
  return { rootManifest, rootAbout, scriptPath, workspacePath, manifestPath, aboutPath, leaf, label };
}

function parseRespinUpdates(comments, config = null) {
  const releaseVersionPattern = '\\b\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?\\b';
  const updates = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    if (!/(?:candidate respin|Integration update[^\n]*respin|Respin composition|Composition since)/i.test(body)) continue;
    if (!/(?:respin composition|composition since|responding to the verification findings|Fixed the lockfile defect|Fixed the packaging defect|Licensing finding)/i.test(body)) continue;
    if (/^\s*Claiming\b/i.test(body.slice(0, 300))) continue;
    if (/Candidate commit:\*{0,2}/i.test(body) && /^#{1,4}\s*[\w.-]+\s+integration candidate/im.test(body)) continue;
    const head = /head\s+`?([0-9a-f]{7,40})`?/i.exec(body)?.[1] || null;
    const branch = /branch\s+`([^`]+)`/i.exec(body)?.[1] || null;
    const mergeCommits = [];
    for (const match of body.matchAll(/merge commits?\s+`?([0-9a-f]{7,40})`?/gi)) mergeCommits.push(match[1]);
    const included = [];
    for (const match of body.matchAll(/(?:\*\*)?Included(?:\*\*)?\s+`?(task\/[A-Za-z0-9._/-]+)`?\s*@\s*`?([0-9a-f]{7,40})`?(?:\s*\(contains[^)]*?`?([0-9a-f]{7,40})`?\))?/gi)) {
      included.push({ branch: match[1], revision: match[2], containsRevision: match[3] || null });
    }
    const lockfileFixed = new RegExp(`fixed the lockfile defect|refreshed? to\\s+v?\\d+\\.\\d+\\.\\d+|cargo check --locked[^\\n]{0,120}exit\\s*0`, 'i').test(body);
    const packagingFixed = /fixed the packaging defect|dedicated\s+`?--target-dir`?|copies?\s+only from that exact output|build now passes/i.test(body);
    const licensingBlock = /Licensing finding[^\n]*\n([\s\S]*?)(?=\n### |$)/i.exec(body)?.[1] || null;
    const detectedLicenses = detectLicenseTokens(licensingBlock || '');
    const licensing = licensingBlock ? {
      policyDecisionRequired: /policy decision|has not decided|notice coverage is incomplete|outside the project.?s accepted-license/i.test(licensingBlock),
      summary: truncate(stripMarkdown(licensingBlock), 900),
      crates: [...new Set([...licensingBlock.matchAll(/`([a-z0-9_-]+ \d+\.\d+\.\d+)`/gi)].map((match) => match[1]))],
      licenses: detectedLicenses,
      licenseAttention: detectedLicenses.length > 0,
      independentWorkspace: /(?:independent|separate)\s+[^\n]{0,40}workspace/i.test(licensingBlock),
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

// Bind recorded owner decisions to the exact originating comment and authority
// class. An unrelated verification report or agent recognition must never
// become the primary citation for an owner decision merely because it repeats
// a license token or the word "approved".
export function extractLicensingApprovalProvenance(comments = [], config = null) {
  const directlyRecorded = [];
  const relayed = [];
  const recognition = [];
  const recommendations = [];
  const sharedLogins = configuredSharedLogins(config);
  const approvalVerb = /\b(?:approved|approval|accepted|acceptance|reconfirmed|reconfirmation|confirmed)\b/i;
  const negated = /\b(?:not\s+(?:yet\s+)?approved|no\s+(?:policy\s+)?approval|has\s+not\s+decided|policy\s+decision\s+(?:remains|pending)|if\s+approved|recommend(?:s|ed|ation)?|propose(?:s|d)?|should\s+(?:approve|accept)|needs?\s+(?:owner\s+)?approval|pending\s+(?:owner\s+)?approval)\b/i;
  const recognitionWording = /(?:owner\s+approval\s+is\s+recorded|approval\s+is\s+recorded\s+as\s+release\s+evidence|response\s+to\s+the\s+owner[^\n]{0,80}decision|policy\s+blocker\s+is\s+no\s+longer\s+blocked\s+on\s+an\s+owner\s+decision|acknowledg(?:e|es|ed|ement|ing)[^\n]{0,120}(?:owner|approval|decision))/i;
  const directWording = /\b(?:confirming\s+directly\s+as\s+owner|directly\s+as\s+owner|as\s+owner[^.\n]{0,40}\b(?:approve|accept|confirm|reconfirm)|i\s+(?:approve|accept|confirm|reconfirm)|not\s+agent[- ]relayed|owner\s+decisions?\s*\([^)]*(?:directly|direct|not\s+agent[- ]relayed))\b/i;
  const relayWording = /\b(?:owner\s+decision\s+received|owner\s+approval\s+is\s+recorded|owner\s+(?:has\s+)?(?:approved|accepted|confirmed)|confirmed\s+acceptance|approved\s+by\s+(?:the\s+)?owner)\b/i;
  const licenseContext = /\b(?:licen[cs]e[sd]?|licensing|notices?|third[- ]party|spdx|bsl|boost\s+software|mit\b|isc\b|unlicense|zlib)\b/i;
  const strictLicenseTokens = text => detectLicenseTokens(text).filter(token => /-\d+\.\d+(?:\.\d+)?$/.test(token) || /^(?:MIT|ISC|Unlicense|Zlib)$/i.test(token));
  for (const comment of comments) {
    const bodyRaw = String(comment.body || '');
    const body = normalizeText(bodyRaw);
    const licenses = strictLicenseTokens(bodyRaw);
    if (!licenses.length && !licenseContext.test(body)) continue;
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    const authorLogin = comment.authorLogin || null;
    const sharedAccount = sharedLogins.includes(String(authorLogin || ''));
    const lines = bodyRaw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const heading = lines.slice(0, 4).join('\n');
    const ownerDecisionHeading = /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*)?\s*(?:Owner\s+decisions?|Owner\s+decision\s+received|Decision|Owner\s+directive)\b/i.test(heading);
    const reportHeading = /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*)?\s*[^\n]{0,100}\b(?:verification|gate|assessment|audit|report|readiness|respin)\b/i.test(heading) && !ownerDecisionHeading;
    const isRecognition = recognitionWording.test(body) && !ownerDecisionHeading;
    const approvalLineRegex = /(?:owner\s+(?:decision|approval)|confirming\s+directly\s+as\s+owner|approved\s+by\s+(?:the\s+)?owner|owner\s+(?:has\s+)?(?:approved|accepted|confirmed|reconfirmed))/i;
    const approvalSegments = lines.filter(line => {
      if (!approvalVerb.test(line)) return false;
      const lineLicenses = strictLicenseTokens(line);
      const hasLicenseContext = lineLicenses.length > 0 || licenseContext.test(line);
      if (!hasLicenseContext) return false;
      if (negated.test(line)) return false;
      if (isRecognition && !directWording.test(line)) return false;
      if (reportHeading && !directWording.test(line)) return false;
      if (!approvalLineRegex.test(line)) return false;
      // Require an actual approval statement with license context, not merely a task/version identifier or verification summary.
      return /(?:owner\s+(?:decision|approval)|approved|accepted|confirm(?:ed|ing)?|reconfirm(?:ed|ing)?|directly\s+as\s+owner)/i.test(line);
    });
    if (approvalSegments.length && (ownerDecisionHeading || directWording.test(body) || relayWording.test(body) || !isRecognition)) {
      const direct = directWording.test(body) && !/\b(?:owner\s+decision\s+received|response\s+to\s+the\s+owner)\b/i.test(heading);
      const record = {
        id: `recorded-owner-approval:comment:${commentId}`, commentId, sourceUrl: comment.htmlUrl || null,
        authorLogin, roleKey: comment.roleKey || null, attributionConfidence: comment.attribution?.confidence || null,
        recordedAt: comment.createdAt || null, sharedGitHubLogin: sharedAccount,
        licenses: [...new Set([...licenses, ...strictLicenseTokens(approvalSegments.join(' '))])],
        authority: direct ? 'recorded_owner_approval_direct' : 'recorded_owner_approval_relayed',
        authenticatedOwnerAuthorization: false,
        independentlyAuthenticatedOwnerAuthorization: {granted: false, status: 'not_independently_authenticated', note: 'A GitHub comment cannot independently authenticate that the human owner authored it, including on a shared account.'},
        provenance: direct ? 'direct_owner_decision_record' : 'relayed_third_person_record',
        commentKind: direct ? 'direct_owner_decision_record' : 'relayed_owner_decision_record',
        originatingEvidence: {commentId, sourceUrl: comment.htmlUrl || null, authorLogin, sharedGitHubLogin: sharedAccount, roleKey: comment.roleKey || null, attributionConfidence: comment.attribution?.confidence || null, recordedAt: comment.createdAt || null, excerpt: truncate(approvalSegments.join(' '), 700)},
        approvalExcerpt: truncate(approvalSegments.join(' '), 900),
        provenanceUncertainty: `Recorded in GitHub comment ${commentId} by @${authorLogin || 'unknown'}${sharedAccount ? ' via a shared account used by both the human owner and agents' : ''}${comment.roleKey ? ` (role attribution: ${comment.roleKey}, confidence ${comment.attribution?.confidence || 'unknown'})` : ''}. RizzForge cannot independently authenticate that the human owner authored the comment.${direct ? ' The comment records a direct owner decision statement, but this remains recorded GitHub evidence, not authenticated owner authority.' : ' The approval is a relayed/third-person record, not a direct authenticated owner instruction.'}`,
        note: truncate(stripMarkdown(approvalSegments.join(' ')), 900),
      };
      (direct ? directlyRecorded : relayed).push(record);
      continue;
    }
    if (isRecognition || /(?:owner\s+approval\s+is\s+recorded|response\s+to\s+the\s+owner|no\s+longer\s+blocked\s+on\s+an\s+owner\s+decision)/i.test(body)) {
      recognition.push({
        id: `approval-recognition:comment:${commentId}`, commentId, sourceUrl: comment.htmlUrl || null,
        authorLogin, roleKey: comment.roleKey || null, attributionConfidence: comment.attribution?.confidence || null,
        occurredAt: comment.createdAt || null, licenses,
        kind: 'agent_or_third_party_recognition', note: truncate(stripMarkdown(body), 600),
        authority: 'recognition_of_recorded_approval_not_owner_authorization',
      });
    } else if (/\b(?:recommend|propose|suggest|should|request(?:s|ed)?|need(?:s|ed)?)\b/i.test(body)) {
      recommendations.push({
        id: `licensing-recommendation:comment:${commentId}`, commentId, sourceUrl: comment.htmlUrl || null,
        authorLogin, roleKey: comment.roleKey || null, occurredAt: comment.createdAt || null, licenses,
        kind: 'recommendation_or_request_not_approval', note: truncate(stripMarkdown(body), 500),
      });
    }
  }
  directlyRecorded.sort((a, b) => timeMs(b.recordedAt) - timeMs(a.recordedAt));
  relayed.sort((a, b) => timeMs(b.recordedAt) - timeMs(a.recordedAt));
  recognition.sort((a, b) => timeMs(b.occurredAt) - timeMs(a.occurredAt));
  const recorded = [...directlyRecorded, ...relayed].sort((a, b) => timeMs(b.recordedAt) - timeMs(a.recordedAt));
  const primary = directlyRecorded[0] || relayed[0] || null;
  return {
    recordedOwnerApproval: primary, recordedApprovals: recorded,
    directlyRecordedOwnerDecisions: directlyRecorded, relayedOwnerDecisions: relayed,
    releaseEngineeringRecognition: recognition[0] || null, recognition, recommendations,
    independentlyAuthenticatedOwnerAuthorization: {granted: false, status: 'not_independently_authenticated', note: 'No independently authenticated owner authorization is established from observed GitHub evidence.'},
    decisionEvidenceSeparation: {
      directRecorded: directlyRecorded.map(r => r.commentId),
      agentRelayed: relayed.map(r => r.commentId),
      recognition: recognition.map(r => r.commentId),
      recommendations: recommendations.map(r => r.commentId),
      primarySource: primary ? {commentId: primary.commentId, provenance: primary.provenance, sourceUrl: primary.sourceUrl} : null,
      rule: 'Owner decisions bind to their originating decision comment; verification reports and agent recognition are separate evidence classes and never become the primary owner-decision citation.',
    },
  };
}

function stageClaim(comments, approvalMs, patterns, exclude) {
  for (const comment of comments.slice().sort((a, b) => timeMs(b.createdAt) - timeMs(a.createdAt))) {
    if (timeMs(comment.createdAt) <= approvalMs) continue;
    const body = normalizeText(comment.body);
    if (!/license|notices?|about\.toml/i.test(body)) continue;
    if (exclude.test(body)) continue;
    if (patterns.some((pattern) => pattern.test(body))) {
      const id = String(comment.commentKey || '').split(':').at(-1);
      return { sourceUrl: comment.htmlUrl || null, commentId: id, roleKey: comment.roleKey || null, occurredAt: comment.createdAt || null, note: truncate(stripMarkdown(body), 360) };
    }
  }
  return null;
}

function validateLicensingStages({ comments = [], documents = [], repo, approvalRecorded = null, recognition = null, config = null, meta = null }) {
  const info = meta || workspaceMeta(config, documents);
  const approvalMs = timeMs(approvalRecorded?.recordedAt || 0);
  const approvalLicenses = [...new Set([...(approvalRecorded?.licenses || []), ...(recognition?.licenses || [])])];
  const aboutDoc = latestDoc(documents, info.aboutPath);
  const accepted = parseAboutAccepted(aboutDoc?.content);
  const watchedLicenses = approvalLicenses.length ? approvalLicenses : detectLicenseTokens((documents || []).map((doc) => doc.content || '').filter((content) => /license/i.test(content)).join('\n')).slice(0, 4);
  const configObserved = watchedLicenses.length ? accepted.some((license) => watchedLicenses.some((watched) => String(license).toLowerCase() === watched.toLowerCase())) : false;
  const licensePattern = watchedLicenses.length ? watchedLicenses.map(escapeRegExp).join('|') : 'license';
  const aboutPathPattern = escapeRegExp(info.aboutPath);
  const workspaceLabel = info.label || info.leaf || 'independent workspace';
  const configClaim = stageClaim(comments, approvalMs,
    [new RegExp(`${aboutPathPattern}[^\\n]{0,100}(?:updated|adds?|accepts?|includes?)[^\\n]{0,40}(?:${licensePattern}|license)`, 'i'),
     new RegExp(`(?:updated|configured|implemented|added)[^\\n]{0,80}(?:${licensePattern})[^\\n]{0,80}(?:license policy|about\\.toml|accepted-license)`, 'i'),
     new RegExp(`license policy (?:configuration )?(?:updated|implemented)[^\\n]{0,80}(?:${licensePattern})`, 'i')],
    /implementing|remains? open|pending|must|needs? to|not yet/i);
  const workspaceTokens = [info.leaf, info.label, info.workspacePath].filter(Boolean).map(escapeRegExp);
  const workspacePattern = workspaceTokens.length ? workspaceTokens.join('|') : 'workspace';
  const noticeDocs = (documents || []).filter((doc) => doc.path && new RegExp(workspacePattern, 'i').test(doc.path) && /notice|third[-_ ]party|license/i.test(doc.path) && !/Cargo\.toml|Cargo\.lock|about\.toml/i.test(doc.path));
  const noticeClaim = stageClaim(comments, approvalMs,
    [new RegExp(`(?:${workspacePattern}|workspace)[^\\n]{0,100}(?:notices?)[^\\n]{0,100}(?:generated|produced|added|integrated|contain|include)`, 'i'),
     /(?:generated|created|added)[^\n]{0,80}(?:third-party|third party|dependency|workspace)[^\n]{0,80}notices?/i],
    /remains? open|pending|must|needs? to|not yet|blocker/i);
  const packageClaim = stageClaim(comments, approvalMs,
    [/packaged[^\n]{0,100}notices?[^\n]{0,100}(?:verified|confirmed|contain|include|present)|extracted package[^\n]{0,120}notices?[^\n]{0,80}(?:verified|confirmed|present|contain)/i],
    /remains? open|pending|must|needs? to|not yet|blocker/i);
  const configurationImplemented = {
    status: configObserved ? 'observed' : configClaim ? 'claimed' : 'not_observed',
    verified: configObserved, claimed: Boolean(configClaim),
    watchedLicenses,
    evidence: aboutDoc ? { path: info.aboutPath, ref: aboutDoc.ref || null, refSha: aboutDoc.refSha || null, acceptedLicenses: accepted, url: blobUrl(repo, aboutDoc.refSha || aboutDoc.ref, info.aboutPath) } : null,
    claim: configClaim,
    missingEvidence: configObserved ? null : `No observed ${info.aboutPath} accepting the required license(s)${watchedLicenses.length ? ` (${watchedLicenses.join(', ')})` : ''} at a resolved ref.`,
  };
  const noticesGenerated = {
    status: noticeDocs.length ? 'observed' : noticeClaim ? 'claimed' : 'not_observed',
    verified: noticeDocs.length > 0, claimed: Boolean(noticeClaim),
    evidence: noticeDocs.slice(0, 4).map((doc) => ({ path: doc.path, ref: doc.ref || null, refSha: doc.refSha || null, url: doc.url || blobUrl(repo, doc.refSha || doc.ref, doc.path) })),
    claim: noticeClaim,
    missingEvidence: noticeDocs.length ? null : `No generated ${workspaceLabel} notice/license artifact observed yet.`,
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
      note: 'No independently authenticated owner authorization is observed. GitHub comments, including relayed “Owner decision received” comments via shared accounts, are recorded evidence only and are not elevated to authenticated owner authority.',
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

function validatePackagingReview(review, docs, respinUpdates, policyDecisions, repo, comments = [], approvalProvenance = {}, config = null) {
  const info = workspaceMeta(config, docs, review.reviewedRevision);
  const revision = review.reviewedRevision;
  const packageDoc = findDocAt(docs, info.scriptPath, revision) || (docs || []).filter((doc) => /package\.(?:ps1|sh|bat)$/i.test(doc.path || '')).find((doc) => doc.ref === revision || doc.refSha === revision) || null;
  const packageAnalysis = packageDoc ? analyzePackageScript(packageDoc.content, config) : null;

  const rootCargoDoc = findDocAt(docs, info.rootManifest, revision);
  const workspaceCargoDoc = findDocAt(docs, info.manifestPath, revision);
  const rootAboutDoc = findDocAt(docs, info.rootAbout, revision);
  const workspaceAboutDoc = findDocAt(docs, info.aboutPath, revision);
  const rootMembers = parseWorkspaceMembers(rootCargoDoc?.content);
  const workspaceIsIndependent = Boolean(workspaceCargoDoc && /^\s*\[workspace\]/m.test(workspaceCargoDoc.content));
  const rootIncludesWorkspace = rootMembers.includes(info.workspacePath);
  const dependencyName = info.leaf;
  const workspacePinnedGit = workspaceCargoDoc ? new RegExp(`${escapeRegExp(dependencyName)}\\s*=\\s*\\{[^}]*git\\s*=\\s*"https:\\/\\/github\\.com\\/[^"]+"`, 'i').test(workspaceCargoDoc.content) : null;
  const acceptedLicenses = parseAboutAccepted(rootAboutDoc?.content);
  const workspaceAboutPresent = Boolean(workspaceAboutDoc);
  const approvalLicenses = [...new Set([...(approvalProvenance.recordedApproval?.licenses || approvalProvenance.recordedOwnerApproval?.licenses || []), ...(respinUpdates.find((item) => item.licensing)?.licensing?.licenses || [])])];
  const workspaceAccepted = parseAboutAccepted(workspaceAboutDoc?.content);
  const workspaceAboutAcceptsAttention = workspaceAboutPresent && (approvalLicenses.length ? approvalLicenses.some((license) => workspaceAccepted.some((accepted) => String(accepted).toLowerCase() === String(license).toLowerCase())) : workspaceAccepted.length > 0);
  const independentWorkspace = workspaceCargoDoc ? (workspaceIsIndependent && !rootIncludesWorkspace) : null;
  const rootAboutCoversWorkspace = rootAboutDoc && rootCargoDoc && workspaceCargoDoc ? !(independentWorkspace === true) : null;
  // Backwards-compatible field aliases for existing dashboard consumers.
  const runeIsWorkspace = workspaceIsIndependent;
  const rootIncludesRune = rootIncludesWorkspace;
  const runePinnedGit = workspacePinnedGit;
  const runeAboutPresent = workspaceAboutPresent;
  const runeAboutAcceptsBsl = workspaceAboutAcceptsAttention;
  const independentRuneWorkspace = independentWorkspace;
  const rootAboutCoversRune = rootAboutCoversWorkspace;

  const evidence = [];
  if (packageDoc) {
    evidence.push({
      label: `${info.scriptPath} at ${revision} (build line ${packageAnalysis.buildLineNumber ?? '?'}, copy line ${packageAnalysis.copyLineNumber ?? '?'})`,
      url: blobUrl(repo, revision, info.scriptPath, packageAnalysis.buildLineNumber),
      path: info.scriptPath, excerpt: packageAnalysis.buildLine || packageAnalysis.copyLine,
    });
  }
  if (rootCargoDoc) evidence.push({ label: `Root ${info.rootManifest} workspace members at ${revision}`, url: blobUrl(repo, revision, info.rootManifest), path: info.rootManifest, excerpt: `members include ${info.workspacePath}: ${rootIncludesWorkspace}` });
  if (workspaceCargoDoc) evidence.push({ label: `Independent ${info.leaf} workspace ${info.manifestPath} at ${revision}`, url: blobUrl(repo, revision, info.manifestPath), path: info.manifestPath, excerpt: `workspace: ${workspaceIsIndependent}; pinned git dependency: ${workspacePinnedGit}` });
  if (rootAboutDoc) evidence.push({ label: `Root ${info.rootAbout} accepted licenses at ${revision}`, url: blobUrl(repo, revision, info.rootAbout), path: info.rootAbout, excerpt: acceptedLicenses.join(', ') });
  if (workspaceAboutDoc) evidence.push({ label: `${info.leaf} workspace ${info.aboutPath} at ${revision}`, url: blobUrl(repo, revision, info.aboutPath), path: info.aboutPath, excerpt: workspaceAboutDoc.content.slice(0, 160) });

  const studioClaim = review.claims.studioTargetDir;
  const noticesClaim = review.claims.runeNotices;
  const studioValidated = Boolean(packageAnalysis);
  const studioConfirmed = studioValidated ? Boolean(packageAnalysis.staleTargetRisk) : null;
  const noticesValidated = Boolean(rootCargoDoc && workspaceCargoDoc && rootAboutDoc);
  const noticesGapConfirmed = noticesValidated ? Boolean(independentWorkspace && (!workspaceAboutPresent || !rootAboutCoversWorkspace)) : null;

  // Later respin or branch-head source validation for the packaging fix.
  const respin = [...respinUpdates]
    .filter((update) => Date.parse(update.reportedAt || 0) > Date.parse(review.reviewedAt || 0))
    .filter((update) => update.packagingFixed || update.lockfileFixed || update.licensing)
    .sort((a, b) => String(b.reportedAt || '').localeCompare(String(a.reportedAt || '')))[0] || null;
  const latestScriptDoc = latestDoc(docs, info.scriptPath);
  const latestScriptAnalysis = latestScriptDoc && latestScriptDoc !== packageDoc ? analyzePackageScript(latestScriptDoc.content, config) : null;
  const fixedScriptRevision = latestScriptAnalysis?.studioFlagsAndDedicatedTarget ? (latestScriptDoc.refSha || latestScriptDoc.ref || null) : null;
  const licensing = respin?.licensing || null;
  const attentionLicenses = [...new Set([...(licensing?.licenses || []), ...(approvalProvenance.recordedOwnerApproval?.licenses || []), ...(approvalProvenance.releaseEngineeringRecognition?.licenses || [])])];
  const reviewTime = Date.parse(review.reviewedAt || 0);
  const policyDecision = [...(policyDecisions || [])]
    .filter((decision) => Date.parse(decision.occurredAt || 0) > reviewTime)
    .sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')))[0] || null;
  const policyAccepted = policyDecision?.status === 'accepted';
  const noticesVerified = Boolean(policyDecision?.noticesVerified);
  const recordedOwnerApproval = approvalProvenance.recordedOwnerApproval || null;
  const releaseEngineeringRecognition = approvalProvenance.releaseEngineeringRecognition || null;
  const licensingStages = validateLicensingStages({ comments, documents: docs, repo, approvalRecorded: recordedOwnerApproval, recognition: releaseEngineeringRecognition, config, meta: { ...info, aboutPath: info.aboutPath } });
  const effectiveApprovalRecorded = Boolean(recordedOwnerApproval);
  const noticesResolvedByPolicy = Boolean(licensingStages.complete);
  const ownerDecisionPending = Boolean(noticesGapConfirmed && !effectiveApprovalRecorded && !policyAccepted && (licensing?.policyDecisionRequired || licensing?.licenseAttention || attentionLicenses.length > 0));
  const implementationPending = Boolean(noticesGapConfirmed && !noticesResolvedByPolicy);
  const studioFixedInSource = Boolean(fixedScriptRevision);
  const studioFixedReported = Boolean(respin?.packagingFixed);

  return {
    validationStatus: studioValidated && noticesValidated ? 'validated' : (studioValidated || noticesValidated ? 'partially_validated' : 'unvalidated'),
    studioClaim: {
      claim: studioClaim, validated: studioValidated, confirmed: studioConfirmed,
      analysis: packageAnalysis, evidenceUrl: packageDoc ? blobUrl(repo, revision, info.scriptPath, packageAnalysis.buildLineNumber) : null,
      copyEvidenceUrl: packageDoc ? blobUrl(repo, revision, info.scriptPath, packageAnalysis.copyLineNumber) : null,
      fixReportedAt: respin?.reportedAt || null, fixReportedSourceUrl: respin?.packagingFixed ? respin.sourceUrl : null,
      fixedInSourceRevision: fixedScriptRevision, fixedInSourceRef: latestScriptDoc?.ref || null,
      fixedInSourceEvidenceUrl: fixedScriptRevision ? blobUrl(repo, latestScriptDoc.refSha || fixedScriptRevision, info.scriptPath, latestScriptAnalysis.buildLineNumber) : null,
      status: studioConfirmed && !studioFixedInSource && !studioFixedReported ? 'confirmed_defect'
        : studioConfirmed && !studioFixedInSource && studioFixedReported ? 'respin_fix_reported_source_unverified'
        : studioConfirmed && studioFixedInSource ? 'source_fixed_pending_declared_candidate'
        : studioConfirmed === false ? 'not_confirmed' : 'unvalidated',
    },
    noticesClaim: {
      claim: noticesClaim, validated: noticesValidated, gapConfirmed: noticesGapConfirmed,
      independentWorkspace, independentRuneWorkspace, runeIsWorkspace, rootIncludesRune, runePinnedGit,
      acceptedLicenses, workspaceAboutPresent: workspaceAboutPresent, workspaceAboutAcceptsAttention, workspaceAbout: { path: info.aboutPath, manifestPath: info.manifestPath, workspacePath: info.workspacePath, label: info.label },
      runeAboutPresent, runeAboutAcceptsBsl, rootAboutCoversRune,
      licensing, policyDecision, policyAccepted, noticesVerified,
      recordedOwnerApproval, recordedApprovals: approvalProvenance.recordedApprovals || [],
      directlyRecordedOwnerDecisions: approvalProvenance.directlyRecordedOwnerDecisions || [],
      relayedOwnerDecisions: approvalProvenance.relayedOwnerDecisions || [],
      approvalRecognition: approvalProvenance.recognition || [],
      approvalRecommendations: approvalProvenance.recommendations || [],
      decisionEvidenceSeparation: approvalProvenance.decisionEvidenceSeparation || null,
      releaseEngineeringRecognition, licensingStages,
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
  const info = workspaceMeta(config, documents);
  const respinUpdates = parseRespinUpdates(comments, config);
  const approvalProvenance = extractLicensingApprovalProvenance(comments, config);
  const humanRoleKeys = configuredHumanRoleKeys(config);
  const policyDecisions = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    const licenses = detectLicenseTokens(body);
    if (!licenses.length && !/license policy/i.test(body)) continue;
    // Only a configured human owner role can make a licensing-policy decision.
    // Agent inventories/recommendations must never be parsed as owner approval.
    if (!humanRoleKeys.includes(comment.roleKey)) continue;
    if (/(?:has not decided|not decided|remains with|policy not changed|outside the project.?s accepted-license|needs a policy decision|policy decision remains|recommend(?:s|ed|ation)?\b|no policy approval|not (?:yet )?(?:approved|accepted)|awaiting (?:the )?owner|blocked on (?:the )?owner|if approved|has not decided this|not decided this)/i.test(body)) continue;
    const explicitDecision = /(?:^|\n)\s*(?:#{1,4}\s*)?(?:\*\*)?(?:Decision|Owner decision|Policy decision)\s*:\s*(?:accept|approve|allow)/i.test(body)
      || /\bowner\s+(?:accepts|approved|decided to accept|decision\s*:\s*accept)\b/i.test(body)
      || /\bpolicy\s+(?:is\s+)?updated\b[^\n.]{0,120}(?:license|license token)/i.test(body)
      || licenses.some((license) => new RegExp(`\\baccept(?:s|ed)?\\s+${escapeRegExp(license)}\\s+for\\b`, 'i').test(body));
    if (!explicitDecision) continue;
    if (!/polic|licen[cs]e|notice|about\.toml/i.test(body)) continue;
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    const excluded = licenses.some((license) => new RegExp(`(?:exclude|remove|defer|reject)[^\\n.]{0,60}${escapeRegExp(license)}|${escapeRegExp(license)}[^\\n.]{0,60}(?:excluded|rejected|deferred)`, 'i').test(body));
    const noticesVerified = /(?:separate\s+)?(?:[A-Za-z0-9_-]+\s+)?notices?[^\n.]{0,80}\b(?:verified|confirmed|generated)\b|\bnotices?\b[^\n.]{0,80}\b(?:verified|confirmed|generated)\b/i.test(body);
    policyDecisions.push({
      id: `policy-decision:comment:${commentId}`, commentId, licenses,
      status: excluded ? 'rejected_or_deferred' : 'accepted',
      noticesVerified,
      occurredAt: comment.createdAt, roleKey: comment.roleKey || null, sourceUrl: comment.htmlUrl || null,
      note: truncate(stripMarkdown(body), 600),
    });
  }
  const licensingReviews = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    const licenses = detectLicenseTokens(body);
    if (!licenses.length || !/(?:license|SPDX|notice)/i.test(body) || !/(?:crate|dependency|package|checksum|version|workspace)/i.test(body)) continue;
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    licensingReviews.push({
      id: `licensing-review:comment:${commentId}`, commentId, licenses,
      crates: [...new Set([...body.matchAll(/`?([a-z0-9_-]+ \d+\.\d+\.\d+)`?/gi)].map((match) => match[1]))],
      occurredAt: comment.createdAt, roleKey: comment.roleKey || null, sourceUrl: comment.htmlUrl || null,
      identityVerified: /checksum|SPDX|byte-identical|LICENSE/i.test(body),
      recommendation: /recommend[^\n.]{0,40}approv/i.test(body),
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
    const studioTargetDir = /(?:package script|package\.ps1|cargo build|Copy-Item|target directory)/i.test(body) && /(?:hard-coded|CARGO_TARGET_DIR|@flags|explicit target|stale)/i.test(body);
    const runeNotices = /cargo about|dependency notice|notice coverage|independent .*workspace|third-party notices/i.test(body);
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    const review = {
      id: `packaging-review:comment:${commentId}`,
      commentId, reviewedRevision, reviewedRawRevision: rawRevision,
      title: firstLine(body, 240),
      claims: {
        studioTargetDir: studioTargetDir ? {
          summary: `Static review raised a packaging target-directory / stale-output risk in ${info.scriptPath} for ${info.leaf}.`,
          recommendation: 'Use locked/offline/target flags with a dedicated target directory and copy from that exact output.',
          raw: truncate(stripMarkdown(body), 900),
        } : null,
        runeNotices: runeNotices ? {
          summary: `Notice coverage for the independent ${info.leaf} workspace (${info.workspacePath}) requires confirmation for the packaged binary.`,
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
    review.validation = validatePackagingReview(review, documents, respinUpdates, policyDecisions, repository, comments, approvalProvenance, config);
    review.validation.licensingReviews = licensingReviews.filter((item) => Date.parse(item.occurredAt || 0) >= Date.parse(review.reviewedAt || 0));
    const matchingRespin = respinUpdates.filter((item) => Date.parse(item.reportedAt || 0) >= Date.parse(review.reviewedAt || 0)).sort((a, b) => String(b.reportedAt || '').localeCompare(String(a.reportedAt || '')))[0] || null;
    review.respin = matchingRespin ? {
      commentId: matchingRespin.commentId, reportedAt: matchingRespin.reportedAt, sourceUrl: matchingRespin.sourceUrl,
      head: matchingRespin.head, branch: matchingRespin.branch, packagingFixed: matchingRespin.packagingFixed,
      lockfileFixed: matchingRespin.lockfileFixed, licensing: matchingRespin.licensing, exactPinPending: matchingRespin.exactPinPending,
    } : null;
    packagingReviews.push(review);
  }
  return { packagingReviews, respinUpdates, policyDecisions, licensingReviews, licensingApprovalProvenance: approvalProvenance };
}
