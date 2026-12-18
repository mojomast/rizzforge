// Deterministic extraction of release-candidate declarations, candidate gate
// findings and verified-change integration decisions. External comment text is
// parsed as data only; nothing here executes imported instructions.

import { truncate } from './evidence.mjs';
import { branchNameFromText, firstLine, normalizeText, parseTableBlocks, stripMarkdown } from './parsing.mjs';

function extractMarkdownUrls(text) {
  const urls = [];
  const re = /\((https:\/\/github\.com\/[^)\s]+)\)/g;
  let match;
  while ((match = re.exec(String(text || '')))) urls.push(match[1]);
  return [...new Set(urls)];
}

function parseIncludedRevisions(body, resolver) {
  const included = [];
  const add = (branch, revisionRaw, notes) => {
    const raw = String(revisionRaw || '').toLowerCase();
    const revision = resolver?.resolve?.(raw) || (/^[0-9a-f]{40}$/.test(raw) ? raw : raw);
    if (!revision) return;
    const keyMatch = (item) => (branch ? item.branch === branch : !item.branch) && item.revision === revision;
    if (!included.some(keyMatch)) included.push({ branch: branch || null, revision, rawRevision: raw, notes: truncate(stripMarkdown(notes || ''), 220) });
  };
  const composition = /^#{2,4}\s+(?:Composition[^\n]*|Included revisions[^\n]*)\n([\s\S]*?)(?=^#{1,4}\s+|(?![\s\S]))/im.exec(body);
  if (composition) {
    for (const line of composition[1].split('\n')) {
      if (!/^\s*(?:[-*]|\d+[.)])\s+/.test(line)) continue;
      const branchMatch = /(?:^|[^A-Za-z0-9._-])([A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9._-]+)+)/.exec(line);
      const branch = branchMatch ? branchMatch[1].replace(/[.,;:)]+$/, '') : null;
      const revisions = [...line.matchAll(/`?\b([0-9a-f]{7,40})\b`?/gi)].map((match) => match[1].toLowerCase())
        .filter((value) => !/^\d+$/.test(value));
      for (const revisionRaw of revisions) add(branch, revisionRaw, line);
    }
  }
  for (const block of parseTableBlocks(body)) {
    const inputI = block.headers.findIndex((header) => /input|branch|task|source/i.test(header));
    const revisionI = block.headers.findIndex((header) => /revision|commit|sha/i.test(header));
    if (inputI < 0 || revisionI < 0) continue;
    const notesI = block.headers.findIndex((header) => /notes?|content|scope/i.test(header));
    for (const row of block.rows) {
      const branchText = stripMarkdown(row.cells[inputI] || '').replace(/`/g, '').trim();
      const revisionText = stripMarkdown(row.cells[revisionI] || '').replace(/`/g, '').trim();
      if (!revisionText) continue;
      const branchToken = branchNameFromText(branchText)[0] || (branchText.includes('/') ? branchText : null);
      add(branchToken, revisionText, notesI >= 0 ? row.cells[notesI] : branchText);
    }
  }
  return included;
}

function parseDeferred(body) {
  const deferred = [];
  const section = /^#{2,4}\s+Explicitly deferred\s*$/im.exec(body);
  if (!section) return deferred;
  const rest = body.slice(section.index + section[0].length);
  const end = /^#{1,4}\s+/m.exec(rest.trimStart());
  const sectionText = (end ? rest.trimStart().slice(0, end.index) : rest).trim();
  for (const line of sectionText.split('\n')) {
    const cleaned = stripMarkdown(line.replace(/^\s*[-*]\s+/, '')).trim();
    if (cleaned.length >= 6) deferred.push(truncate(cleaned, 240));
  }
  return deferred.slice(0, 20);
}

export function extractCandidateSignals({ comments = [], verifications = [], resolver, now = Date.now(), config = null }) {
  const configuredVersion = config?.release?.version || null;
  const releaseVersionPattern = configuredVersion ? configuredVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : null;
  const candidateOrder = [];
  const candidates = [];
  const intermediateSignals = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    const opening = firstLine(body, 300);
    const formalDeclaration = /(?:Candidate commit:|candidate declared|integration candidate declared|\bPin:\*{0,2}\s*commit\b)/i.test(body)
      && /(?:candidate\s+(?:declared|assembly|respin|commit)|\bcandidate\b[^\n]{0,80}\b(?:declared|assembly|respin)\b|Candidate tree:)/i.test(body)
      && !/^\s*(?:Claiming|Verification|Packaging review|Response to)\b/i.test(opening);
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    if (!formalDeclaration) {
      // Track intermediate integration pins/heads separately from formal candidate declarations.
      let transition = null;
      const genericBranch = branchNameFromText(body)[0] || null;
      const readiness = /Candidate pin for readiness tracking[^\n]*?commit\s*`?([0-9a-f]{7,40})`?[^\n]*?tree\s*`?([0-9a-f]{7,40})`?[^\n]*?on\s+`?([A-Za-z0-9._\/-]+)`?/i.exec(body);
      const current = /Current candidate\*{0,2}\s*`?([A-Za-z0-9._\/-]+)`?\s*`?([0-9a-f]{7,40})`?[^\n]{0,160}?tree\s*`?([0-9a-f]{7,40})`?/i.exec(body);
      const pinUpdate = /pin update\s*`?([0-9a-f]{7,40})`?/i.exec(body);
      const intermediatePin = /(?:intermediate|integration|current)\s+pin\s*(?:at|@|:)?\s*`?([0-9a-f]{7,40})`?/i.exec(body);
      const coordinationHold = /^#{1,4}[^\n]*(?:Linux coordination|coordination|candidate)\b/i.test(opening) && /\b(?:active candidate|Candidate:|candidate hold)\b/i.test(body);
      if (readiness) transition = { revisionRaw: readiness[1], treeRaw: readiness[2], branch: readiness[3], kind: 'readiness_pin' };
      else if (current) transition = { revisionRaw: current[2], treeRaw: current[3], branch: current[1], kind: 'coordination_hold_pin' };
      else if (pinUpdate && /candidate|integration|branch/i.test(body)) transition = { revisionRaw: pinUpdate[1], treeRaw: /tree\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1] || null, branch: genericBranch, kind: 'integration_head_update' };
      else if (intermediatePin && /(?:not a candidate declaration|not the release candidate|pushed|integration head|current candidate)/i.test(body)) transition = { revisionRaw: intermediatePin[1], treeRaw: /tree\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1] || null, branch: genericBranch, kind: 'intermediate_integration_commit', transientNote: /not a candidate declaration|not the release candidate/i.test(body), forceTransient: false };
      else if (coordinationHold) {
        const mentionedMatch = /(?:Candidate|Head|Pin)\*{0,2}:?\s*(?:`?[A-Za-z0-9._\/-]+`?\s*)?`?([0-9a-f]{7,40})`?/i.exec(body)
          || /\b([0-9a-f]{8,40})\b/i.exec(body);
        const mentioned = mentionedMatch?.[1];
        if (mentioned && !/^\d+$/.test(mentioned)) transition = { revisionRaw: mentioned, treeRaw: /tree\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1] || null, branch: genericBranch, kind: 'coordination_hold_pin' };
      } else {
        const reviewed = /Packaging review for\s+`?([0-9a-f]{7,40})`?/i.exec(body);
        if (reviewed) transition = { revisionRaw: reviewed[1], treeRaw: null, branch: genericBranch, kind: 'packaging_reviewed_commit' };
      }
      if (transition?.revisionRaw) {
        const rev = resolver.resolve(transition.revisionRaw) || (/^[0-9a-f]{40}$/i.test(transition.revisionRaw) ? transition.revisionRaw.toLowerCase() : transition.revisionRaw.toLowerCase());
        intermediateSignals.push({
          commentId, revision: rev, tree: transition.treeRaw ? (resolver.resolve(transition.treeRaw) || transition.treeRaw.toLowerCase()) : null,
          branch: transition.branch || null, kind: transition.kind, observedAt: comment.createdAt, roleKey: comment.roleKey || null,
          sourceUrl: comment.htmlUrl || null, note: truncate(stripMarkdown(body), 360),
          transientNote: /transient integration input|not the release candidate|not as the release candidate/i.test(body),
        });
      }
      continue;
    }
    const revisionRaw = /Candidate commit:\*{0,2}\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1]
      || /\bPin:\*{0,2}\s*commit\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1]
      || /candidate declared[^\n@]*@\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1]
      || /^#{1,4}[^\n]*\bcandidate\b[^\n]*?[`@]\s*([0-9a-f]{7,40})\b/im.exec(body)?.[1]
      || /\bCandidate\*{0,2}:\s*`?[A-Za-z0-9._\/-]+`?\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1];
    if (!revisionRaw) continue;
    const revision = (resolver.resolve(revisionRaw) || (/^[0-9a-f]{40}$/i.test(revisionRaw) ? revisionRaw.toLowerCase() : null)) || revisionRaw.toLowerCase();
    const treeRaw = /Candidate tree:\*{0,2}\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1]
      || /\btree\b\s*\*{0,2}:?\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1];
    const tree = treeRaw ? (resolver.resolve(treeRaw) || (/^[0-9a-f]{40}$/i.test(treeRaw) ? treeRaw.toLowerCase() : null)) : null;
    const branchRaw = /Branch:\*{0,2}\s*`?([A-Za-z0-9._/-]+)`?/i.exec(body)?.[1]
      || branchNameFromText(opening)[0] || branchNameFromText(body)[0] || null;
    const branch = branchRaw || null;
    const headingVersion = /\b([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)\b/.exec(opening)?.[1] || null;
    const version = /Intended version:\*{0,2}\s*`?v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)`?/i.exec(body)?.[1]
      || headingVersion
      || (releaseVersionPattern && new RegExp(`\\b${releaseVersionPattern}\\b`).test(body) ? configuredVersion : null);
    const frontendRaw = /Intended (?:shipping )?frontend:\*{0,2}\s*([^\n]+)/i.exec(body)?.[1]?.trim() || /\bfrontend:\s*([^\n.]+)/i.exec(body)?.[1]?.trim() || null;
    const frontend = frontendRaw ? frontendRaw.replace(/^\*+\s*/, '').split(/[.;](?:\s|$)/)[0].trim() : null;
    const versionBumped = /(?:workspace|version)\s+bump(?:ed)?|bumped in-candidate|version[^\n]{0,60}(?:bumped|updated(?: to)?|aligned(?: to)?)/i.test(body);
    const includedRevisions = parseIncludedRevisions(body, resolver);
    const deferred = parseDeferred(body);
    const supersedes = [...new Set([...body.matchAll(/supersedes\s+`?([0-9a-f]{7,40})`?/gi)].map((m) => resolver.resolve(m[1]) || m[1].toLowerCase()))];
    candidates.push({
      id: `candidate:comment:${commentId}`,
      revision, tree, branch, version, frontend, versionBumped, includedRevisions, deferred,
      declarationKind: 'formal_candidate_declaration', formal: true, supersedes,
      title: firstLine(body, 240),
      declaredAt: comment.createdAt,
      declaredByRoleKey: comment.roleKey || null,
      attribution: comment.attribution || null,
      sourceUrl: comment.htmlUrl || null,
      commentId,
      confidence: comment.roleKey ? (comment.attribution?.confidence === 'confirmed' ? 'confirmed' : 'strongly_inferred') : 'tentative',
      rawText: truncate(body, 12000),
      _inputOrder: candidateOrder.length,
    });
    candidateOrder.push(commentId);
  }
  candidates.sort((a, b) => String(a.declaredAt || '').localeCompare(String(b.declaredAt || '')));
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const previous = index > 0 ? candidates.slice(0, index).reverse().find((item) => item.branch === candidate.branch) || candidates[index - 1] : null;
    if (!candidate.version) candidate.version = previous?.version || configuredVersion || null;
    if (!candidate.frontend && previous?.frontend && /supersedes|respin|assembly|joint|corrective/i.test(candidate.rawText)) candidate.frontend = previous.frontend;
    if (!candidate.versionBumped && previous?.versionBumped && /supersedes|respin|assembly|joint|corrective|bump/i.test(candidate.rawText)) candidate.versionBumped = true;
    if (!candidate.includedRevisions.length) candidate.includedRevisions = parseIncludedRevisions(candidate.rawText, resolver);
    if (previous && !candidate.supersedes.includes(previous.revision)) candidate.supersedes.push(previous.revision);
  }
  // Candidate succession is derived from declaration order/timestamps, explicit
  // supersession statements and same-branch lineage. No project-specific order.
  for (let index = 0; index < candidates.length; index += 1) {
    candidates[index]._order = index;
  }
  const candidateSequence = [];
  const formalByRevision = new Map(candidates.map((candidate) => [candidate.revision, candidate]));
  for (const candidate of candidates) {
    const later = candidates.slice(candidate._order + 1).find((item) => (candidate.branch && item.branch ? item.branch === candidate.branch : true))
      || candidates.slice(candidate._order + 1)[0] || null;
    const explicitSupersessionTargets = later ? null : candidates.find((item) => item.supersedes?.some((rev) => candidate.revision === rev || candidate.revision.startsWith(rev) || rev.startsWith(candidate.revision)));
    const supersededBy = later?.revision || explicitSupersessionTargets?.revision || null;
    candidateSequence.push({
      revision: candidate.revision, tree: candidate.tree, branch: candidate.branch, version: candidate.version, frontend: candidate.frontend,
      kind: candidate.declarationKind, formal: true, status: supersededBy ? 'superseded' : 'declared_active',
      supersededBy, declaredAt: candidate.declaredAt, observedAt: candidate.declaredAt,
      roleKey: candidate.declaredByRoleKey, sourceUrl: candidate.sourceUrl, confidence: candidate.confidence, note: null,
      includedRevisions: candidate.includedRevisions, _order: candidate._order,
    });
  }
  for (const [index, item] of intermediateSignals.entries()) {
    if (candidates.some((c) => c.revision === item.revision || c.revision.startsWith(item.revision) || item.revision.startsWith(c.revision))) continue;
    if (candidateSequence.some((record) => record.revision === item.revision && record.kind === item.kind)) continue;
    const observedTime = String(item.observedAt || '');
    const laterFormal = candidates.find((c) => (item.branch && c.branch ? c.branch === item.branch : true) && (String(c.declaredAt || '') > observedTime || (String(c.declaredAt || '') === observedTime && (c._order ?? 0) >= index)))
      || candidates.find((c) => String(c.declaredAt || '') > observedTime) || null;
    const status = item.transientNote ? 'transient_integration_input' : laterFormal ? 'superseded_intermediate' : 'intermediate_input';
    candidateSequence.push({
      revision: item.revision, tree: item.tree, branch: item.branch, version: null, frontend: null,
      kind: item.kind, formal: false, status,
      supersededBy: laterFormal?.revision || null, declaredAt: null, observedAt: item.observedAt, roleKey: item.roleKey,
      sourceUrl: item.sourceUrl, confidence: 'observed', note: item.note, includedRevisions: [], _order: candidates.length + index,
    });
  }
  candidateSequence.sort((a, b) => String(a.observedAt || a.declaredAt || '').localeCompare(String(b.observedAt || b.declaredAt || '')) || (a._order - b._order));
  for (const record of candidateSequence) delete record._order;
  if (candidates.length) candidates[candidates.length - 1].status = 'active';

  const gateFindings = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    const opening = body.slice(0, 900);
    if (!/(?:early gate finding|gate finding|verification finding|candidate gate finding|verification failure)/i.test(opening)) continue;
    if (!/candidate|`[0-9a-f]{7,40}`/i.test(opening)) continue;
    // Skip full reports that are already parsed as verification records.
    if (/Verification Status\s*:/i.test(body) || /^#{1,4}\s+(?:Scoped )?Windows Verification (?:Report|Retest|Addendum)/im.test(body)) continue;
    const revisionRaw = /on\s+`?([0-9a-f]{7,40})`?/i.exec(opening)?.[1]
      || /candidate\s+`?([0-9a-f]{7,40})`?/i.exec(opening)?.[1]
      || /candidate\s+([0-9a-f]{7,40})/i.exec(opening)?.[1];
    if (!revisionRaw) continue;
    const revision = resolver.resolve(revisionRaw) || (/^[0-9a-f]{40}$/i.test(revisionRaw) ? revisionRaw.toLowerCase() : null);
    if (!revision) continue;
    const declaration = candidates.find((candidate) => candidate.revision === revision) || null;
    const treeMatch = /tree\s+`?([0-9a-f]{40})`?/i.exec(body)?.[1] || declaration?.tree || null;
    const explicitCandidateDefect = /(?:candidate assembly[^\n.]{0,80}defect|lockfile defect|candidate defect|product defect)/i.test(body)
      && !/not a (?:product|candidate) defect/i.test(body)
      || /(?:not a (?:Windows )?toolchain or infrastructure failure|candidate assembly\/lockfile defect)/i.test(body);
    const explicitInfrastructure = /(?:infrastructure|\bWARP\b|environment prerequisite|cloud VM environment|toolchain failure|not a product defect)/i.test(body) && !explicitCandidateDefect;
    const classification = explicitCandidateDefect ? 'candidate_defect' : explicitInfrastructure ? 'infrastructure_environment' : 'unclassified';
    const files = [...new Set([...body.matchAll(/(?:`|\s)((?:[A-Za-z0-9_.-]+\/)+Cargo\.lock)(?:`|\s|$)/g)].map((match) => match[1]))];
    const commands = [];
    for (const match of body.matchAll(/`([^`]{6,260})`/g)) {
      const command = match[1].trim();
      if (/(?:cargo|scripts\/|powershell|check\.ps1)/i.test(command) && /(?:--locked|check\.ps1|manifest-path)/i.test(command) && !commands.some((item) => item.command === command)) {
        commands.push({ command, outcome: /fail/i.test(body) ? 'failed (locked check refused stale lockfile)' : null });
      }
    }
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    const relativeTime = /while the full report is still running|early/i.test(body);
    gateFindings.push({
      id: `candidate-gate-finding:comment:${commentId}`,
      commentId,
      candidateRevision: revision,
      candidateTree: treeMatch,
      branch: declaration?.branch || null,
      title: firstLine(body, 240),
      summary: truncate(stripMarkdown(body), 1200),
      classification,
      explicitNotInfrastructure: /not a (?:Windows )?toolchain or infrastructure failure/i.test(body),
      files,
      commands,
      reportedAt: comment.createdAt,
      reportedByRoleKey: comment.roleKey || null,
      sourceUrl: comment.htmlUrl || null,
      evidenceUrls: extractMarkdownUrls(body),
      earlyFinding: relativeTime,
      rawText: truncate(body, 12000),
    });
  }

  const gaps = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    if (!/(?:not\*\*?\*?\s+an ancestor of candidate|not an ancestor of candidate|absent from candidate|candidate[^\n.]{0,100}does not include)/i.test(body)) continue;
    const candidateRaw = /candidate\s+`?([0-9a-f]{7,40})`?/i.exec(body)?.[1];
    const candidateRevision = candidateRaw ? (resolver.resolve(candidateRaw) || (/^[0-9a-f]{40}$/i.test(candidateRaw) ? candidateRaw.toLowerCase() : null)) : null;
    const pair = /`?(task\/[A-Za-z0-9._/-]+)`?\s*@\s*`?([0-9a-f]{7,40})`?/i.exec(body);
    if (!pair) continue;
    const branch = pair[1];
    const revisionRaw = pair[2];
    const revision = resolver.resolve(revisionRaw) || (/^[0-9a-f]{40}$/i.test(revisionRaw) ? revisionRaw.toLowerCase() : null);
    if (!revision) continue;
    const verification = verifications.find((item) => item.result === 'passed' && (item.primaryRevision === revision || item.sourceRevision === revision)) || null;
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    gaps.push({
      id: `integration-gap:comment:${commentId}:${revision.slice(0, 12)}`,
      candidateRevision,
      candidateTree: candidates.find((candidate) => candidate.revision === candidateRevision)?.tree
        || /tree\s+`?([0-9a-f]{40})`?/i.exec(body)?.[1] || null,
      branch, revision,
      revisionTree: verification?.treeSha || null,
      verificationId: verification?.id || null,
      verification: verification ? {
        id: verification.id, title: verification.title, result: verification.result, counts: verification.counts,
        occurredAt: verification.occurredAt, sourceUrl: verification.source?.url || null, primaryRevision: verification.primaryRevision,
      } : null,
      status: 'undecided',
      detectedAt: comment.createdAt,
      detectedByRoleKey: comment.roleKey || null,
      sourceUrl: comment.htmlUrl || null,
      note: truncate(stripMarkdown(body), 1200),
      evidenceUrls: extractMarkdownUrls(body),
      commentId,
    });
  }
  // Determine whether a later explicit decision or new candidate resolved each gap.
  for (const gap of gaps) {
    const shortRev = gap.revision.slice(0, 8);
    const branchLast = gap.branch.split('/').at(-1);
    const mentionsChange = (text) => text.includes(shortRev) || text.includes(gap.revision) || text.includes(gap.branch) || text.includes(branchLast);
    for (const candidate of candidates) {
      if (candidate.id === gap.id || Date.parse(candidate.declaredAt || 0) <= Date.parse(gap.detectedAt || 0)) continue;
      const included = candidate.includedRevisions.some((item) => item.revision === gap.revision || item.branch === gap.branch);
      if (included) {
        gap.status = 'included';
        gap.resolvedBy = { candidateRevision: candidate.revision, candidateTree: candidate.tree, declaredAt: candidate.declaredAt, sourceUrl: candidate.sourceUrl };
        break;
      }
    }
    if (gap.status !== 'undecided') continue;
    const laterComments = comments.filter((comment) => String(comment.commentKey).split(':').at(-1) !== gap.commentId &&
      Date.parse(comment.createdAt || 0) > Date.parse(gap.detectedAt || 0) && mentionsChange(normalizeText(comment.body)));
    for (const comment of laterComments) {
      const text = normalizeText(comment.body);
      if (/(?:decision|decided|agreed|owner|integrator)[^\n.]{0,120}\b(?:defer|deferred|exclude|excluded|omit|will not include|not include)\b/i.test(text) ||
          /\b(?:consciously )?(?:defer|deferring|exclude|excluding)\s+`?(?:[0-9a-f]{7,40}|task\/[A-Za-z0-9._/-]+)`?[^\n.]{0,80}(?:from|out of)[^\n.]{0,40}(?:candidate|release|version|RC)/i.test(text)) {
        gap.status = 'deferred';
        gap.resolvedBy = { commentId: String(comment.commentKey).split(':').at(-1), sourceUrl: comment.htmlUrl || null, decidedAt: comment.createdAt, roleKey: comment.roleKey || null, note: truncate(stripMarkdown(text), 400) };
        break;
      }
      if (/(?:candidate|release|version|new candidate|decision|owner|integrator)[^\n.]{0,140}\b(?:includes?|include|adopts?|adopted|merged|incorporates?)\b[^\n.]{0,120}(?:`?[0-9a-f]{7,40}`?|task\/[A-Za-z0-9._/-]+)/i.test(text) ||
          /(?:`?[0-9a-f]{7,40}`?|task\/[A-Za-z0-9._/-]+)[^\n.]{0,100}\b(?:included in|merged into|adopted into)\b[^\n.]{0,80}(?:candidate|release|version)/i.test(text)) {
        gap.status = 'included';
        gap.resolvedBy = { commentId: String(comment.commentKey).split(':').at(-1), sourceUrl: comment.htmlUrl || null, decidedAt: comment.createdAt, roleKey: comment.roleKey || null, note: truncate(stripMarkdown(text), 400) };
        break;
      }
    }
  }

  // A new candidate or a later comment explicitly recording refreshed lockfiles resolves an earlier candidate gate finding.
  for (const finding of gateFindings) {
    const resolved = [];
    for (const candidate of candidates) {
      if (Date.parse(candidate.declaredAt || 0) <= Date.parse(finding.reportedAt || 0)) continue;
      const mentionsLockRefresh = /Cargo\.lock|lockfile|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|go\.sum|poetry\.lock/i.test(candidate.rawText || '') && /refresh|updated|fixed|synchroni[sz]ed|regenerat/i.test(candidate.rawText || '');
      if (candidate.revision !== finding.candidateRevision && (mentionsLockRefresh || candidate.includedRevisions.length)) {
        resolved.push({ candidateRevision: candidate.revision, candidateTree: candidate.tree, declaredAt: candidate.declaredAt, sourceUrl: candidate.sourceUrl, reason: 'new candidate declared' });
      }
    }
    for (const comment of comments) {
      if (Date.parse(comment.createdAt || 0) <= Date.parse(finding.reportedAt || 0)) continue;
      const text = normalizeText(comment.body);
      if (!/Cargo\.lock|lockfile|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|go\.sum|poetry\.lock/i.test(text) || !/refresh|updated|fixed|synchroni[sz]ed|regenerat/i.test(text)) continue;
      if (!/candidate|new SHA|new tree|new pin/i.test(text)) continue;
      const candidateRaw = /candidate\s+`?([0-9a-f]{7,40})`?/i.exec(text)?.[1];
      const revision = candidateRaw ? (resolver.resolve(candidateRaw) || candidateRaw.toLowerCase()) : null;
      if (revision && revision !== finding.candidateRevision) {
        resolved.push({ candidateRevision: revision, commentId: String(comment.commentKey).split(':').at(-1), sourceUrl: comment.htmlUrl || null, decidedAt: comment.createdAt, reason: 'later comment records refreshed lockfiles in a new candidate' });
      }
    }
    if (resolved.length) {
      finding.status = 'resolved';
      finding.resolvedBy = resolved.at(-1);
    } else {
      finding.status = 'open';
    }
  }

  return {
    candidates,
    latestCandidate: candidates.at(-1) || null,
    candidateSequence,
    gateFindings,
    integrationGaps: gaps,
  };
}
