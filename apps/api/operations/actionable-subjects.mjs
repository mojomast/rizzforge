// Deterministic extraction of actionable operational subjects from observed
// comments. Generic patterns only: no repository names, commit hashes, comment
// IDs or historical answers are embedded here. The output is advisory evidence
// for event delivery, completeness and compact coordination responses.

const HEX = /\b[0-9a-f]{7,40}\b/gi;
const FULL_HASH = /\b[0-9a-f]{64}\b/gi;
const BRANCH_TOKEN = /\b(?:task|plan|feat|fix|docs|preview|devin|release|integration)\/[A-Za-z0-9_.\-/]+/gi;
const norm = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const unique = values => [...new Set(values.filter(Boolean))];
const roleNamePattern = role => norm(role?.name || '').replace(/\s+agent$/i, '').toLowerCase();
const roleKeyPattern = role => String(role?.key || '').replace(/[-_]+/g, ' ').toLowerCase();

export function rolesMentioned(config, text) {
  const value = String(text || '').toLowerCase();
  const out = [];
  for (const role of config?.roles || []) {
    if (role.kind === 'human' || role.kind === 'advisory') continue;
    const phrases = unique([roleNamePattern(role), roleKeyPattern(role), ...(role.aliases || []).map(a => norm(a).toLowerCase())]).filter(p => p.length >= 5);
    if (phrases.some(phrase => value.includes(phrase))) out.push(role.key);
  }
  return out;
}

export function productMentioned(config, text) {
  const value = String(text || '').toLowerCase();
  const matches = [];
  for (const product of config?.products || []) {
    const terms = unique([product.key, product.name, ...(product.aliases || []), ...(product.matchTerms || [])].map(v => String(v || '').toLowerCase())).filter(t => t.length >= 4);
    if (terms.some(term => value.includes(term))) matches.push(product.key);
  }
  return matches.length === 1 ? matches[0] : null;
}

function explicitRevisions(text, sourceComment, matched = {}) {
  const value = String(text || '');
  const found = [];
  const add = (sha, label, score, extra = {}) => {
    if (!sha || !/^[0-9a-f]{7,40}$/i.test(sha) || !/[a-f]/i.test(sha)) return;
    const normalized = sha.toLowerCase();
    if (found.some(item => item.sha === normalized && item.label === label)) return;
    found.push({sha: normalized, label, score, ...extra});
  };
  const labelPatterns = [
    [/\b(?:candidate\s+source\s+checkout|candidate\s+revision|source\s+revision|exact\s+candidate(?:\s+verified)?|active\s+candidate|current\s+candidate|source\s+checkout)\b[^`\n]{0,30}`?([0-9a-f]{7,40})`?/gi, 'candidate', 100],
    [/\b(?:independent\s+replay\s+PASS|verified|re-?verified|pass(?:ed)?)\s+on\s+`?([0-9a-f]{7,40})`?/gi, 'verified_pin', 92],
    [/\b(?:amended\s+pin|respin\s+target|(?:target|pin)\s+(?:is\s+)?now|new\s+target|target\s+pin|current\s+pin|amend(?:ed|ment)?\s+pin)\b[^`\n]{0,30}`?([0-9a-f]{7,40})`?/gi, 'target', 95],
    [/`?([0-9a-f]{7,40})`?\s+(?:evaluation\s+build|candidate\s+input|respin|non[- ]final)/gi, 'evaluation_or_input_build', 76],
    [/\b(?:PR\s+head|pull\s+request\s+head)\b[^`\n]{0,20}`?([0-9a-f]{7,40})`?/gi, 'pr_head', 45],
    [/@\s*`?([0-9a-f]{7,40})`?/gi, 'at_revision', 90],
    [/\b(?:task|plan|feat|fix|docs|preview|devin|release|integration)\/[A-Za-z0-9_.\-/]+\s*(?:@|at)\s*`?([0-9a-f]{7,40})`?/gi, 'branch_revision', 88],
    [/\b(?:git\s+tree|tree)\s*[:`\s]*([0-9a-f]{7,40})/gi, 'tree', 60],
    [/\b(?:commit|revision|pin)\b[^`\n]{0,24}`?([0-9a-f]{7,40})`?/gi, 'revision', 60],
    [/\b(?:upstream|dependency|dependency\s+revision|tooling|verifier)\b[^`\n]{0,40}`?([0-9a-f]{7,40})`?/gi, 'dependency_or_tooling', 10],
  ];
  for (const [regex, label, score] of labelPatterns) {
    for (const match of value.matchAll(regex)) {
      const context = value.slice(Math.max(0, match.index - 45), Math.min(value.length, match.index + match[0].length + 20)).toLowerCase();
      let adjusted = score;
      if (label === 'revision' && /\b(?:upstream|dependency|tooling|verifier|old|previous|parent)\b/.test(context)) adjusted = 15;
      if (label === 'at_revision' && /\b(?:upstream|dependency|tooling|previous|parent)\b/.test(context)) adjusted = 20;
      const before = value.slice(Math.max(0, match.index - 35), match.index).toLowerCase();
      if (/\b(?:supersed(?:es|ed|ing)?|replaces?|replaced|previous|earlier|prior|from)\b/.test(before) && label !== 'candidate') adjusted = Math.max(5, adjusted - 40);
      add(match[1], label, adjusted, {excerpt: norm(value.slice(Math.max(0, match.index - 35), match.index + match[0].length + 35)).slice(0, 180)});
    }
  }
  for (const source of [matched.request, matched.handoff, matched.verification, matched.decision]) {
    const sha = source?.primaryRevision || source?.revision || source?.currentRevision || null;
    if (sha && /^[0-9a-f]{7,40}$/i.test(sha)) add(sha, 'matched_entity', 98);
  }
  return found.sort((a, b) => b.score - a.score || String(a.sha).localeCompare(String(b.sha)));
}

function extractArtifacts(text) {
  const value = String(text || '');
  const hashes = [];
  for (const match of value.matchAll(FULL_HASH)) {
    const before = value.slice(Math.max(0, match.index - 80), match.index).toLowerCase();
    const after = value.slice(match.index + match[0].length, match.index + match[0].length + 80).toLowerCase();
    const context = before + ' ' + after;
    if (!/(?:sha-?256|sha256|hash|zip|artifact|package|transferred|re-hashed|reported|expected|local\/transfer)/i.test(context)) continue;
    hashes.push({sha256: match[0].toLowerCase(), context: norm(value.slice(Math.max(0, match.index - 60), match.index + match[0].length + 60)).slice(0, 180), index: match.index});
  }
  const names = unique([...value.matchAll(/`?([A-Za-z0-9][A-Za-z0-9_.-]{2,120}\.zip)`?/gi)].map(m => m[1]));
  const reportHashes = [];
  for (const name of names) {
    const index = value.indexOf(name);
    const nearby = hashes.find(h => Math.abs(h.index - index) < Math.max(500, value.indexOf(name) + name.length * 20));
    if (nearby) reportHashes.push({name, sha256: nearby.sha256});
  }
  return {hashes: unique(hashes.map(h => h.sha256)).map(sha => hashes.find(h => h.sha256 === sha)), names, artifacts: reportHashes};
}

function extractOutcome(text) {
  const value = String(text || '');
  const counts = [];
  for (const match of value.matchAll(/\b([\d,]+)\s+passed\s*[,;]\s*([\d,]+)\s+failed(?:\s*[,;]\s*([\d,]+)\s+(?:skipped|ignored))?/gi)) {
    counts.push({passed: Number(match[1].replaceAll(',', '')), failed: Number(match[2].replaceAll(',', '')), skipped: match[3] === undefined ? null : Number(match[3].replaceAll(',', ''))});
  }
  const exitCodes = [...value.matchAll(/\bexit\s+code\s*[:=]?\s*(\d+)/gi)].map(m => Number(m[1]));
  const hasResult = counts.length > 0 || exitCodes.length > 0 || /\b(?:verification|gate|assessment|replay)\b/i.test(value);
  const failedChecks = unique([...value.matchAll(/\b([a-z][a-z0-9-]+)\b(?=\s+(?:FAILED|failed)\b)/g)].map(m => m[1]));
  const explicitPassVerdict = /\b(?:independent\s+replay\s+PASS|all\s+[^.\n]{0,50}\bpassed\b|overall\s+verdict\s*[:—-]?\s*(?:\*\*)?\s*PASS|verification\s+(?:complete|passed)\b)/i.test(value);
  const explicitFailVerdict = /\boverall\s+verdict\s*[:—-]?\s*(?:\*\*)?\s*FAIL|verification\s+(?:failed|blocked)\b/i.test(value);
  const priorProbeFailures = /\b(?:first|earlier|prior|initial)\b[^.\n]{0,80}\bfailed\b/i.test(value) && explicitPassVerdict;
  const failed = counts.some(c => c.failed > 0) || (!priorProbeFailures && (exitCodes.some(c => c !== 0) || failedChecks.length > 0 || explicitFailVerdict));
  const passed = !failed && (counts.some(c => c.passed > 0 && c.failed === 0) || explicitPassVerdict);
  let result = null;
  if (hasResult) result = failed ? 'failed' : passed ? 'passed' : (/partial|inconclusive|mixed/i.test(value) ? 'partial' : 'observed');
  const complianceMention = /\b(?:compliance|notices?|license|licensing|rune-notices|audit-archive|audit-tree)\b/i.test(value);
  let complianceOutcome = null;
  if (complianceMention) {
    const failurePatterns = [
      /\b(?:compliance[- ]blocker|packaging[- ]compliance[- ]blocker|notice gap|not fully clean|omits)\b/i,
      /\b(?:rune-notices|notices?|compliance|audit-(?:archive|tree))[^\n]{0,180}\b(?:FAILED|failed|blocker|blocked|missing|gap|incomplete)\b/i,
      /\b(?:FAILED|failed|blocker|missing)[^\n]{0,100}\b(?:rune-notices|notices?|compliance)\b/i,
      /\b\d{1,2}\s*\/\s*(?:25|[1-9]\d{0,2})\s*(?:passed)?[^\n]{0,60}\b\d{1,2}\s*\/\s*(?:25|[1-9]\d{0,2})\s*failed\b/i,
      /\bremains? (?:an? )?(?:open|blocking)\b[^\n]{0,80}\b(?:compliance|notices?|license|licensing)\b/i,
    ];
    if (failurePatterns.some(pattern => pattern.test(value))) complianceOutcome = 'failed_or_blocker';
    else if (/\b(?:25\/25|notices gate[^.\n]{0,80}passed|certifiable by construction|compliance[^.\n]{0,50}(?:pass|passed|verified|closed)|rune-notices[^\n]{0,400}25\/25)\b/i.test(value)) complianceOutcome = 'passed';
  }
  const outstanding = [];
  for (const [patterns, label] of [
    [/\breal[- ]GPU\b/i, 'real GPU visual review'], [/\bphysical audio\b|\breal[- ]speaker\b|\baudio endpoints?\b/i, 'physical audio / real-speaker checks'],
    [/\bMIDI\b/i, 'MIDI hardware check'], [/\binteractive (?:keyboard|GUI)\b|\bkeyboard\/GUI\b/i, 'interactive keyboard/GUI acceptance'],
    [/\bhardware checks?\b|\bhands-on hardware\b/i, 'hands-on hardware checks'],
  ]) if (patterns.test(value)) outstanding.push(label);
  const reproducibility = [];
  if (/\breproducib/i.test(value)) reproducibility.push('reproducibility limitation recorded');
  if (/\b(?:byte differences?|bit-for-bit|exe differences?|hash mismatch)\b/i.test(value)) reproducibility.push('artifact bytes/hash differ from independent rebuild; not automatically a runtime defect');
  const transferContext = /\b(?:transfer\s+provenance|local\s*\/\s*transfer|re-hashed|transfer\s+complete|transferred\s+(?:via|to)|exact\s+artifact\s+transfer|artifact\s+transfer)\b/i.test(value) && /\b(?:sha-?256|zip|archive)\b/i.test(value);
  const exactMatch = /\b(?:exact(?:\s+byte-for-byte)?\s+match|matched\s+exactly|re-?hash(?:ed)?[^.\n]{0,120}(?:exact|identical|byte-for-byte|same\s+sha-?256)|hash[^.\n]{0,60}(?:exact\s+match|matches|agreement|byte-for-byte|identical)|same\s+sha-?256|byte-for-byte[^.\n]{0,48}(?:match|agreement|identical)|0\s+mismatches)\b/i.test(value);
  const transferMismatch = transferContext && !exactMatch && /\b(?:hash\s+mismatch|sha-?256\s+mismatch|does\s+not\s+match|hashes?\s+differ|mismatch(?:ed)?\s+hash|different\s+sha-?256)\b/i.test(value);
  return {
    executionCompleted: hasResult && (counts.length > 0 || exitCodes.length > 0 || /completed|finished|passed|failed|verified/i.test(value)),
    executionStatus: hasResult ? (failed ? 'completed_with_failures' : passed ? 'completed_passed' : 'observed_result') : 'not_a_verification_report',
    result, testOutcomes: counts, exitCodes, failedChecks, complianceOutcome,
    outstandingHardwareChecks: outstanding, reproducibilityLimitations: reproducibility,
    transfer: transferContext ? {observed: true, exactMatch, mismatch: transferMismatch, nonFinal: /\b(?:rc4[- ]input|non[- ]final|not\s+(?:the\s+)?final|input\s*\/\s*non[- ]final|evaluation build)\b/i.test(value)} : null,
    publicationEligible: false,
  };
}

function extractionContext(comment, matched, artifacts = {names: []}) {
  const text = String(comment.body || '');
  const closedScopes = [];
  for (const match of text.matchAll(/\b(?:no further|no additional)[^.\n]{0,40}(?:QA\s+)?(?:execution|verification)[^.\n]{0,60}\b(?:needed|useful|required)[^.\n]{0,80}/gi)) closedScopes.push(norm(match[0]).slice(0, 240));
  if (/\b(?:no further QA execution is needed|no additional QA execution is useful)\b/i.test(text)) closedScopes.push('exact artifact verification scope closed for further execution');
  const closedAssessment = closedScopes.length > 0 || /\b(?:QA assessment|acknowledgement of QA|acknowledges?[^.\n]{0,80}assessment)\b/i.test(text);
  const doNotRepeat = /\b(?:no further|no additional)[^.\n]{0,50}(?:QA\s+)?(?:execution|verification)[^.\n]{0,50}(?:needed|useful|required)|\bdo not repeat\b|\bno additional (?:QA )?execution\b/i.test(text);
  const nonFinalPattern = /\b(?:rc4[- ]input|non[- ]final|not\s+(?:the\s+)?final|input\s*\/\s*non[- ]final|evaluation build|not a release candidate)\b/i;
  let nonFinal = false;
  const primaryNames = artifacts.names.map(name => name.toLowerCase());
  if (primaryNames.some(name => /eval|input|non[- ]final/i.test(name))) nonFinal = true;
  for (const match of text.matchAll(new RegExp(nonFinalPattern.source, 'gi'))) {
    const context = text.slice(Math.max(0, match.index - 180), Math.min(text.length, match.index + match[0].length + 180)).toLowerCase();
    if (/\b(?:this artifact|this package|these (?:two )?(?:exact )?artifacts|input\s*\/\s*non[- ]final|not a release candidate|evaluation build)\b/.test(context) || primaryNames.some(name => context.includes(name))) { nonFinal = true; break; }
  }
  if (!nonFinal && nonFinalPattern.test(text.slice(0, 360))) nonFinal = true;
  const superseded = [];
  for (const match of text.matchAll(/\b(?:supersedes?|replaces?|superseded|obsoletes?)\s+(?:the\s+)?(?:prior|previous|declared\s+respin|evaluation\s+package)?\s*`?([A-Za-z0-9][A-Za-z0-9_.\/-]{2,80})`?/gi)) superseded.push(match[1]);
  for (const match of text.matchAll(/\b([0-9a-f]{7,40})\s+is\s+superseded\b/gi)) superseded.push(match[1]);
  return {
    closedScopes: unique(closedScopes), closedAssessment, doNotRepeat, nonFinal, supersededEvidence: unique(superseded),
    handoffClosure: /\b(?:agreed|acknowledg(?:e|ed|ement)|no further[^.\n]{0,60}(?:needed|useful)|hold for the corrected|closing|closed)\b/i.test(text),
    ownerDecisionContext: /^\s*(?:#{1,4}\s*)?(?:\*\*)?\s*(?:Owner\s+decisions?|Owner\s+decision\s+received|Decision)\b/im.test(text),
    requestContext: /\b(?:requesting\b[^.\n]{0,80}\b(?:re-?verification|verification|re-?run|review|run|check)|request(?:ed|s)?\s+(?:re-?verification|verification|review|re-?run|run|check)|ready\s+for\s+re-?verification|respin\s+ready\s+for\s+re-?verification|re-?verification\s+requested|please\s+(?:verify|review|run|check)|awaiting\s+(?:your\s+)?(?:re-?verification|verification|review)|re-?run\s+(?:requested|on)|requesting\s+[A-Z][^.\n]{0,60}(?:re-run|re-verification|verification)|requesting\s+[A-Za-z ]{2,40}\s+re-?run)\b/i.test(text),
    amendmentContext: /\b(?:pin\s+amendment|amended\s+(?:pin|target)|target\s+is\s+now|respin\s+target|supersedes?\s+(?:the\s+)?(?:prior|previous|earlier|declared))\b/i.test(text),
    transferContext: /\b(?:transfer\s+provenance|local\s*\/\s*transfer|re-hashed|transfer\s+complete|transferred\s+(?:via|to)|artifact\s+transfer)\b/i.test(text) && /\.zip\b|\barchive\b|\bSHA-?256\b/i.test(text),
    assemblyContext: /\b(?:assembly|evaluation package|notice[- ]only|notices? branch|cut\s+RC\d|transfer complete|requesting[^.\n]{0,40}(?:re-run|verification))\b/i.test(text),
    acknowledgementContext: /\b(?:acknowledg(?:e|es|ed|ement|ing)|agreed\.?|release engineering acknowledgement)\b/i.test(text),
    assessmentContext: /\b(?:QA assessment|artifact assessment|independent replay|tooling verification|release candidate gate|verification report|respin gate|assessment)\b/i.test(text),
  };
}

export function extractActionableSubject(comment, {config = null, matched = {}, now = Date.now()} = {}) {
  const text = String(comment.body || '');
  const commentId = String(comment.commentKey || '').split(':').at(-1) || null;
  const outcome = extractOutcome(text);
  const artifacts = extractArtifacts(text);
  const context = extractionContext(comment, matched, artifacts);
  const revisions = explicitRevisions(text, comment, matched);
  const targetRevision = revisions.find(r => r.score >= 60 && !/dependency/i.test(r.label)) || revisions[0] || null;
  const branches = unique([...(text.matchAll(BRANCH_TOKEN) || [])].map(m => m[0]).filter(b => b.length <= 120));
  const requestedBranch = /\b(?:requesting|re-?run|verify|verification|on)\b[^`\n]{0,40}`?((?:task|plan|feat|fix|docs|preview|devin|release|integration)\/[A-Za-z0-9_.\-/]+)`?/i.exec(text)?.[1] || null;
  const branchNearTarget = targetRevision ? (branches.find(branch => {
    const idx = text.indexOf(branch);
    const after = text.slice(idx, idx + branch.length + 120);
    return after.includes(targetRevision);
  }) || null) : null;
  const targetBranch = matched.request?.primaryBranch || matched.handoff?.branch || matched.verification?.branch || requestedBranch || branchNearTarget || branches[0] || null;
  const mentionedRoles = unique([...rolesMentioned(config, text), ...(matched.request?.targetRoleKey ? [matched.request.targetRoleKey] : []), ...(matched.handoff?.toRoleKey ? [matched.handoff.toRoleKey] : []), ...(matched.verification?.roleKey ? [matched.verification.roleKey] : [])]);
  const productKey = matched.request?.productKey || matched.handoff?.productKey || matched.verification?.productKey || matched.decision?.productKey || productMentioned(config, text) || null;
  const authorRole = comment.roleKey || null;
  const responsibleRoleKey = mentionedRoles.find(r => r !== authorRole) || matched.request?.targetRoleKey || matched.handoff?.toRoleKey || authorRole || null;
  const roleKeys = unique([...mentionedRoles, authorRole]);
  const lines = text.split(/\r?\n/).map(l => norm(l).replace(/^#+\s*/, '').replace(/^\*\*/, '').replace(/\*\*$/, '')).filter(Boolean);
  const heading = lines.slice(0, 5).find(l => /(?:^|\s)(?:Owner decisions?|verification|gate|assessment|replay|transfer|package|amendment|request|respin|release|notice|forge|respin|decision)/i.test(l)) || lines[0] || '';
  const requestSentence = (text.match(/\b(?:requesting|please|requires?|must|should|awaiting|re-run|re-verification|hold|supersedes?|target is now|pin amendment)[^.\n]{0,160}/i) || [null])[0];
  let action = 'comment';
  if (context.ownerDecisionContext) action = 'owner_decision';
  else if ((matched.response || matched.acknowledgement) || (context.acknowledgementContext && context.handoffClosure && !context.requestContext)) action = 'handoff_acknowledgement';
  else if (context.amendmentContext) action = 'target_amendment';
  else if (context.assemblyContext && context.requestContext) action = 'verification_request_and_assembly';
  else if (context.transferContext && (outcome.transfer?.observed || artifacts.hashes.length) && !context.requestContext) action = 'artifact_transfer';
  else if (context.assessmentContext && (outcome.executionCompleted || outcome.result)) action = 'verification_assessment';
  else if (context.requestContext) action = 'verification_request';
  else if (matched.request) action = 'verification_request';
  else if (matched.handoff) action = 'handoff_request';
  else if (matched.verification) action = 'verification_report';
  else if (matched.decision) action = 'decision';
  else if (context.assessmentContext) action = 'assessment_or_report';
  else if (context.handoffClosure) action = 'completion_or_closeout';
  const actionable = action !== 'comment' && (action !== 'assessment_or_report' || Boolean(outcome.executionCompleted || outcome.result || artifacts.hashes.length || context.closedAssessment || context.nonFinal));
  const genericHeading = /^(?:what this is|overview|summary|context|update|comment|response|details?)$/i.test(norm(heading));
  const whatChanged = norm((!genericHeading && heading) || matched.request?.title || matched.handoff?.title || matched.verification?.title || matched.decision?.title || heading || text.slice(0, 220)).slice(0, 260);
  const requestedAction = action === 'owner_decision' ? 'record owner decision evidence; do not infer authenticated authorization'
    : action.includes('verification_request') ? (requestSentence || 'act on requested verification scope')
      : action === 'target_amendment' ? 're-target outstanding requests to the amended pin/branch; supersede earlier target'
        : action === 'artifact_transfer' ? 'record transfer/receipt identity; verify exact artifact if not already closed'
          : action === 'verification_assessment' ? 'record verification execution/result/compliance separately; avoid duplicate exact-artifact execution when closed'
            : action === 'completion_or_closeout' || action === 'handoff_acknowledgement' ? 'close or acknowledge the addressed obligation without suppressing resulting follow-ups'
              : matched.handoff ? 'acknowledge or act on handoff' : null;
  const urgency = /owner_decision|artifact_transfer|target_amendment|verification_request/.test(action) ? 'high' : (action === 'verification_assessment' ? 'normal' : 'normal');
  const scopeText = norm(text.slice(0, 800));
  const referencedCommentIds = unique([
    ...[...text.matchAll(/(?:#issuecomment-|comments?\s+`?)(\d{4,})/gi)].map(m => m[1]),
    ...[...text.matchAll(/\b(\d{8,12})\b/g)].map(m => m[1]),
  ]).filter(id => id !== commentId).sort();
  const artifactSha256 = ['artifact_transfer', 'verification_assessment', 'verification_request_and_assembly', 'assessment_or_report', 'handoff_acknowledgement'].includes(action)
    ? (artifacts.hashes.find(h => /transferred|re-hashed|local/i.test(h.context))?.sha256 || artifacts.hashes[0]?.sha256 || null)
    : null;
  return {
    id: commentId ? `actionable:comment:${commentId}` : `actionable:${comment.commentKey || 'comment'}`,
    eventKey: comment.commentKey ? `comment:${comment.commentKey}` : null,
    commentId, sourceUrl: comment.htmlUrl || null, pullNumber: comment.pullNumber || null,
    occurredAt: comment.createdAt || null, observedAt: new Date(now).toISOString(),
    authorLogin: comment.authorLogin || null, authorRoleKey: authorRole,
    attributionConfidence: comment.attribution?.confidence || null, attributionRationale: comment.attribution?.rationale || null,
    action, actionable, whatChanged, requestedAction,
    productKey, affectedRoleKeys: roleKeys, responsibleRoleKey, targetRoleKeys: mentionedRoles,
    previousRevision: revisions.find(r => /previous|earlier|parent/i.test(r.label + ' ' + (r.excerpt || '')) && r.score < 80)?.sha || null,
    currentRevision: targetRevision?.sha || null, targetRevision: targetRevision?.sha || null, targetRevisionBasis: targetRevision?.label || null,
    targetTree: revisions.find(r => r.label === 'tree')?.sha || null, targetBranch,
    supersededEvidence: context.supersededEvidence,
    verificationRequirements: unique([outcome.complianceOutcome ? 'compliance/notices' : null, outcome.testOutcomes.length ? 'test execution/result' : null, outcome.outstandingHardwareChecks.length ? 'outstanding hardware checks' : null, context.nonFinal ? 'non-final input/package status' : null]).filter(Boolean),
    artifactSha256,
    artifactSha256Candidates: artifacts.hashes.map(h => h.sha256), artifactNames: artifacts.names,
    referencedCommentIds,
    transfer: outcome.transfer, executionCompleted: outcome.executionCompleted, executionStatus: outcome.executionStatus,
    result: outcome.result, testOutcomes: outcome.testOutcomes, exitCodes: outcome.exitCodes, failedChecks: outcome.failedChecks,
    complianceOutcome: outcome.complianceOutcome, outstandingHardwareChecks: outcome.outstandingHardwareChecks,
    reproducibilityLimitations: outcome.reproducibilityLimitations, nonFinal: context.nonFinal,
    closedAssessment: context.closedAssessment, closedScopes: context.closedScopes, doNotRepeat: context.doNotRepeat,
    actionableEvidenceScopes: context.closedScopes.map(scope => ({scope, sourceCommentId: commentId, sourceUrl: comment.htmlUrl || null, reason: 'exact scope assessed and closed for further execution'})),
    sourceEvidence: [{type: 'comment', commentId, url: comment.htmlUrl || null, pullNumber: comment.pullNumber || null, authorLogin: comment.authorLogin || null, excerpt: scopeText.slice(0, 300)}],
    confidence: comment.attribution?.confidence || 'strongly_inferred', urgency,
    dedupeKey: `${action}:${commentId || comment.commentKey || ''}:${targetRevision?.sha || artifactSha256 || productKey || ''}`,
  };
}

export function extractActionableSubjects(comments = [], {config = null, requests = [], handoffs = [], verifications = [], decisions = [], claims = [], acknowledgements = [], now = Date.now()} = {}) {
  const byComment = url => {
    const m = /#issuecomment-(\d+)/.exec(String(url || '')) || /comment[:\s]+(\d+)/i.exec(String(url || ''));
    return m ? m[1] : null;
  };
  const commentOf = record => record?.commentId || byComment(record?.sourceUrl) || byComment(record?.source?.url);
  const requestMap = new Map((requests || []).filter(r => commentOf(r)).map(r => [String(commentOf(r)), r]));
  const handoffMap = new Map((handoffs || []).filter(h => String(h.id || '').includes(':comment:')).map(h => [String(h.id).split(':comment:')[1].split(':')[0], h]));
  const verificationMap = new Map((verifications || []).filter(v => commentOf(v)).map(v => [String(commentOf(v)), v]));
  const claimMap = new Map((claims || []).filter(c => commentOf(c)).map(c => [String(commentOf(c)), c]));
  const decisionMap = new Map((decisions || []).filter(d => commentOf(d)).map(d => [String(commentOf(d)), d]));
  const ackMap = new Map((acknowledgements || []).filter(a => commentOf(a)).map(a => [String(commentOf(a)), a]));
  return (comments || []).map(comment => {
    const id = String(comment.commentKey || '').split(':').at(-1) || commentOf(comment);
    const matched = {request: requestMap.get(id), handoff: handoffMap.get(id), verification: verificationMap.get(id), claim: claimMap.get(id), decision: decisionMap.get(id), acknowledgement: ackMap.get(id)};
    return extractActionableSubject(comment, {config, matched, now});
  }).filter(subject => subject.actionable);
}
