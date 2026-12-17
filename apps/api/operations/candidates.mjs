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

const BRANCH_LABELS = [
  ['save-guard', 'task/091-save-guard'], ['recovery-origin', 'task/091-recovery-origin'],
  ['live-step', 'task/091-live-step'], ['live-clock', 'task/091-live-clock'],
  ['forge-save-as', 'task/091-forge-save-as'], ['transport-recovery', 'task/091-transport-recovery'],
  ['package-assets', 'task/091-package-assets'], ['project-compat', 'task/091-project-compat'],
  ['rune-forge-draft', 'task/rune-forge-draft'], ['windows-rune-nl1', 'task/windows-rune-nl1'],
  ['windows-rune', 'task/windows-rune-nl1'], ['forge-plugin', 'task/forge-plugin'],
  ['forge-shared-ui', 'task/forge-shared-ui'],
];

function parseIncludedRevisions(body, resolver) {
  const included = [];
  const composition = /^#{2,4}\s+Composition[^\n]*\n([\s\S]*?)(?=^#{1,4}\s+|(?![\s\S]))/im.exec(body);
  if (composition) {
    for (const line of composition[1].split('\n')) {
      if (!/^\s*[-*]\s+/.test(line)) continue;
      for (const [label, branch] of BRANCH_LABELS) {
                const regex = new RegExp(label + '.{0,40}?\\b`?([0-9a-f]{7,40})`?', 'gi');
        for (const match of line.matchAll(regex)) {
          const rawRevision = match[1].toLowerCase();
          const revision = resolver.resolve(rawRevision) || (/^[0-9a-f]{40}$/.test(rawRevision) ? rawRevision : rawRevision);
          if (!included.some((item) => item.branch === branch && item.revision === revision)) {
            included.push({ branch, revision, rawRevision, notes: truncate(stripMarkdown(line), 220) });
          }
        }
      }
    }
  }
  for (const block of parseTableBlocks(body)) {
    const inputI = block.headers.findIndex((header) => /input/.test(header));
    const revisionI = block.headers.findIndex((header) => /revision/.test(header));
    if (inputI < 0 || revisionI < 0) continue;
    const notesI = block.headers.findIndex((header) => /notes?/.test(header));
    for (const row of block.rows) {
      const branch = stripMarkdown(row.cells[inputI] || '').replace(/`/g, '').trim();
      const revisionText = stripMarkdown(row.cells[revisionI] || '').replace(/`/g, '').trim();
      if (!branch || !revisionText) continue;
      const revision = resolver.resolve(revisionText) || (/^[0-9a-f]{40}$/i.test(revisionText) ? revisionText.toLowerCase() : null);
      included.push({
        branch,
        revision,
        rawRevision: revisionText,
        notes: notesI >= 0 ? truncate(stripMarkdown(row.cells[notesI] || ''), 260) : null,
      });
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

export function extractCandidateSignals({ comments = [], verifications = [], resolver, now = Date.now() }) {
  const candidates = [];
  for (const comment of comments) {
    const body = normalizeText(comment.body);
    if (!/(?:Candidate commit:|candidate declared|integration candidate declared)/i.test(body)) continue;
    if (!/(?:Candidate tree:|candidate declared)/i.test(body)) continue;
    const revisionRaw = /Candidate commit:\*{0,2}\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1]
      || /candidate declared[^\n@]*@\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1];
    if (!revisionRaw) continue;
    const revision = resolver.resolve(revisionRaw) || (/^[0-9a-f]{40}$/i.test(revisionRaw) ? revisionRaw.toLowerCase() : null);
    if (!revision) continue;
    const treeRaw = /Candidate tree:\*{0,2}\s*`?([0-9a-f]{7,40})`?/i.exec(body)?.[1];
    const tree = treeRaw ? (resolver.resolve(treeRaw) || (/^[0-9a-f]{40}$/i.test(treeRaw) ? treeRaw.toLowerCase() : null)) : null;
    const branchRaw = /Branch:\*{0,2}\s*`?([A-Za-z0-9._/-]+)`?/i.exec(body)?.[1];
    const branch = branchRaw || branchNameFromText(firstLine(body, 240))[0] || null;
    const version = /Intended version:\*{0,2}\s*`?v?([0-9]+\.[0-9]+\.[0-9]+)`?/i.exec(body)?.[1] || null;
    const frontend = /Intended (?:shipping )?frontend:\*{0,2}\s*([^\n]+)/i.exec(body)?.[1]?.trim() || null;
    const versionBumped = /(?:workspace|version)\s+bump(?:ed)?|bumped in-candidate|version[^\n]{0,50}(?:bumped|updated to\s+`?[0-9]+\.[0-9]+\.[0-9]+)/i.test(body);
    const includedRevisions = parseIncludedRevisions(body, resolver);
    const deferred = parseDeferred(body);
    const commentId = String(comment.commentKey || '').split(':').at(-1);
    candidates.push({
      id: `candidate:comment:${commentId}`,
      revision, tree, branch, version, frontend, versionBumped, includedRevisions, deferred,
      title: firstLine(body, 240),
      declaredAt: comment.createdAt,
      declaredByRoleKey: comment.roleKey || null,
      attribution: comment.attribution || null,
      sourceUrl: comment.htmlUrl || null,
      commentId,
      confidence: comment.roleKey ? (comment.attribution?.confidence === 'confirmed' ? 'confirmed' : 'strongly_inferred') : 'tentative',
      rawText: truncate(body, 12000),
    });
  }
  candidates.sort((a, b) => String(a.declaredAt || '').localeCompare(String(b.declaredAt || '')));
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const previous = index > 0 ? candidates.slice(0, index).reverse().find((item) => item.branch === candidate.branch) || candidates[index - 1] : null;
    if (!candidate.version) candidate.version = /\b0\.9\.1\b/.test(candidate.rawText) ? '0.9.1' : previous?.version || null;
    if (!candidate.frontend && previous?.frontend && /supersedes|respin/i.test(candidate.rawText)) candidate.frontend = previous.frontend;
    if (!candidate.versionBumped && previous?.versionBumped && /supersedes|respin/i.test(candidate.rawText)) candidate.versionBumped = true;
    if (!candidate.includedRevisions.length) candidate.includedRevisions = parseIncludedRevisions(candidate.rawText, resolver);
    if (candidate.versionBumped === false && /0\.9\.1|bump/i.test(candidate.rawText) && previous?.versionBumped) candidate.versionBumped = true;
  }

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
          /\b(?:consciously )?(?:defer|deferring|exclude|excluding)\s+`?(?:[0-9a-f]{7,40}|task\/[A-Za-z0-9._/-]+)`?[^\n.]{0,80}(?:from|out of)[^\n.]{0,40}(?:candidate|0\.9\.1|RC)/i.test(text)) {
        gap.status = 'deferred';
        gap.resolvedBy = { commentId: String(comment.commentKey).split(':').at(-1), sourceUrl: comment.htmlUrl || null, decidedAt: comment.createdAt, roleKey: comment.roleKey || null, note: truncate(stripMarkdown(text), 400) };
        break;
      }
      if (/(?:candidate|0\.9\.1|new candidate|decision|owner|integrator)[^\n.]{0,140}\b(?:includes?|include|adopts?|adopted|merged|incorporates?)\b[^\n.]{0,120}(?:`?[0-9a-f]{7,40}`?|task\/[A-Za-z0-9._/-]+)/i.test(text) ||
          /(?:`?[0-9a-f]{7,40}`?|task\/[A-Za-z0-9._/-]+)[^\n.]{0,100}\b(?:included in|merged into|adopted into)\b[^\n.]{0,80}(?:candidate|0\.9\.1)/i.test(text)) {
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
      const mentionsLockRefresh = /Cargo\.lock|lockfile/i.test(candidate.rawText || '') && /refresh|updated|fixed|synchroni[sz]ed|regenerat/i.test(candidate.rawText || '');
      if (candidate.revision !== finding.candidateRevision && (mentionsLockRefresh || candidate.includedRevisions.length)) {
        resolved.push({ candidateRevision: candidate.revision, candidateTree: candidate.tree, declaredAt: candidate.declaredAt, sourceUrl: candidate.sourceUrl, reason: 'new candidate declared' });
      }
    }
    for (const comment of comments) {
      if (Date.parse(comment.createdAt || 0) <= Date.parse(finding.reportedAt || 0)) continue;
      const text = normalizeText(comment.body);
      if (!/Cargo\.lock|lockfile/i.test(text) || !/refresh|updated|fixed|synchroni[sz]ed|regenerat/i.test(text)) continue;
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
    gateFindings,
    integrationGaps: gaps,
  };
}
