// Deterministic reconciliation rules D05-D14 (ownership, handoffs, duplicate
// verification, documentation drift, shared interfaces, decisions, release
// candidate, stalled work and visibility failures).

import { classifyPaths, independentProducts, primaryProductKey, productsForBranch, repositoryList, roleProductKeys, trackedBranch } from './config.mjs';
import { sha256, truncate } from './evidence.mjs';
import { findPathBetween, makeFinding } from './drift-coordination.mjs';
import { branchNameFromText, extractFullShas, firstLine, inferProductKey, normalizeText, tokenSet, topicOverlap } from './parsing.mjs';

const DEFAULT_REQUIRED_SOURCES = ['repo', 'branches', 'pulls', 'issues', 'issue_comments', 'review_comments', 'reviews', 'releases', 'tags', 'documents', 'commits', 'checks'];

function commitFiles(commit) {
  return (commit?.files || []).map((file) => file.path || file.filename).filter(Boolean);
}

function pathMatchesPrefix(path, prefix) {
  return path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`);
}

function overlapPaths(listA, listB) {
  const hits = [];
  for (const a of listA) for (const b of listB) {
    if (a === b || a.startsWith(b.endsWith('/') ? b : `${b}/`) || b.startsWith(a.endsWith('/') ? a : `${a}/`)) hits.push([a, b]);
  }
  return hits;
}

function roleNameMentioned(text, role) {
  const lower = text.toLowerCase();
  const tokens = [role.name.toLowerCase(), String(role.name || '').replace(/\bagent\b/gi, '').trim().toLowerCase(), role.key.toLowerCase().replace(/-/g, ' '), ...(role.aliases || []).map((alias) => String(alias).toLowerCase())]
    .filter((token) => token.length >= 4);
  return [...new Set(tokens)].some((token) => lower.includes(token));
}

function primaryKey(config) { return primaryProductKey(config); }
function humanRoleKey(config) { return (config.roles || []).find((role) => role.kind === 'human')?.key || null; }
function assemblyRoleKey(config) { return (config.roles || []).find((role) => role.releaseAssemblyAuthority === true)?.key || (config.roles || []).find((role) => /integrator/i.test(`${role.key} ${role.name}`))?.key || (config.roles || []).find((role) => role.canActOnRelease === true)?.key || null; }
function releaseRoleKey(config) { return (config.roles || []).find((role) => role.manifestReconciliation === true || role.requestTriage === true)?.key || (config.roles || []).find((role) => role.canActOnRelease === true)?.key || null; }
function productForBranch(config, branch) { return productsForBranch(config, branch)[0]?.key || primaryKey(config); }

function hasArrangement(model, roleA, roleB) {
  const texts = model._coordinationTexts || [];
  const handoffCovered = (model.handoffs || []).some((handoff) =>
    ((handoff.fromRoleKey === roleA.key && handoff.toRoleKey === roleB.key) || (handoff.fromRoleKey === roleB.key && handoff.toRoleKey === roleA.key)) &&
    ['acknowledged', 'claimed', 'completed'].includes(handoff.status));
  if (handoffCovered) return { found: true, rationale: 'acknowledged handoff between roles' };
  for (const entry of texts) {
    const text = entry.text || '';
    if (/conflict|dispute|without agreement|needs agreement|boundary agreement needed/i.test(text) && !/agreed|acknowledged|coordinate under/i.test(text)) continue;
    if (!roleNameMentioned(text, roleA) || !roleNameMentioned(text, roleB)) continue;
    if (/(?:agreed|agreement|acknowledged|coordinate under|consumer gate|shared review|shared-control boundary|owns|ownership|boundary|handoff|coordinate)/i.test(text)) {
      return { found: true, rationale: `coordination record references both roles: ${truncate(firstLine(text, 180), 180)}`, sourceUrl: entry.sourceUrl || null };
    }
  }
  // A structured ownership map explicitly separating the two roles is an acknowledged boundary when it names both scopes.
  const ownershipTexts = texts.filter((entry) => /Accountable writers/i.test(entry.text || ''));
  for (const entry of ownershipTexts) {
    if (roleNameMentioned(entry.text, roleA) && roleNameMentioned(entry.text, roleB)) {
      return { found: true, rationale: 'ownership map records separate accountable writers for both roles', sourceUrl: entry.sourceUrl || null };
    }
  }
  return { found: false, rationale: null };
}

export function detectD05(config, model, now) {
  const cutoff = now - (config.activeBranchHours || 72) * 3600_000;
  const activeRoles = config.roles.filter((role) => ['persistent', 'temporary'].includes(role.kind));
  const edits = new Map(activeRoles.map((role) => [role.key, []]));
  const commitsBySha = new Map((model.commits || []).map((commit) => [commit.sha, commit]));
  for (const pull of model.pulls || []) {
    if (pull.state !== 'open' || pull.merged || !pull.ownerRoleKey) continue;
    const updated = pull.updatedAt ? Date.parse(pull.updatedAt) : 0;
    if (updated && updated < cutoff) continue;
    const paths = (pull.files || []).map((file) => file.filename || file.path).filter(Boolean);
    if (!paths.length) continue;
    if (edits.has(pull.ownerRoleKey)) edits.get(pull.ownerRoleKey).push({
      kind: 'pull_request', id: `pull:${pull.number}`, title: `PR #${pull.number}: ${pull.title}`, paths,
      at: pull.updatedAt, sourceUrl: pull.htmlUrl, revision: pull.headSha, branch: pull.headRef,
    });
  }
  for (const branch of model.branches || []) {
    if (!trackedBranch(repositoryList(config)[0] || {}, branch.name)) continue;
    if (branch.name === (config.repositories[0]?.defaultBranch || 'main')) continue;
    const role = activeRoles.find((candidate) => (candidate.branchPatterns || []).some((pattern) => new RegExp(pattern).test(branch.name)));
    if (!role) continue;
    if ((model.pulls || []).some((pull) => pull.state === 'open' && pull.headRef === branch.name)) continue;
    const commit = commitsBySha.get(branch.headSha);
    if (!commit) continue;
    const at = commit.committedAt ? Date.parse(commit.committedAt) : 0;
    if (at && at < cutoff) continue;
    const paths = commitFiles(commit);
    if (!paths.length) continue;
    edits.get(role.key).push({
      kind: 'branch_head', id: `branch:${branch.name}`, title: `Branch ${branch.name} @ ${branch.headSha.slice(0, 10)}`,
      paths, at: commit.committedAt, sourceUrl: commit.htmlUrl, revision: branch.headSha, branch: branch.name,
    });
  }
  const findings = [];
  for (let i = 0; i < activeRoles.length; i += 1) {
    for (let j = i + 1; j < activeRoles.length; j += 1) {
      const roleA = activeRoles[i], roleB = activeRoles[j];
      const editsA = edits.get(roleA.key) || [], editsB = edits.get(roleB.key) || [];
      if (!editsA.length || !editsB.length) continue;
      const pathsA = [...new Set(editsA.flatMap((edit) => edit.paths))];
      const pathsB = [...new Set(editsB.flatMap((edit) => edit.paths))];
      const overlaps = [];
      // Configured component prefix overlap.
      for (const compA of roleA.components || []) {
        if (!pathsA.some((path) => (compA.paths || []).some((prefix) => pathMatchesPrefix(path, prefix)))) continue;
        for (const compB of roleB.components || []) {
          if (!pathsB.some((path) => (compB.paths || []).some((prefix) => pathMatchesPrefix(path, prefix)))) continue;
          const prefixHits = overlapPaths(compA.paths || [], compB.paths || []);
          if (prefixHits.length) overlaps.push({ key: `${compA.key}+${compB.key}`, component: `${compA.name} / ${compB.name}`, paths: prefixHits });
        }
      }
      // Shared surface overlap.
      for (const surface of config.sharedSurfaces || []) {
        const a = pathsA.filter((path) => (surface.paths || []).some((prefix) => pathMatchesPrefix(path, prefix)));
        const b = pathsB.filter((path) => (surface.paths || []).some((prefix) => pathMatchesPrefix(path, prefix)));
        if (a.length && b.length) overlaps.push({ key: `surface:${surface.key}`, component: surface.name, paths: a.slice(0, 4).map((path) => [path, path]), a, b });
      }
      // Actual same file overlap.
      const sameFile = pathsA.filter((path) => pathsB.includes(path));
      if (sameFile.length) overlaps.push({ key: `file:${sameFile.sort().join(',')}`, component: `Same file: ${sameFile.join(', ')}`, paths: sameFile.map((path) => [path, path]) });
      const unique = [...new Map(overlaps.map((item) => [item.key, item])).values()];
      if (!unique.length) continue;
      const arrangement = hasArrangement(model, roleA, roleB);
      if (arrangement.found) continue;
      const sources = [...editsA, ...editsB];
      const paths = [...new Set(unique.flatMap((overlap) => [...overlap.paths.map((pair) => pair[0]), ...overlap.paths.map((pair) => pair[1])]))].slice(0, 10);
      const components = [...new Set(unique.map((overlap) => overlap.component))];
      const overlapKey = unique.map((overlap) => overlap.key).sort().join('+');
      const strongest = unique.some((overlap) => overlap.key.startsWith('file:')) ? 'file' : unique.some((overlap) => overlap.key.startsWith('surface:')) ? 'surface' : 'component';
      findings.push(makeFinding(model, now, {
        category: 'D05', severity: 'medium', productKey: productForPaths(config, paths),
        subjectKey: `d05:${[roleA.key, roleB.key].sort().join(':')}`,
        title: `Ownership overlap without acknowledged arrangement: ${roleA.name} ↔ ${roleB.name}`,
        summary: `${roleA.name} and ${roleB.name} both have active observed changes in overlapping ownership (${components.join('; ')}; ${paths.join(', ')}) without an acknowledged integration arrangement or single-writer boundary. Active work: ${editsA.map((edit) => edit.title).slice(0, 2).join('; ')} ↔ ${editsB.map((edit) => edit.title).slice(0, 2).join('; ')}. Intentional collaboration and sequential handoffs are suppressed when an acknowledgement/ownership boundary is observed.`,
        responsibleRoleKey: roleA.key,
        evidence: [
          ...sources.slice(0, 8).map((edit) => ({
            label: `${edit.title} (${edit.kind})`, url: edit.sourceUrl, sourceType: edit.kind === 'pull_request' ? 'pull_request' : 'branch',
            sourceId: edit.id, revision: edit.revision, observedAt: edit.at,
          })),
        ],
        revisions: sources.filter((edit) => edit.revision).map((edit) => ({ sha: edit.revision, branch: edit.branch || null, role: edit.kind })),
        confidence: strongest === 'file' || strongest === 'surface' ? 'strongly_inferred' : 'tentative',
        confidenceRationale: strongest === 'file' ? 'Both roles changed the exact same file.' : 'Overlap inferred from configured component/shared-surface path mappings.',
        suggestedResolution: `Agree a single writer or record an acknowledged integration/handoff boundary between ${roleA.name} and ${roleB.name} for ${paths.slice(0, 4).join(', ')}, and attach the agreement to the active PR/thread.`,
        humanIntervention: true,
        closureCondition: `An ownership, handoff or acknowledgement record explicitly coordinates ${roleA.name} and ${roleB.name} on the overlapping paths, or one role's active changes on them end.`,
        raw: { roleA: roleA.key, roleB: roleB.key, overlapKey, overlaps: unique.map((overlap) => ({ key: overlap.key, component: overlap.component, paths: overlap.paths })), paths, editsA: editsA.map((edit) => edit.id), editsB: editsB.map((edit) => edit.id) },
      }));
    }
  }
  return findings;
}

function productForPaths(config, paths) {
  for (const surface of config.sharedSurfaces || []) {
    if (paths.some((path) => (surface.paths || []).some((prefix) => pathMatchesPrefix(path, prefix)))) return surface.product;
  }
  return primaryKey(config);
}

export function detectD06(config, model, now) {
  const findings = [];
  for (const pull of model.pulls || []) {
    if (pull.state !== 'open' || pull.merged) continue;
    if (pull.ownerRoleKey && !['unknown', 'conflicting'].includes(pull.attribution?.confidence)) continue;
    const productKey = inferProductKey(config, `${pull.title} ${pull.headRef || ''}`, { branch: pull.headRef, fallback: primaryKey(config) });
    findings.push(makeFinding(model, now, {
      category: 'D06', severity: 'low', productKey,
      subjectKey: `d06:pull:${pull.number}`,
      title: `Orphaned work: PR #${pull.number} has no identified responsible role`,
      summary: `Open pull request #${pull.number} ('${pull.title}', branch ${pull.headRef || 'unknown'}) has no confirmed logical-role owner in the observed ownership map, branch conventions or explicit signatures${pull.authorLogin ? `; the shared GitHub account @${pull.authorLogin} does not uniquely identify a role` : ''}.`,
      responsibleRoleKey: null,
      evidence: [{
        label: `Open PR #${pull.number}: ${truncate(pull.title, 140)}`, url: pull.htmlUrl,
        sourceType: 'pull_request', sourceId: `pull:${pull.number}`, revision: pull.headSha, observedAt: pull.updatedAt || pull.createdAt,
        excerpt: pull.attribution?.rationale || null,
      }],
      revisions: [{ sha: pull.headSha || null, branch: pull.headRef || null, role: 'unattributed' }],
      confidence: 'strongly_inferred',
      confidenceRationale: pull.attribution?.rationale || 'No role signature, branch convention or dedicated login matched.',
      suggestedResolution: `Assign the responsible logical role in Rizzforge (human correction/override) or record ownership on the PR; if the work is inactive, close or defer it explicitly.`,
      humanIntervention: false,
      closureCondition: `PR #${pull.number} has an owner role confirmed by signature/human correction, or the PR is closed/merged.`,
      raw: { pullNumber: pull.number, authorLogin: pull.authorLogin, branch: pull.headRef, attribution: pull.attribution || null },
    }));
  }
  const commitsBySha = new Map((model.commits || []).map((commit) => [commit.sha, commit]));
  const cutoff = now - (config.activeBranchHours || 72) * 3600_000;
  const openBranches = new Set((model.pulls || []).filter((pull) => pull.state === 'open').map((pull) => pull.headRef));
  for (const branch of model.branches || []) {
    if (branch.name === (config.repositories[0]?.defaultBranch || 'main')) continue;
    if (!trackedBranch(repositoryList(config)[0] || {}, branch.name)) continue;
    if (openBranches.has(branch.name)) continue;
    const role = config.roles.find((candidate) => (candidate.branchPatterns || []).some((pattern) => new RegExp(pattern).test(branch.name)));
    if (role) continue;
    const head = commitsBySha.get(branch.headSha);
    const classification = head ? classifyPaths(config, config.repositories[0].alias || config.repositories[0].name, commitFiles(head)) : null;
    if (classification && !classification.production.length) continue;
    if (head?.committedAt && Date.parse(head.committedAt) < cutoff) continue;
    findings.push(makeFinding(model, now, {
      category: 'D06', severity: 'low', productKey: inferProductKey(config, branch.name, { branch: branch.name, fallback: primaryKey(config) }),
      subjectKey: `d06:branch:${branch.name}`,
      title: `Orphaned work: active branch ${branch.name} has no acknowledged owner`,
      summary: `Tracked active branch ${branch.name} at ${branch.headSha.slice(0, 12)} has production-affecting changes but matches no role branch convention and has no open PR owner.`,
      responsibleRoleKey: null,
      evidence: [{
        label: `Branch ${branch.name} @ ${branch.headSha.slice(0, 12)}${head ? `: ${truncate(firstLine(head.message, 120), 120)}` : ''}`,
        url: head?.htmlUrl || `${model.repository.htmlUrl}/tree/${encodeURIComponent(branch.name)}`, sourceType: 'branch',
        sourceId: `branch:${branch.name}`, revision: branch.headSha, observedAt: head?.committedAt || null,
      }],
      revisions: [{ sha: branch.headSha, treeSha: head?.treeSha || null, role: 'unowned_branch' }],
      confidence: 'tentative', confidenceRationale: 'Branch ownership inferred from absence of matching configured conventions.',
      suggestedResolution: `Assign an accountable owner role for ${branch.name} or record that the branch is historical and not active work.`,
      humanIntervention: false,
      closureCondition: `Branch ${branch.name} is mapped to a role, closed, or marked historical.`,
      raw: { branch: branch.name, headSha: branch.headSha },
    }));
  }
  return findings;
}

export function detectD07(config, model, now) {
  const findings = [];
  for (const handoff of model.handoffs || []) {
    if (handoff.status !== 'unacknowledged') continue;
    if (handoff.requestedAt && Date.parse(handoff.requestedAt) > now) continue;
    const role = config.roles.find((item) => item.key === handoff.toRoleKey);
    findings.push(makeFinding(model, now, {
      category: 'D07', severity: 'medium', productKey: primaryKey(config),
      subjectKey: `d07:${handoff.id}`,
      title: `Unacknowledged handoff: ${role?.name || handoff.toRoleKey} — ${handoff.title}`,
      summary: `A handoff from ${config.roles.find((item) => item.key === handoff.fromRoleKey)?.name || handoff.fromRoleKey || 'coordination'} to ${role?.name || handoff.toRoleKey} was observed at ${handoff.requestedAt || 'an unknown time'} without a matching acknowledgement, claim or completed result in the supplied evidence.`,
      responsibleRoleKey: handoff.toRoleKey,
      evidence: [{
        label: `Handoff request: ${handoff.title}`, url: handoff.sourceUrl, sourceType: 'comment', sourceId: handoff.sourceId,
        observedAt: handoff.requestedAt, excerpt: truncate(handoff.requestText, 260),
      }],
      revisions: [],
      confidence: handoff.confidence || 'strongly_inferred',
      confidenceRationale: 'Request directed to a role in a coordination record; no matching acknowledgement/claim/result was observed up to the reconciliation time.',
      suggestedResolution: `Follow up with ${role?.name || handoff.toRoleKey}; record an acknowledgement/claim, reassign the handoff, or mark it withdrawn.`,
      humanIntervention: true,
      closureCondition: `An acknowledgement, claim or completed result from ${role?.name || handoff.toRoleKey} is observed for this handoff, or the request is withdrawn/reassigned.`,
      raw: { handoffId: handoff.id, fromRoleKey: handoff.fromRoleKey, toRoleKey: handoff.toRoleKey, requestText: handoff.requestText, pullNumber: handoff.pullNumber || null },
    }));
  }
  return findings;
}

function platformOf(text) {
  const value = String(text || '');
  if (/(?:^|\W)(?:windows|msvc|win64)(?:\W|$)/i.test(value)) return 'windows';
  if (/(?:^|\W)(?:linux|ubuntu)(?:\W|$)/i.test(value)) return 'linux';
  return 'unspecified';
}

export function detectD08(config, model, now) {
  const jobs = [];
  for (const request of model.verificationRequests || []) {
    if (request.isClaim) {
      jobs.push({
        id: request.id, kind: 'claim', title: request.title, text: `${request.title} ${request.summary || ''} ${request.searchText || ''}`,
        productKey: request.productKey, revisions: [request.primaryRevision, ...(request.revisions || [])].filter(Boolean),
        branch: request.primaryBranch || null, platform: platformOf(`${request.title} ${request.summary || ''} ${request.searchText || ''}`),
        at: request.claimedAt || request.requestedAt || null, sourceUrl: request.source?.url || null,
        sourceId: request.source?.id || null, roleKey: request.claimedByRoleKey || request.ownerRoleKey || null,
        commentId: String(request.source?.id || '').replace(/\D/g, ''),
      });
    } else if (request.source?.type === 'comment') {
      jobs.push({
        id: request.id, kind: 'request', title: request.title, text: `${request.title} ${request.summary || ''} ${request.searchText || ''} ${(request.commands || []).join(' ')}`,
        productKey: request.productKey, revisions: [request.primaryRevision, ...(request.revisions || [])].filter(Boolean),
        branch: request.primaryBranch || null, platform: platformOf(`${request.title} ${request.summary || ''} ${request.searchText || ''} ${(request.commands || []).join(' ')}`),
        at: request.requestedAt || null, sourceUrl: request.source?.url || null,
        sourceId: request.source?.id || null, roleKey: request.ownerRoleKey || null,
        commentId: String(request.source?.id || '').replace(/\D/g, ''),
      });
    }
  }
  const parent = jobs.map((_, index) => index);
  const find = (x) => parent[x] === x ? x : (parent[x] = find(parent[x]));
  const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const pairEvidence = new Map();
  for (let i = 0; i < jobs.length; i += 1) {
    for (let j = i + 1; j < jobs.length; j += 1) {
      const a = jobs[i], b = jobs[j];
      if (!a.productKey || a.productKey !== b.productKey) continue;
      if (a.platform !== b.platform && a.platform !== 'unspecified' && b.platform !== 'unspecified') continue;
      const sharedRev = a.revisions.find((sha) => b.revisions.includes(sha));
      if (!sharedRev) continue;
      // A claim and its originating request extracted from the same comment are one job, not duplicates.
      if (a.commentId && b.commentId && a.commentId === b.commentId) continue;
      if (a.kind === 'claim' && b.kind === 'claim' && a.roleKey && a.roleKey === b.roleKey) continue;
      const overlap = topicOverlap(tokenSet(`${a.title} ${a.summary || ''}`), tokenSet(`${b.title} ${b.summary || ''}`)).filter((token) => !/^\d+\/\d+$/.test(token));
      if (overlap.length < 3) continue;
      const later = Date.parse(a.at || 0) >= Date.parse(b.at || 0) ? a : b;
      const earlier = later === a ? b : a;
      if (earlier.commentId && later.text.includes(earlier.commentId)) continue;
      if (earlier.sourceUrl && later.text.includes(earlier.sourceUrl)) continue;
      if (/\b(?:supersedes|following|as requested|per #issuecomment)\b/i.test(later.text)) continue;
      if (/\b(?:retest|re-run|rerun|repeat)\b/i.test(later.text) && /\b(?:after|since|fixed|revert|changed|new tree|regression)\b/i.test(later.text)) continue;
      union(i, j);
      const key = [a.id, b.id].sort().join('|');
      pairEvidence.set(key, { earlier, later, sharedRev, overlap });
    }
  }
  // A new job duplicating an already completed verification on the exact same inputs without justification.
  const existingHits = [];
  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index];
    if (!job.revisions.length) continue;
    for (const verification of model.verifications || []) {
      if (verification.result !== 'passed' || verification.isDocOnly) continue;
      if (verification.productKey !== job.productKey) continue;
      const revs = [verification.primaryRevision, verification.sourceRevision, verification.treeSha].filter(Boolean);
      const sharedRev = job.revisions.find((sha) => revs.includes(sha));
      if (!sharedRev) continue;
      const p1 = platformOf(job.text);
      if (p1 !== 'unspecified' && verification.platform && p1 !== verification.platform) continue;
      const tokens = topicOverlap(tokenSet(job.title + ' ' + (job.summary || '')), tokenSet(`${verification.title} ${(verification.scope || '')}`)).filter((token) => !/^\d+\/\d+$/.test(token));
      if (tokens.length < 3) continue;
      if (verification.occurredAt && job.at && Date.parse(verification.occurredAt) >= Date.parse(job.at)) continue;
      if (/\b(?:retest|re-run|rerun|repeat|supersedes)\b/i.test(job.text) && /\b(?:after|since|fixed|revert|changed|new tree|regression)\b/i.test(job.text)) continue;
      existingHits.push({ jobIndex: index, job, verification, sharedRev, overlap: tokens });
    }
  }
  const components = new Map();
  for (let index = 0; index < jobs.length; index += 1) {
    const root = find(index);
    if (!components.has(root)) components.set(root, new Set());
    components.get(root).add(index);
  }
  const findings = [];
  const seenComponents = new Set();
  for (const [, indexSet] of components.entries()) {
    if (indexSet.size < 2 && !existingHits.some((hit) => indexSet.has(hit.jobIndex))) continue;
    const indices = [...indexSet].sort((a, b) => a - b);
    const jobsList = indices.map((index) => jobs[index]);
    const existing = existingHits.filter((hit) => indexSet.has(hit.jobIndex));
    const pairs = [...pairEvidence.values()].filter((pair) => jobsList.some((job) => job.id === pair.earlier.id) && jobsList.some((job) => job.id === pair.later.id));
    const sharedRev = pairs[0]?.sharedRev || existing[0]?.sharedRev || jobsList[0]?.revisions[0] || null;
    const first = jobsList[0];
    const signature = jobsList.map((job) => job.id).sort().join('|');
    if (seenComponents.has(signature)) continue;
    seenComponents.add(signature);
    const uniqueExisting = [...new Map(existing.map((hit) => [hit.verification.id, hit])).values()];
    const jobWord = jobsList.length === 1 ? 'job' : 'jobs';
    findings.push(makeFinding(model, now, {
      category: 'D08', severity: 'low', productKey: first.productKey,
      subjectKey: `d08:${first.productKey}:${sharedRev || 'unknown'}:${sha256(signature).slice(0, 10)}`,
      title: `Duplicate verification: ${jobsList.length} ${jobWord} target the same inputs${sharedRev ? ` (${sharedRev.slice(0, 12)})` : ''}`,
      summary: `${jobsList.length} distinct verification request/claim record${jobsList.length === 1 ? '' : 's'} target the same product, revision and scope without a reference linking them or a recorded justification. ${uniqueExisting.length ? `Completed passed verification already exists at the same inputs (${uniqueExisting.map((hit) => hit.verification.source?.url || hit.verification.id).join(', ')}).` : ''} Jobs: ${jobsList.map((job) => `${job.title}${job.sourceUrl ? ` (${job.sourceUrl})` : ''}`).join('; ')}.`,
      responsibleRoleKey: first.roleKey || null,
      evidence: [
        ...jobsList.map((job) => ({
          label: `${job.kind}: ${truncate(job.title, 140)}`, url: job.sourceUrl, sourceType: job.kind === 'claim' ? 'claim' : 'request',
          sourceId: job.id, revision: job.revisions[0] || null, observedAt: job.at,
        })),
        ...uniqueExisting.map((hit) => ({
          label: `Existing verification: ${hit.verification.title}`, url: hit.verification.source?.url || null,
          sourceType: 'verification', sourceId: hit.verification.id, revision: hit.verification.primaryRevision, observedAt: hit.verification.occurredAt,
        })),
      ],
      revisions: jobsList.map((job) => ({ sha: job.revisions[0] || null, branch: job.branch || null, role: job.kind })),
      confidence: sharedRev ? 'strongly_inferred' : 'tentative',
      confidenceRationale: 'Equivalent product, revision and scope tokens overlap across distinct jobs; no superseding reference or justification was observed.',
      suggestedResolution: `Cancel or close redundant verification job(s), link the existing result${uniqueExisting.length ? 's' : ''} if applicable, or record why a repeat run is justified on the same inputs.`,
      humanIntervention: false,
      closureCondition: 'Only one active job exists for the inputs, or the later job references/supersedes the earlier one with a recorded justification.',
      raw: { jobIds: jobsList.map((job) => job.id), existingVerificationIds: uniqueExisting.map((hit) => hit.verification.id), revision: sharedRev },
    }));
  }
  return findings;
}

export function detectD09(config, model, now) {
  const findings = [];
  const branchesByName = new Map((model.branches || []).map((branch) => [branch.name, branch]));
  const commitsBySha = new Map((model.commits || []).map((commit) => [commit.sha, commit]));
  const byDoc = new Map();
  for (const pin of model.pins || []) {
    if (pin.historical) continue;
    if (!pin.branch || !pin.revision) continue;
    if (!['in_progress', 'pending', 'active', null, undefined].includes(pin.status)) continue;
    const branch = branchesByName.get(pin.branch);
    if (!branch) continue;
    if (branch.headSha === pin.revision) continue;
    if (pin.revision.startsWith('v') || /^[^0-9a-f]/.test(pin.revision)) continue;
    const pinCommit = commitsBySha.get(pin.revision);
    const headCommit = commitsBySha.get(branch.headSha);
    if (pinCommit && headCommit && headCommit.committedAt && pinCommit.committedAt &&
        Date.parse(headCommit.committedAt) < Date.parse(pinCommit.committedAt) && branch.headSha !== pin.revision) {
      // A rewind is still a mismatch for an active current-pin instruction.
    }
    const key = `${pin.docPath}|${pin.docRef}`;
    if (!byDoc.has(key)) byDoc.set(key, []);
    byDoc.get(key).push({ pin, branch, headCommit, pinCommit });
  }
  for (const [key, items] of byDoc.entries()) {
    const first = items[0].pin;
    const lines = items.map(({ pin, branch, headCommit, pinCommit }) =>
      `${pin.label}: pinned ${pin.branch} @ ${pin.revision.slice(0, 12)}${pinCommit?.committedAt ? ` (${pinCommit.committedAt.slice(0, 16)}Z)` : ''}, observed branch head ${branch.headSha.slice(0, 12)}${headCommit?.committedAt ? ` (${headCommit.committedAt.slice(0, 16)}Z, ${truncate(firstLine(headCommit.message, 80), 80)})` : ''}`);
    const evidence = items.flatMap(({ pin, branch, headCommit }) => [
      {
        label: `${pin.label} pinned at ${pin.revision.slice(0, 12)}`, url: pin.docUrl, sourceType: 'document',
        sourceId: pin.docPath, revision: pin.docRefSha || null, observedAt: pin.docGeneratedAt || null,
      },
      {
        label: `Observed branch head ${branch.name} @ ${branch.headSha.slice(0, 12)}${headCommit ? `: ${truncate(firstLine(headCommit.message, 100), 100)}` : ''}`,
        url: headCommit?.htmlUrl || `${model.repository.htmlUrl}/tree/${encodeURIComponent(branch.name)}`, sourceType: 'branch',
        sourceId: `branch:${branch.name}`, revision: branch.headSha, observedAt: headCommit?.committedAt || null,
      },
    ]);
    findings.push(makeFinding(model, now, {
      category: 'D09', severity: 'medium', productKey: productForBranch(config, items.find((item) => item.pin.branch)?.pin.branch || ''),
      subjectKey: `d09:${key}`,
      title: `Stale development documentation: ${first.docPath} pins active branches behind observed heads`,
      summary: `${first.docPath} (${first.docRef}) still presents current/active branch pins that differ from the observed branch heads: ${lines.join(' | ')}. Historical baselines and published controls are excluded from this check; only active pins are compared.`,
      responsibleRoleKey: (config.roles || []).find((role) => roleProductKeys(config, role.key).includes(productForBranch(config, items.find((item) => item.pin.branch)?.pin.branch || '')))?.key || (first.docPath?.includes('readiness') ? releaseRoleKey(config) : (config.roles || []).find((role) => role.dispatchAuthority)?.key || null),
      evidence,
      revisions: items.flatMap(({ pin, branch, headCommit }) => [
        { sha: pin.revision, branch: pin.branch, role: 'doc_pinned' },
        { sha: branch.headSha, treeSha: headCommit?.treeSha || null, branch: pin.branch, role: 'observed_head' },
      ]),
      confidence: 'strongly_inferred',
      confidenceRationale: 'Document labels the pin for an active/in-progress branch, while the observed branch head differs; historical pins were excluded.',
      suggestedResolution: `Update ${first.docPath} to reference the current observed head (or explicitly mark the older pin as historical/superseded), then regenerate any derived report.`,
      humanIntervention: false,
      closureCondition: `The document is re-observed with each active pin matching the branch head, marked historical, or removed/superseded.`,
      raw: {
        docPath: first.docPath, docRef: first.docRef, docUrl: first.docUrl,
        stalePins: items.map(({ pin, branch }) => ({ label: pin.label, branch: pin.branch, pinnedRevision: pin.revision, observedHead: branch.headSha, status: pin.status })),
      },
    }));
  }
  return findings;
}

function netSharedCommits(headSha, surfacePaths, commitsBySha, stopAtSha = null, maxDepth = 80) {
  const walked = [];
  const queue = [headSha];
  const visited = new Set([headSha]);
  while (queue.length && walked.length < maxDepth) {
    const sha = queue.shift();
    if (stopAtSha && sha === stopAtSha) continue;
    const commit = commitsBySha.get(sha);
    if (!commit) continue;
    const files = commitFiles(commit);
    const surfaceFiles = files.filter((path) => surfacePaths.some((prefix) => pathMatchesPrefix(path, prefix)));
    const touches = surfaceFiles.length > 0;
    walked.push({ commit, touches, surfaceFiles });
    for (const parent of commit.parents || []) {
      if (visited.has(parent) || (stopAtSha && parent === stopAtSha)) continue;
      visited.add(parent);
      queue.push(parent);
    }
  }
  const revertPairs = new Map();
  for (const item of walked) {
    const match = /This reverts commit ([0-9a-f]{40})/i.exec(item.commit.message || '');
    if (match) {
      const reverted = match[1].toLowerCase();
      if (walked.some((other) => other.commit.sha === reverted)) revertPairs.set(reverted, item.commit.sha);
    }
  }
  return walked.filter((item) => item.touches && !revertPairs.has(item.commit.sha) && ![...revertPairs.values()].includes(item.commit.sha));
}

function consumerEvidenceFor(model, surface, branchHead, branchName, headTree) {
  const evidence = [];
  for (const verification of model.verifications || []) {
    if (verification.result !== 'passed' || verification.isDocOnly) continue;
    const search = `${verification.title} ${verification.scope || ''} ${(verification.commands || []).map((c) => c.command).join(' ')} ${(verification.limitations || []).join(' ')} ${verification.searchText || ''}`;
    const explicit = /check_forge_consumers|consumer (?:gate|stage)|joint (?:run|check)|receipt\.json|three cargo logs/i.test(search);
    if (!explicit) continue;
    if (/Not yet claimed|not live VST3 editor evidence|host-independent harness/i.test(search)) continue;
    const revs = [verification.primaryRevision, verification.sourceRevision, verification.treeSha, ...(verification.mergeParents || [])].filter(Boolean);
    const matchesHead = revs.some((sha) => sha && (sha === branchHead || branchHead.startsWith(sha) || (headTree && sha === headTree))) ||
      (verification.branch && verification.branch === branchName);
    if (!matchesHead) continue;
    evidence.push({ id: verification.id, sourceUrl: verification.source?.url || null, title: verification.title, revision: verification.primaryRevision, observedAt: verification.occurredAt, platform: verification.platform });
  }
  for (const entry of model._coordinationTexts || []) {
    const text = entry.text || '';
    if (!/consumer (?:gate|stage|check)|joint (?:run|check)|check_forge_consumers/i.test(text)) continue;
    if (!/(?:passed|complete|exit\s*0|green|receipt)/i.test(text)) continue;
    if (/(?:queued|not yet|pending|please use that revision for)/i.test(text) && !/(?:passed|complete|exit\s*0|receipt)/i.test(text)) continue;
    const headMatch = text.includes(branchHead) || (headTree && text.includes(headTree)) || (branchHead.length >= 8 && text.includes(branchHead.slice(0, 8))) || (branchName && text.includes(branchName));
    if (!headMatch) continue;
    evidence.push({ id: `comment:${entry.sourceUrl || entry.at}`, sourceUrl: entry.sourceUrl, title: truncate(firstLine(text, 160), 160), revision: branchHead, observedAt: entry.at, platform: 'combined' });
  }
  return evidence;
}

export function detectD10(config, model, now) {
  const findings = [];
  const commitsBySha = new Map((model.commits || []).map((commit) => [commit.sha, commit]));
  for (const surface of config.sharedSurfaces || []) {
    const productKeys = surface.relatedProducts || [surface.product];
    const candidates = [];
    for (const pull of model.pulls || []) {
      if (pull.state !== 'open' || pull.merged) continue;
      const branch = { name: pull.headRef, headSha: pull.headSha };
      const products = productsForBranch(config, pull.headRef || '');
      const related = products.some((product) => productKeys.includes(product.key)) || (pull.ownerRoleKey && config.roles.find((role) => role.key === pull.ownerRoleKey)?.branchPatterns?.some((pattern) => new RegExp(pattern).test(pull.headRef || '')));
      if (!related) continue;
      candidates.push({ branch, pull, ownerRoleKey: pull.ownerRoleKey, productKey: products[0]?.key || surface.product });
    }
    for (const branch of model.branches || []) {
      if (branch.name === (config.repositories[0]?.defaultBranch || 'main')) continue;
      if (candidates.some((item) => item.branch.name === branch.name)) continue;
      if (!trackedBranch(repositoryList(config)[0] || {}, branch.name)) continue;
      const products = productsForBranch(config, branch.name);
      if (!products.some((product) => productKeys.includes(product.key))) continue;
      candidates.push({ branch, pull: null, ownerRoleKey: null, productKey: products[0]?.key || surface.product });
    }
    for (const candidate of candidates) {
      const headSha = candidate.branch.headSha || candidate.pull?.headSha;
      if (!headSha) continue;
      // Shared-interface drift is measured from the latest passed verification
      // reachable from this head, so previously verified shared changes are not
      // re-reported; a later change (or revert) determines the net shared diff.
      const baselineCandidates = (model.verifications || []).filter((verification) =>
        verification.result === 'passed' && !verification.isDocOnly && productKeys.includes(verification.productKey) &&
        verification.source?.type !== 'pull_request' &&
        verification.primaryRevision && commitsBySha.has(verification.primaryRevision) &&
        ['windows', 'linux'].includes(verification.platform) &&
        findPathBetween(headSha, verification.primaryRevision, commitsBySha).reached)
        .sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')));
      const baselineSha = baselineCandidates[0]?.primaryRevision || null;
      const net = netSharedCommits(headSha, surface.paths || [], commitsBySha, baselineSha);
      if (!net.length) continue;
      const netPaths = [...new Set(net.flatMap((item) => item.surfaceFiles))].slice(0, 16);
      const headCommit = commitsBySha.get(headSha);
      const headTree = headCommit?.treeSha || null;
      const consumerEvidence = consumerEvidenceFor(model, surface, headSha, candidate.branch.name, headTree);
      if (consumerEvidence.length) continue;
      const pull = candidate.pull;
      const roleKey = candidate.ownerRoleKey || (pull?.ownerRoleKey) || config.roles.find((role) => (role.branchPatterns || []).some((pattern) => new RegExp(pattern).test(candidate.branch.name)))?.key || null;
      const latestCommit = net[0].commit;
      findings.push(makeFinding(model, now, {
        category: 'D10', severity: 'high', productKey: candidate.productKey || surface.product,
        subjectKey: `d10:${surface.key}:branch:${candidate.branch.name}`,
        title: `Shared interface drift: ${candidate.branch.name} changes ${surface.name} without consumer compatibility evidence`,
        summary: `Branch ${candidate.branch.name} at ${headSha.slice(0, 12)}${headTree ? ` (tree ${headTree.slice(0, 12)})` : ''} has ${net.length} net shared-interface commit${net.length === 1 ? '' : 's'} touching ${surface.name} (${netPaths.slice(0, 5).join(', ')}): ${net.slice(0, 4).map((item) => `${item.commit.sha.slice(0, 8)} "${firstLine(item.commit.message, 80)}"`).join('; ')}. The consumer gate requires compatibility evidence for both ${surface.consumers.join(' and ')} at this pin (${(surface.gateCommands || []).join('; ') || 'consumer gate commands'}). No matching consumer-gate evidence for this head was observed${latestCommit?.committedAt ? ` (latest shared change ${latestCommit.committedAt})` : ''}. Revert-cancelled commits are excluded from net drift.`,
        responsibleRoleKey: roleKey,
        evidence: [
          ...net.slice(0, 8).map((item) => ({
            label: `Shared change ${item.commit.sha.slice(0, 8)}: ${truncate(firstLine(item.commit.message, 120), 120)} (${item.surfaceFiles.slice(0, 3).join(', ')})`,
            url: item.commit.htmlUrl || `${model.repository.htmlUrl}/commit/${item.commit.sha}`, sourceType: 'commit',
            sourceId: item.commit.sha, revision: item.commit.sha, observedAt: item.commit.committedAt,
          })),
          ...(pull ? [{
            label: `PR #${pull.number}: ${truncate(pull.title, 140)}`, url: pull.htmlUrl, sourceType: 'pull_request',
            sourceId: `pull:${pull.number}`, revision: pull.headSha, observedAt: pull.updatedAt,
          }] : []),
          ...(surface.gateDocument ? [{
            label: `Consumer gate: ${surface.gateDocument}`, url: `${model.repository.htmlUrl}/blob/${encodeURIComponent(candidate.branch.name)}/${surface.gateDocument}`,
            sourceType: 'document', sourceId: surface.gateDocument, revision: null, observedAt: null,
          }] : []),
        ],
        revisions: [
          ...net.map((item) => ({ sha: item.commit.sha, treeSha: item.commit.treeSha || null, branch: candidate.branch.name, role: 'shared_interface_change' })),
          { sha: headSha, treeSha: headTree, branch: candidate.branch.name, role: 'branch_head' },
        ],
        confidence: 'strongly_inferred',
        confidenceRationale: 'Net shared-surface commits were reconstructed from observed commit metadata with revert pairs excluded; no consumer-gate receipt or joint-check result covers the head.',
        suggestedResolution: `Run the shared consumer gate on the exact combined head/tree (${(surface.gateCommands || []).join('; ')}), include both ${surface.consumers.join(' and ')}, publish the receipt/evidence, or revert/defer the shared-interface change.`,
        humanIntervention: false,
        closureCondition: `Consumer compatibility evidence covering ${headSha} and tree ${headTree || 'unknown'} passes for both consumers (${surface.consumers.join(', ')}), or the shared-interface changes are reverted.`,
        raw: {
          surfaceKey: surface.key, branch: candidate.branch.name, headSha, headTree, netPaths,
          commits: net.map((item) => ({ sha: item.commit.sha, message: firstLine(item.commit.message, 160), files: item.surfaceFiles })),
          baselineSha, consumers: surface.consumers, gateCommands: surface.gateCommands || [], pullNumber: pull?.number || null,
        },
      }));
    }
  }
  return findings;
}

export function detectD11(config, model, now) {
  const findings = [];
  const active = (model.decisions || []).filter((decision) =>
    ['accepted', 'observed'].includes(decision.status) && (decision.topics || []).length > 0 &&
    !['owner_decision_request'].includes(decision.kind));
  const byTopic = new Map();
  for (const decision of active) {
    for (const topic of decision.topics) {
      if (!byTopic.has(topic.topic)) byTopic.set(topic.topic, []);
      byTopic.get(topic.topic).push({ decision, value: topic.value, requirement: topic.requirement });
    }
  }
  for (const [topic, entries] of byTopic.entries()) {
    const values = [...new Set(entries.map((entry) => entry.value))];
    if (values.length < 2) continue;
    let conflict = false;
    const pairs = [];
    for (let i = 0; i < entries.length; i += 1) for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i], b = entries[j];
      if (a.value === b.value) continue;
      const ta = Date.parse(a.decision.decidedAt || a.decision.requestedAt || 0);
      const tb = Date.parse(b.decision.decidedAt || b.decision.requestedAt || 0);
      const later = tb >= ta ? b : a;
      const earlier = later === b ? a : b;
      if (later.decision.supersedes) continue;
      if (later.decision.sourceId && earlier.decision.sourceId && later.decision.text.includes(earlier.decision.sourceId)) continue;
      conflict = true;
      pairs.push({ earlier, later });
    }
    if (!conflict) continue;
    const decisions = [...new Map(entries.map((entry) => [entry.decision.id, entry.decision])).values()];
    findings.push(makeFinding(model, now, {
      category: 'D11', severity: 'high', productKey: primaryKey(config),
      subjectKey: `d11:${topic}:${decisions.map((decision) => decision.id).sort().join('+')}`,
      title: `Conflicting decisions: ${topic.replace(/-/g, ' ')}`,
      summary: `Authoritative/apparently authoritative instructions disagree on ${topic.replace(/-/g, ' ')} (values: ${values.join(' vs ')}). Neither later record marks the other as superseded. Both are preserved for human review; the system does not select one. Decisions: ${decisions.map((decision) => `${decision.title} [${decision.roleKey || 'unknown'} · ${decision.decidedAt || 'unknown time'}]`).join('; ')}.`,
      responsibleRoleKey: humanRoleKey(config),
      evidence: decisions.map((decision) => ({
        label: `Decision: ${truncate(decision.title, 150)}`, url: decision.sourceUrl, sourceType: 'decision',
        sourceId: decision.sourceId || decision.id, observedAt: decision.decidedAt || decision.requestedAt || null,
        excerpt: truncate(decision.text, 260),
      })),
      revisions: [],
      confidence: decisions.every((decision) => decision.roleKey === humanRoleKey(config) && decision.kind === 'owner_directive') ? 'strongly_inferred' : 'tentative',
      confidenceRationale: 'Conflicting same-topic instructions extracted deterministically; no explicit supersession marker links them.',
      suggestedResolution: 'Human owner reviews both instructions, records which one supersedes the other (or reconciles the requirements), and updates the authoritative source.',
      humanIntervention: true,
      closureCondition: 'One conflicting instruction is marked superseded/withdrawn or both are reconciled with a single authoritative requirement.',
      raw: { topic, values, decisionIds: decisions.map((decision) => decision.id), conflicts: pairs.map((pair) => ({ earlier: pair.earlier.decision.id, later: pair.later.decision.id })) },
    }));
  }
  return findings;
}

export function detectD12(config, model, now) {
  const findings = [];
  for (const product of model.products || []) {
    const release = product.release || (product.independent !== true ? model.release : null);
    if (!release && !product.candidateRevision) continue;
    const candidateRevision = release?.candidateSourceRevision || product.candidateRevision || null;
    const candidateTree = release?.candidateTree || product.candidateTree || null;
    if (!candidateRevision) continue;
    const version = release?.version || product.version;
    const problems = [];
    const evidence = [];
    const commitsBySha = new Map((model.commits || []).map((commit) => [commit.sha, commit]));
    const candidateCommit = commitsBySha.get(candidateRevision);
    if (candidateCommit && candidateTree && candidateCommit.treeSha && candidateCommit.treeSha !== candidateTree) {
      problems.push(`declared candidate tree ${candidateTree.slice(0, 12)} differs from observed commit tree ${candidateCommit.treeSha.slice(0, 12)}`);
      evidence.push({ label: `Declared candidate ${candidateRevision.slice(0, 12)} / tree ${candidateTree.slice(0, 12)}`, url: release.docUrl || product.docUrl || null, sourceType: 'document', sourceId: 'release-candidate', revision: candidateRevision, observedAt: release.generatedAt || null });
      evidence.push({ label: `Observed commit ${candidateRevision.slice(0, 12)} tree ${candidateCommit.treeSha.slice(0, 12)}`, url: candidateCommit.htmlUrl || `${model.repository.htmlUrl}/commit/${candidateRevision}`, sourceType: 'commit', sourceId: candidateRevision, revision: candidateRevision, observedAt: candidateCommit.committedAt || null });
    }
    const tagName = version ? `v${version}` : null;
    const tag = tagName ? (model.tags || []).find((item) => item.name === tagName) : null;
    if (tag && tag.commitSha && tag.commitSha !== candidateRevision) {
      problems.push(`release tag ${tag.name} points to ${tag.commitSha.slice(0, 12)} instead of declared candidate ${candidateRevision.slice(0, 12)}`);
      evidence.push({ label: `Tag ${tag.name} -> ${tag.commitSha.slice(0, 12)}`, url: `${model.repository.htmlUrl}/releases/tag/${encodeURIComponent(tag.name)}`, sourceType: 'tag', sourceId: tag.name, revision: tag.commitSha, observedAt: tag.observedAt || null });
    }
    // Passed release gates / verification evidence must be tied to the candidate revision/tree.
    for (const gate of [...(model.releaseBlockers || []), ...(model.verificationRequests || [])]) {
      if (gate.productKey !== product.key) continue;
      if (!['passed', 'completed'].includes(gate.status) && !['passed', 'completed'].includes(gate.sourceStatus)) continue;
      const matched = gate.matchedVerification || null;
      if (matched) {
        const mvs = [matched.revision, matched.treeSha].filter(Boolean);
        if (mvs.length && !mvs.includes(candidateRevision) && !(candidateTree && mvs.includes(candidateTree))) {
          problems.push(`passed requirement ${gate.requirementId || gate.id} is backed by verification at ${String(matched.revision || matched.treeSha).slice(0, 12)} rather than candidate ${candidateRevision.slice(0, 12)}`);
          evidence.push({ label: `Requirement ${gate.requirementId || gate.id} evidence: ${matched.title}`, url: matched.sourceUrl || gate.source?.url || null, sourceType: 'verification', sourceId: matched.id, revision: matched.revision, observedAt: matched.occurredAt });
        }
      }
    }
    // A verification record explicitly claiming release-candidate coverage must match the candidate.
    for (const verification of model.verifications || []) {
      if (verification.productKey !== product.key || verification.result !== 'passed' || verification.isDocOnly) continue;
      if (!/\b(?:release candidate|rc candidate|candidate revision|candidate tree|selected candidate)\b/i.test(verification.searchText || '')) continue;
      const revs = [verification.primaryRevision, verification.sourceRevision, verification.treeSha].filter(Boolean);
      if (revs.length && !revs.includes(candidateRevision) && !(candidateTree && revs.includes(candidateTree))) {
        problems.push(`verification '${verification.title}' documents candidate coverage at ${revs[0].slice(0, 12)} instead of declared candidate ${candidateRevision.slice(0, 12)}`);
        evidence.push({ label: `Verification claiming candidate coverage: ${verification.title}`, url: verification.source?.url || null, sourceType: 'verification', sourceId: verification.id, revision: revs[0], observedAt: verification.occurredAt });
      }
    }
    if (!problems.length) continue;
    findings.push(makeFinding(model, now, {
      category: 'D12', severity: 'high', productKey: product.key,
      subjectKey: `d12:${product.key}:${candidateRevision}`,
      title: `Release candidate drift: ${product.name} declared candidate differs from release evidence`,
      summary: `Declared release candidate for ${product.name} ${version || ''} is revision ${candidateRevision.slice(0, 12)}${candidateTree ? ` (tree ${candidateTree.slice(0, 12)})` : ''}, but observed release inputs disagree: ${problems.join('; ')}.`,
      responsibleRoleKey: assemblyRoleKey(config),
      evidence: evidence.length ? evidence : [{
        label: `Declared candidate ${candidateRevision.slice(0, 12)}`, url: release?.docUrl || product.docUrl || null,
        sourceType: 'document', sourceId: 'release-candidate', revision: candidateRevision, observedAt: release?.generatedAt || null,
      }],
      revisions: [
        { sha: candidateRevision, treeSha: candidateTree, role: 'declared_candidate' },
        ...evidence.filter((item) => item.revision && item.revision !== candidateRevision).map((item) => ({ sha: item.revision, role: item.sourceType })),
      ],
      confidence: 'strongly_inferred',
      confidenceRationale: 'Declared candidate/tree compared deterministically with observed tag, commit tree and passed verification evidence.',
      suggestedResolution: 'Align the declared candidate revision/tree with the exact commit, tag, package checksum and verification evidence, or re-verify the declared candidate; do not publish until they match.',
      humanIntervention: true,
      closureCondition: 'Declared candidate revision/tree equals the tagged commit, package provenance and all required verification evidence, with no mismatched passed gate.',
      raw: { productKey: product.key, candidateRevision, candidateTree, version, problems },
    }));
  }
  // Declared candidate metadata vs readiness manifest, verified-change integration
  // decisions, and candidate gate findings (distinguished from infrastructure failures).
  const latestCandidate = model.latestCandidate || null;
  const desktopProduct = (model.products || []).find((product) => product.key === primaryKey(config)) || null;
  const manifestRelease = desktopProduct?.release || model.release || null;
  const commitsBySha = new Map((model.commits || []).map((commit) => [commit.sha, commit]));
  if (latestCandidate?.revision) {
    const manifestCandidate = manifestRelease?.candidateSourceRevision || desktopProduct?.candidateRevision || null;
    const candidateShort = latestCandidate.revision.slice(0, 12);
    const problems = [];
    const evidence = [];
    if (manifestCandidate !== latestCandidate.revision) {
      problems.push(`the release readiness manifest declares candidate_source_revision=${manifestCandidate ? manifestCandidate.slice(0, 12) : 'not set'}${manifestRelease?.intendedFrontend ? ` and frontend "${truncate(manifestRelease.intendedFrontend, 90)}"` : ''}, while the candidate declaration names ${candidateShort}${latestCandidate.tree ? ` (tree ${latestCandidate.tree.slice(0, 12)})` : ''}${latestCandidate.frontend ? ` with intended frontend ${latestCandidate.frontend}` : ''}`);
      evidence.push({
        label: `Readiness manifest: candidate ${manifestCandidate ? manifestCandidate.slice(0, 12) : 'not declared'}${manifestRelease?.generatedAt ? ` · generated ${manifestRelease.generatedAt}` : ''}`,
        url: manifestRelease?.docUrl || desktopProduct?.docUrl || null, sourceType: 'document', sourceId: 'readiness-manifest',
        revision: manifestRelease?.docRefSha || null, observedAt: manifestRelease?.generatedAt || null,
      });
      evidence.push({
        label: `Candidate declaration: ${latestCandidate.branch || 'branch unknown'} @ ${candidateShort}`,
        url: latestCandidate.sourceUrl, sourceType: 'comment', sourceId: latestCandidate.commentId,
        revision: latestCandidate.revision, observedAt: latestCandidate.declaredAt,
      });
    }
    const candidateCommit = commitsBySha.get(latestCandidate.revision);
    if (candidateCommit && latestCandidate.tree && candidateCommit.treeSha && candidateCommit.treeSha !== latestCandidate.tree) {
      problems.push(`declared candidate tree ${latestCandidate.tree.slice(0, 12)} differs from observed commit tree ${candidateCommit.treeSha.slice(0, 12)}`);
      evidence.push({
        label: `Observed candidate commit ${candidateShort} tree ${candidateCommit.treeSha.slice(0, 12)}`,
        url: candidateCommit.htmlUrl || `${model.repository.htmlUrl}/commit/${latestCandidate.revision}`, sourceType: 'commit',
        sourceId: latestCandidate.revision, revision: latestCandidate.revision, observedAt: candidateCommit.committedAt || null,
      });
    }
    if (problems.length) {
      findings.push(makeFinding(model, now, {
        category: 'D12', severity: 'high', productKey: primaryKey(config),
        subjectKey: `d12:${primaryKey(config)}:declared-candidate-documentation:${latestCandidate.revision}`,
        title: `Release candidate drift: declared candidate ${candidateShort} differs from release documentation`,
        summary: `Declared candidate ${candidateShort}${latestCandidate.tree ? ` (tree ${latestCandidate.tree.slice(0, 12)})` : ''} declared at ${latestCandidate.declaredAt}${latestCandidate.versionBumped ? ' with an in-candidate version bump' : ''} disagrees with release documentation: ${problems.join('; ')}.`,
        responsibleRoleKey: releaseRoleKey(config),
        evidence,
        revisions: [
          { sha: latestCandidate.revision, treeSha: latestCandidate.tree || null, branch: latestCandidate.branch || null, role: 'declared_candidate' },
          { sha: manifestCandidate || null, role: 'manifest_candidate' },
        ],
        confidence: 'strongly_inferred',
        confidenceRationale: 'Candidate declaration and readiness manifest disagree on candidate revision/tree/frontend metadata.',
        suggestedResolution: `Regenerate the authoritative readiness manifest from the declared candidate ${candidateShort} / tree ${latestCandidate.tree ? latestCandidate.tree.slice(0, 12) : 'unknown'} (or correct the declaration if superseded) and keep verification/package/checksum evidence aligned with the same revision/tree.`,
        humanIntervention: true,
        closureCondition: `The readiness manifest, package provenance and verification evidence reference declared candidate ${latestCandidate.revision}${latestCandidate.tree ? ` / tree ${latestCandidate.tree}` : ''} consistently, or the candidate declaration is superseded.`,
        raw: { subtype: 'candidate_documentation', productKey: primaryKey(config), candidateRevision: latestCandidate.revision, candidateTree: latestCandidate.tree, manifestCandidateRevision: manifestCandidate, version: latestCandidate.version, frontend: latestCandidate.frontend, problems },
      }));
    }
  }
  const respinUpdates = model.respinUpdates || [];
  const latestRespin = respinUpdates.slice().sort((a, b) => String(b.reportedAt || '').localeCompare(String(a.reportedAt || '')))[0] || null;
  const shortMatch = (left, right) => Boolean(left && right && (String(left).startsWith(String(right)) || String(right).startsWith(String(left))));
  for (const gap of model.integrationGaps || []) {
    if (gap.status !== 'undecided') continue;
    const verification = (model.verifications || []).find((item) => item.id === gap.verificationId || (item.result === 'passed' && item.primaryRevision === gap.revision)) || null;
    if (!verification || verification.result !== 'passed') continue;
    const candidateRevision = gap.candidateRevision || latestCandidate?.revision || null;
    const candidateShort = candidateRevision ? candidateRevision.slice(0, 12) : 'declared candidate';
    const revShort = gap.revision.slice(0, 8);
    const branchShort = gap.branch.split('/').at(-1);
    const counts = verification.counts?.passed != null ? `${verification.counts.passed}${verification.counts.total != null ? `/${verification.counts.total}` : ''} passed` : verification.result;
    const gapRespin = respinUpdates.slice().sort((a, b) => String(b.reportedAt || '').localeCompare(String(a.reportedAt || ''))).find((update) =>
      (update.included || []).some((item) => item.branch === gap.branch || shortMatch(item.revision, gap.revision) || shortMatch(item.containsRevision, gap.revision))) || null;
    const evidence = [
      {
        label: `Focused verification passed at ${revShort}: ${verification.title} (${verification.platform}, ${counts})`,
        url: verification.source?.url || null, sourceType: 'verification', sourceId: verification.id,
        revision: verification.primaryRevision || gap.revision, observedAt: verification.occurredAt || null,
      },
      {
        label: `Composition note: ${gap.branch} @ ${revShort} is absent from candidate ${candidateShort}`,
        url: gap.sourceUrl, sourceType: 'comment', sourceId: gap.commentId, revision: gap.revision, observedAt: gap.detectedAt,
        excerpt: truncate(gap.note, 260),
      },
    ];
    const declaration = (model.candidateDeclarations || []).find((candidate) => candidate.revision === candidateRevision);
    if (declaration?.sourceUrl) evidence.push({
      label: `Candidate declaration ${candidateShort}${declaration.tree ? ` (tree ${declaration.tree.slice(0, 12)})` : ''}`,
      url: declaration.sourceUrl, sourceType: 'comment', sourceId: declaration.commentId,
      revision: declaration.revision, observedAt: declaration.declaredAt,
    });
    for (const url of (gap.evidenceUrls || []).slice(0, 2)) evidence.push({ label: 'Referenced composition evidence', url, sourceType: 'reference' });
    if (gapRespin?.sourceUrl) evidence.push({
      label: `Respin update (${gapRespin.reportedAt}): ${gapRespin.included.filter((item) => item.branch === gap.branch || shortMatch(item.revision, gap.revision) || shortMatch(item.containsRevision, gap.revision)).map((item) => `${item.branch} @ ${item.revision}${item.containsRevision ? ` (contains ${item.containsRevision})` : ''}`).join(', ')} included in re-verification composition`,
      url: gapRespin.sourceUrl, sourceType: 'comment', sourceId: gapRespin.commentId, revision: gapRespin.head || null, observedAt: gapRespin.reportedAt,
    });
    const respinNote = gapRespin
      ? ` Respin update at ${gapRespin.reportedAt} reports ${gapRespin.branch || 'the integration branch'} @ ${gapRespin.head || 'pending'} includes this change (via ${gapRespin.included.map((item) => `${item.branch}${item.containsRevision ? ` containing ${item.containsRevision}` : ''}`).join(', ')}) in a re-verification respin; the exact candidate pin is not declared yet, so the inclusion decision is being acted on but not yet closed by a superseding candidate declaration.`
      : '';
    findings.push(makeFinding(model, now, {
      category: 'D12', severity: 'medium', productKey: primaryKey(config),
      subjectKey: `d12:integration-gap:${candidateRevision || 'none'}:${gap.revision}`,
      title: `Integration decision required: verified ${branchShort} ${revShort} is absent from candidate ${candidateShort}`,
      summary: `Verified change ${gap.branch} @ ${revShort}${verification.treeSha || gap.revisionTree ? ` (tree ${(verification.treeSha || gap.revisionTree).slice(0, 12)})` : ''} passed focused ${verification.platform} verification (${counts}) at ${verification.occurredAt}, but the declared candidate ${candidateShort} does not include it: the composition note confirms it is not an ancestor of the candidate and states that Linux/Windows must explicitly decide whether it enters before RC packaging or is consciously deferred. Inclusion is NOT assumed mandatory — this is an outstanding human integration decision, not an automatic defect.${respinNote}`,
      responsibleRoleKey: assemblyRoleKey(config),
      evidence,
      revisions: [
        { sha: gap.revision, treeSha: verification.treeSha || gap.revisionTree || null, branch: gap.branch, role: 'verified_change_not_in_candidate' },
        { sha: candidateRevision, treeSha: gap.candidateTree || declaration?.tree || null, role: 'declared_candidate' },
      ],
      confidence: 'confirmed',
      confidenceRationale: 'Explicit candidate composition note plus a passed focused verification report at the exact revision; no later decision/candidate update includes or defers the change yet.',
      suggestedResolution: `Owner/Windows integrator decides explicitly: include/rebase ${gap.branch} @ ${revShort} into a new declared candidate (merge-tree/tree + updated verification evidence), or record a conscious deferral/exclusion from ${candidateShort} with rationale. Do not treat inclusion as mandatory by default.`,
      humanIntervention: true,
      closureCondition: `A superseding candidate declaration includes verified ${gap.revision} with updated applicability evidence, or an explicit owner/integrator decision defers or excludes it from the candidate.`,
      raw: {
        subtype: 'integration_decision', gapId: gap.id, candidateRevision, candidateTree: gap.candidateTree || declaration?.tree || null,
        branch: gap.branch, revision: gap.revision, revisionTree: verification.treeSha || gap.revisionTree || null,
        verificationId: verification.id, verificationResult: verification.result, verificationCounts: verification.counts || null,
        gapStatus: gap.status, detectedAt: gap.detectedAt, compositionNoteUrl: gap.sourceUrl, inclusionMandatory: false,
        respinIncluded: Boolean(gapRespin), respinCommentId: gapRespin?.commentId || null, respinReportedAt: gapRespin?.reportedAt || null,
        respinHead: gapRespin?.head || null, respinSourceUrl: gapRespin?.sourceUrl || null, respinExactPinPending: gapRespin?.exactPinPending ?? null,
      },
    }));
  }
  for (const gateFinding of model.candidateGateFindings || []) {
    if (gateFinding.status === 'resolved') continue;
    if (gateFinding.classification === 'infrastructure_environment') continue;
    if (gateFinding.classification !== 'candidate_defect') continue;
    const candidateShort = gateFinding.candidateRevision.slice(0, 12);
    const files = gateFinding.files || [];
    const lockfiles = files.filter((file) => /Cargo\.lock$/i.test(file));
    const label = lockfiles.length ? `stale independent Cargo.lock files (${lockfiles.join(', ')})` : 'candidate assembly failure';
    const infraVerifications = (model.verifications || []).filter((verification) => (verification.failureClassifications || []).some((item) => item.classification === 'infrastructure_environment'));
    const evidence = [
      {
        label: `${gateFinding.earlyFinding ? 'Early candidate gate finding' : 'Candidate gate finding'} on ${candidateShort}${gateFinding.candidateTree ? ` / tree ${gateFinding.candidateTree.slice(0, 12)}` : ''}: ${gateFinding.title}`,
        url: gateFinding.sourceUrl, sourceType: 'comment', sourceId: gateFinding.commentId,
        revision: gateFinding.candidateRevision, observedAt: gateFinding.reportedAt, excerpt: gateFinding.summary,
      },
      ...(gateFinding.evidenceUrls || []).slice(0, 2).map((url) => ({ label: 'Referenced candidate evidence', url, sourceType: 'reference' })),
      ...(latestCandidate && latestCandidate.revision === gateFinding.candidateRevision ? [{
        label: `Candidate declaration ${candidateShort}`, url: latestCandidate.sourceUrl, sourceType: 'comment',
        sourceId: latestCandidate.commentId, revision: latestCandidate.revision, observedAt: latestCandidate.declaredAt,
      }] : []),
    ];
    const gateRespin = respinUpdates.slice().sort((a, b) => String(b.reportedAt || '').localeCompare(String(a.reportedAt || ''))).find((update) =>
      Date.parse(update.reportedAt || 0) > Date.parse(gateFinding.reportedAt || 0) &&
      ((lockfiles.length > 0 && update.lockfileFixed) || update.lockfileFixed || update.packagingFixed)) || null;
    if (gateRespin?.sourceUrl) evidence.push({
      label: `Respin update (${gateRespin.reportedAt}): lockfile defect ${gateRespin.lockfileFixed ? 'reported fixed; locked gates local pass' : 'update'}${gateRespin.exactPinPending ? '; exact candidate pin pending verification' : ''}`,
      url: gateRespin.sourceUrl, sourceType: 'comment', sourceId: gateRespin.commentId, revision: gateRespin.head || null, observedAt: gateRespin.reportedAt,
    });
    const gateRespinNote = gateRespin?.lockfileFixed
      ? ` Respin update at ${gateRespin.reportedAt} reports the lockfile defect fixed and locked checks passing${gateRespin.head ? ` on integration head ${gateRespin.head}` : ''}${gateRespin.exactPinPending ? ', with the exact candidate pin pending verification' : ''}. Because no superseding candidate SHA/tree has been declared and verified yet, the failed candidate ${candidateShort} stays failed and this finding remains open/tied to it.`
      : '';
    findings.push(makeFinding(model, now, {
      category: 'D12', severity: 'high', productKey: primaryKey(config),
      subjectKey: `d12:candidate-gate:${gateFinding.candidateRevision}`,
      title: `Release candidate verification failure: ${label} in candidate ${candidateShort}`,
      summary: `${gateFinding.earlyFinding ? 'Early gate finding while the full report was still running: ' : ''}candidate ${candidateShort}${gateFinding.candidateTree ? ` / tree ${gateFinding.candidateTree.slice(0, 12)}` : ''} fails mandatory locked checks because ${label}.${gateFinding.commands?.length ? ` Failing commands: ${gateFinding.commands.slice(0, 3).map((command) => command.command).join('; ')}.` : ''} Classification: ${gateFinding.classification.replace(/_/g, ' ')} — explicitly ${gateFinding.explicitNotInfrastructure ? 'NOT a Windows toolchain or infrastructure failure' : 'a candidate assembly defect'}.${infraVerifications.length ? ` ${infraVerifications.length} separate report${infraVerifications.length === 1 ? '' : 's'} classified infrastructure/environment limitations (e.g. WARP/software rendering or missing VM Python modules) and ${infraVerifications.length === 1 ? 'is' : 'are'} kept distinct from this candidate defect.` : ''} Associated with exact candidate revision ${candidateShort}${gateFinding.candidateTree ? ` and tree ${gateFinding.candidateTree.slice(0, 12)}` : ''}.${gateRespinNote}`,
      responsibleRoleKey: assemblyRoleKey(config),
      evidence,
      revisions: [
        { sha: gateFinding.candidateRevision, treeSha: gateFinding.candidateTree || null, role: 'failed_candidate' },
      ],
      confidence: 'confirmed',
      confidenceRationale: 'Explicit candidate gate failure report tied to exact candidate revision/tree with a stated candidate-assembly/lockfile classification and explicit exclusion of infrastructure/toolchain causes.',
      suggestedResolution: lockfiles.length
        ? `Refresh the stale independent lockfiles (${lockfiles.join(', ')}) in the integration branch, declare a new candidate SHA/tree, and rerun the mandatory locked checks; keep infrastructure/environment retries classified separately.`
        : 'Fix the candidate assembly failure, declare a new candidate SHA/tree, and rerun the failing checks while keeping infrastructure failures classified separately.',
      humanIntervention: false,
      closureCondition: `A new candidate revision/tree with the lockfile/assembly fix is declared and the locked checks pass against that exact candidate/tree; this finding is tied to ${gateFinding.candidateRevision} and must not be carried as a passing result for newer candidates.`,
      raw: {
        subtype: 'candidate_gate_failure', classification: gateFinding.classification, candidateRevision: gateFinding.candidateRevision,
        candidateTree: gateFinding.candidateTree, files, lockfiles, commands: gateFinding.commands || [],
        explicitNotInfrastructure: gateFinding.explicitNotInfrastructure === true, earlyFinding: gateFinding.earlyFinding === true,
        reportedAt: gateFinding.reportedAt, reportedByRoleKey: gateFinding.reportedByRoleKey,
        sourceUrl: gateFinding.sourceUrl, infrastructureContrastVerificationIds: infraVerifications.map((verification) => verification.id),
        respinFixReported: Boolean(gateRespin?.lockfileFixed), respinCommentId: gateRespin?.commentId || null,
        respinReportedAt: gateRespin?.reportedAt || null, respinHead: gateRespin?.head || null,
        respinSourceUrl: gateRespin?.sourceUrl || null, respinExactPinPending: gateRespin?.exactPinPending ?? null,
      },
    }));
  }
  for (const review of model.packagingReviews || []) {
    const validation = review.validation;
    if (!validation) continue;
    const reviewed = review.reviewedRevision;
    const reviewedShort = String(reviewed).slice(0, 12);
    const reviewedAtMs = Date.parse(review.reviewedAt || 0);
    const declaredAfterReview = latestCandidate && Date.parse(latestCandidate.declaredAt || 0) > reviewedAtMs && latestCandidate.revision !== reviewed;
    const studio = validation.studioClaim;
    if (studio?.claim && studio.confirmed !== false) {
      const fixedInSource = Boolean(studio.fixedInSourceRevision);
      const packageVerification = (model.verifications || []).find((verification) =>
        verification.result === 'passed' && !verification.isDocOnly &&
        (!latestCandidate || [verification.primaryRevision, verification.sourceRevision, verification.treeSha, ...(verification.mergeParents || [])].includes(latestCandidate.revision)) &&
        /package\.(?:ps1|sh|py)|packaged\s+(?:Studio|binary|ZIP|archive|artifact)|package verification|(?:check|smoke)_[a-z0-9_]+/i.test(`${verification.title} ${verification.scope || ''} ${verification.searchText || ''}`));
      const candidateCoversFix = Boolean(packageVerification && (fixedInSource || studio.fixReportedAt));
      if (!candidateCoversFix) {
        const evidence = [
          {
            label: `Packaging review for ${review.reviewedRawRevision || reviewedShort}: Studio target-dir/stale executable risk`,
            url: review.sourceUrl, sourceType: 'comment', sourceId: review.commentId, revision: reviewed, observedAt: review.reviewedAt,
            excerpt: studio.claim.summary,
          },
          ...(studio.evidenceUrl ? [{ label: `scripts/package.ps1 Studio build at ${review.reviewedRawRevision || reviewedShort} (line ${studio.analysis?.buildLineNumber ?? '?'})`, url: studio.evidenceUrl, sourceType: 'document', revision: reviewed, excerpt: studio.analysis?.buildLine }] : []),
          ...(studio.copyEvidenceUrl ? [{ label: `Hard-coded Studio copy target at line ${studio.analysis?.copyLineNumber ?? '?'}`, url: studio.copyEvidenceUrl, sourceType: 'document', revision: reviewed, excerpt: studio.analysis?.copyLine }] : []),
          ...(studio.fixReportedSourceUrl ? [{ label: `Respin update reports packaging defect fixed (source verification pending declared candidate)`, url: studio.fixReportedSourceUrl, sourceType: 'comment', revision: review.respin?.head || null, observedAt: studio.fixReportedAt }] : []),
          ...(studio.fixedInSourceEvidenceUrl ? [{ label: `Fixed packaging script observed at ${String(studio.fixedInSourceRevision).slice(0, 12)}`, url: studio.fixedInSourceEvidenceUrl, sourceType: 'document', revision: studio.fixedInSourceRevision, excerpt: studio.analysis?.buildLine }] : []),
        ];
        const buildLine = studio.analysis?.buildLine || null;
        const copyLine = studio.analysis?.copyLine || null;
        const integratedInCandidate = Boolean(declaredAfterReview && latestCandidate && (fixedInSource || studio.fixReportedAt));
        const stateNote = integratedInCandidate && fixedInSource
          ? ` Source check at ${String(studio.fixedInSourceRevision).slice(0, 12)} now shows locked/offline/target-dir flags with a non-hardcoded output path, and declared candidate ${latestCandidate.revision.slice(0, 12)} includes the fix; package verification evidence for the declared candidate (packaged Studio executable / package script checks) has not been observed yet.`
          : integratedInCandidate
            ? ` Declared candidate ${latestCandidate.revision.slice(0, 12)} reports the packaging fix in its respin, but line-level source validation for the fixed script has not been observed yet.`
            : studio.status === 'source_fixed_pending_declared_candidate'
              ? ` Source check at ${String(studio.fixedInSourceRevision).slice(0, 12)} now shows locked/offline/target-dir flags with a non-hardcoded output path; this fix is not yet tied to a declared/verified candidate.`
              : studio.status === 'respin_fix_reported_source_unverified'
                ? ' A later respin update reports the packaging script fixed, but the exact candidate pin/verification has not been declared.'
                : '';
        findings.push(makeFinding(model, now, {
          category: 'D12', severity: studio.status === 'confirmed_defect' ? 'high' : 'medium', productKey: primaryKey(config),
          subjectKey: `d12:packaging-studio:${reviewed}`,
          title: `Validated packaging defect on ${reviewedShort}: ${studio.analysis?.binaryName || 'product binary'} build can copy a stale executable`,
          summary: `Static review claim validated${studio.confirmed ? '' : ' (partially)'} against ${studio.analysis?.manifestPath ? 'the observed packaging script for ' + studio.analysis.manifestPath : 'the observed packaging script'} at ${review.reviewedRawRevision || reviewedShort}: ${buildLine ? `line ${studio.analysis.buildLineNumber} builds the packaged binary with \`${buildLine}\`${studio.analysis.buildHasTargetDir ? '' : ' without --target-dir or locked/offline flags'}${studio.analysis.buildUsesFlags ? ' (flags present)' : ''}; ` : ''}${copyLine ? `line ${studio.analysis.copyLineNumber} copies \`${copyLine}\` from a hard-coded target path.` : ''} A configured target directory can make the copy fail or pick up stale bytes instead of the exact build output. Recommended fix: pass locked/offline/target flags with a dedicated target directory and copy from that exact build output.${stateNote}${review.respin ? ` Respin head: ${review.respin.head || 'pending'}; exact candidate pin pending: ${review.respin.exactPinPending}` : ''}`,
          responsibleRoleKey: assemblyRoleKey(config),
          evidence,
          revisions: [
            { sha: /^[0-9a-f]{40}$/.test(reviewed) ? reviewed : null, role: 'reviewed_commit_no_full_sha_in_fixture' },
            ...(studio.fixedInSourceRevision ? [{ sha: /^[0-9a-f]{40}$/.test(studio.fixedInSourceRevision) ? studio.fixedInSourceRevision : null, role: 'fixed_source_revision' }] : []),
            ...(review.respin?.head ? [{ sha: /^[0-9a-f]{40}$/.test(review.respin.head) ? review.respin.head : null, role: 'respin_head' }] : []),
          ],
          confidence: studio.confirmed ? 'strongly_inferred' : 'tentative',
          confidenceRationale: studio.confirmed ? 'Confirmed by line-level inspection of the observed scripts/package.ps1 at the reviewed revision.' : 'Review is static and the reviewed script could not be fully validated from observed files.',
          suggestedResolution: 'Keep the respin packaging fix (locked/offline flags + dedicated target dir + copy from exact triple-specific output), declare the exact new candidate SHA/tree, and verify the packaged Studio executable matches that build.',
          humanIntervention: false,
          closureCondition: `A declared candidate revision/tree includes a packaging script that passes locked/offline flags, uses a dedicated target directory and copies Studio from that exact output, with package verification evidence for the declared candidate.`,
          raw: {
            subtype: 'packaging_studio_target', reviewId: review.id, reviewedRevision: reviewed, reviewedRawRevision: review.reviewedRawRevision,
            validationStatus: validation.validationStatus, claimStatus: studio.status, buildLine, copyLine,
            buildLineNumber: studio.analysis?.buildLineNumber ?? null, copyLineNumber: studio.analysis?.copyLineNumber ?? null,
            buildHasTargetDir: studio.analysis?.buildHasTargetDir ?? null, buildUsesFlags: studio.analysis?.buildUsesFlags ?? null,
            copyHardcodedTarget: studio.analysis?.copyHardcodedTarget ?? null, staleTargetRisk: studio.analysis?.staleTargetRisk ?? null,
            fixedInSourceRevision: studio.fixedInSourceRevision || null, fixReportedAt: studio.fixReportedAt || null,
            integratedInDeclaredCandidate: integratedInCandidate, declaredCandidateRevision: latestCandidate?.revision || null,
            packageVerificationId: packageVerification?.id || null,
            respinHead: review.respin?.head || null, respinExactPinPending: review.respin?.exactPinPending ?? null,
            sourceUrl: review.sourceUrl, reviewRule: 'packaging review validated against observed repository files',
          },
        }));
      }
    }
    const notices = validation.noticesClaim;
    if (notices?.claim && notices.gapConfirmed !== false && !notices.resolvedByPolicy) {
      const licensing = notices.licensing || null;
      const evidence = [
        {
          label: `Packaging review for ${review.reviewedRawRevision || reviewedShort}: independent workspace notices/dependency coverage`,
          url: review.sourceUrl, sourceType: 'comment', sourceId: review.commentId, revision: reviewed, observedAt: review.reviewedAt,
          excerpt: notices.claim.summary,
        },
        ...(validation.evidence || []).filter((item) => /Cargo\.toml|about\.toml/.test(item.path || '')).map((item) => ({ ...item, sourceType: 'document', revision: reviewed })),
        ...(licensing?.policyDecisionRequired && review.respin?.sourceUrl ? [{
          label: `Respin licensing finding (${review.respin.reportedAt}): notice coverage incomplete pending policy decision for ${(licensing?.crates || []).join(', ') || 'affected dependencies'} (${(licensing?.licenses || []).join('/') || 'restricted license'})`,
          url: review.respin.sourceUrl, sourceType: 'comment', revision: review.respin.head || null, observedAt: review.respin.reportedAt,
          excerpt: licensing.summary,
        }] : []),
        ...(validation.licensingReviews || []).map((item) => ({
          label: `License review (${item.occurredAt}): ${item.identityVerified ? 'SPDX/checksum identity verified' : 'license evidence'}${item.policyStillPending ? ' · policy decision still pending with owner' : item.recommendation ? ' · narrow approval recommended' : ''}`,
          url: item.sourceUrl, sourceType: 'comment', sourceId: item.commentId, observedAt: item.occurredAt, excerpt: item.note,
        })),
      ];
      findings.push(makeFinding(model, now, {
        category: 'D12', severity: 'high', productKey: primaryKey(config),
        subjectKey: `d12:packaging-dependency-notices:${reviewed}`,
        title: `Release notice coverage gap: independent workspace dependency policy unresolved (${reviewedShort})`,
        summary: (() => {
          const workspacePath = notices.workspaceAbout?.workspacePath || 'the independent workspace';
          const licenses = licensing?.licenses?.length ? licensing.licenses : (notices.recordedOwnerApproval?.licenses || []);
          const crates = licensing?.crates?.length ? licensing.crates.map((crate) => `\`${crate}\``).join(' and ') : 'affected transitive dependencies';
          const rootFiles = (validation.evidence || []).filter((item) => /workspace|accepted licenses/i.test(item.label || '')).map((item) => item.label).slice(0, 2).join('; ');
          return `Packaging review validation at ${review.reviewedRawRevision || reviewedShort}: root workspace membership does not provide notice coverage for the independent workspace ${workspacePath}${notices.rootIncludesRune ? '' : ' (not included in root members)'}; the workspace manifest declares its own workspace profile (${notices.runeIsWorkspace ? 'detected' : 'not detected'}) and pins its dependency graph (${notices.runePinnedGit ? 'git dependency detected' : 'not detected'}). Root accepted licenses: ${notices.acceptedLicenses?.join(', ') || 'unknown'}; workspace license policy present: ${notices.runeAboutPresent ? (notices.runeAboutAcceptsBsl ? 'yes, accepts attention license' : 'yes, does not accept attention license') : 'not observed'}${rootFiles ? `. Evidence: ${rootFiles}` : ''}.${licensing?.policyDecisionRequired ? ` The respin update reports notice generation fails for ${crates}${licenses.length ? ` under ${licenses.join(' / ')}` : ''}, outside the project's accepted-license policy.` : ''}${notices.recordedOwnerApproval ? ` A recorded owner approval exists in comment ${notices.recordedOwnerApproval.commentId} by @${notices.recordedOwnerApproval.authorLogin || 'unknown'} via shared GitHub account (${notices.recordedOwnerApproval.provenance}${notices.recordedOwnerApproval.roleKey ? `; attribution ${notices.recordedOwnerApproval.roleKey}/${notices.recordedOwnerApproval.attributionConfidence || 'unknown'}` : ''}); RizzForge has not independently authenticated that the human owner authored it. Approval recognition: ${notices.releaseEngineeringRecognition?.commentId ? `comment ${notices.releaseEngineeringRecognition.commentId}` : 'not observed'}. Remaining implementation stages: configuration=${notices.configurationImplemented?.status || 'not_observed'}, notices=${notices.noticesGenerated?.status || 'not_observed'}, packaged notice verification=${notices.packagedNoticesVerified?.status || 'not_observed'}.` : (notices.ownerDecisionPending ? ' Owner policy decision is still pending; no recorded owner approval is observed.' : '')}`;
        })(),
        responsibleRoleKey: releaseRoleKey(config),
        evidence,
        revisions: [
          { sha: /^[0-9a-f]{40}$/.test(reviewed) ? reviewed : null, role: 'reviewed_revision' },
          ...(review.respin?.head ? [{ sha: /^[0-9a-f]{40}$/.test(review.respin.head) ? review.respin.head : null, role: 'respin_head' }] : []),
        ],
        confidence: notices.validated ? 'strongly_inferred' : 'tentative',
        confidenceRationale: notices.validated ? 'Workspace membership, independent manifest, pinned dependency graph and root license allowlist were inspected at the reviewed revision; licensing policy impact is reported by the respin update.' : 'Review is static and workspace/license files could not be fully validated from observed files.',
        suggestedResolution: (() => {
          const workspacePath = notices.workspaceAbout?.workspacePath || 'the independent workspace';
          const aboutPath = notices.workspaceAbout?.path || `${workspacePath}/about.toml`;
          const licenses = (notices.recordedOwnerApproval?.licenses || licensing?.licenses || []).join('/') || 'the required license';
          const crates = (licensing?.crates || []).join(', ') || 'affected dependencies';
          return notices.recordedOwnerApproval
            ? `Implement the recorded ${licenses} owner approval: update ${aboutPath} as required, generate dependency notices covering ${crates} and full license terms, integrate them into the package, and verify them in the extracted package. Preserve the recorded-approval provenance caveat until authenticated by governance if required.`
            : `The owner and the release role must decide the license policy for ${crates} in the independent workspace ${workspacePath} (update ${aboutPath} after review, choose an upstream optional dependency path, or exclude the workspace from the package), then generate and verify dependency notices for the actual packaged binary.`;
        })(),
        humanIntervention: notices.ownerDecisionPending === true,
        closureCondition: 'The license policy is approved (recorded or authenticated per governance), separate workspace dependency notices are generated and verified against the actual packaged binary (or the workspace is removed/excluded from the package), and packaged notice coverage is complete.',
        raw: {
          subtype: 'packaging_rune_notices', reviewId: review.id, reviewedRevision: reviewed, reviewedRawRevision: review.reviewedRawRevision,
          validationStatus: validation.validationStatus, claimStatus: notices.status,
          independentRuneWorkspace: notices.independentRuneWorkspace, runeIsWorkspace: notices.runeIsWorkspace,
          rootIncludesRune: notices.rootIncludesRune, runePinnedGit: notices.runePinnedGit,
          acceptedLicenses: notices.acceptedLicenses, runeAboutPresent: notices.runeAboutPresent,
          rootAboutCoversRune: notices.rootAboutCoversRune, licensing,
          policyDecisionRequired: notices.policyDecisionRequired, ownerDecisionPending: notices.ownerDecisionPending, implementationPending: notices.implementationPending,
          recordedOwnerApproval: notices.recordedOwnerApproval || null, releaseEngineeringRecognition: notices.releaseEngineeringRecognition || null,
          authenticatedOwnerAuthorization: notices.authenticatedOwnerAuthorization || null,
          configurationImplemented: notices.configurationImplemented || null, noticesGenerated: notices.noticesGenerated || null,
          packagedNoticesVerified: notices.packagedNoticesVerified || null, licensingStages: notices.licensingStages || null,
          sourceUrl: review.sourceUrl,
          licensingReviews: validation.licensingReviews || [],
          respinHead: review.respin?.head || null, respinExactPinPending: review.respin?.exactPinPending ?? null,
          reviewRule: 'packaging review validated against workspace manifests and license policy evidence',
        },
      }));
    }
  }
  // Confirmed private-artifact product defects and independent package-version discrepancies.
  for (const defect of model.productDefects || []) {
    if (!defect.confirmed || !defect.blocking || defect.resolved === true) continue;
    const revision = defect.revision || null;
    const artifacts = (model.releaseArtifacts || []).filter((artifact) => artifact.revision === revision || (artifact.defects || []).includes(defect.id));
    const artifact = artifacts[0] || null;
    const evidence = [
      { label: `Confirmed product defect (${defect.kind || 'defect'}): ${defect.summary?.slice(0, 240) || defect.title}`, url: defect.sourceUrl || null, sourceType: 'comment', sourceId: (defect.id || '').split(':').at(-1), revision, observedAt: defect.reportedAt },
      ...(artifact ? [{ label: `Private artifact ${artifact.name || 'package'} SHA-256 ${artifact.sha256}`, url: artifact.sourceUrl || null, sourceType: 'comment', sourceId: (artifact.id || '').split(':').at(-1), revision: artifact.revision, observedAt: artifact.reportedAt }] : []),
    ];
    findings.push(makeFinding(model, now, {
      category: 'D12', severity: 'high', productKey: primaryKey(config),
      subjectKey: `d12:product-defect:${revision || 'unknown'}:${defect.kind || 'defect'}`,
      title: `Confirmed product defect blocks candidate ${revision ? revision.slice(0, 12) : ''}: ${defect.title}`,
      summary: `A confirmed product defect was reported for ${revision ? `candidate ${revision.slice(0, 12)}` : 'the current candidate'}: ${defect.summary || defect.title}. ${artifact ? `A private artifact (${artifact.name}, SHA-256 ${artifact.sha256}) was packaged from source pin ${artifact.revision?.slice(0, 12) || 'unknown'}; its package manifest internal consistency was ${artifact.packageChecks?.manifestInternalConsistency ? `checked (${artifact.packageChecks.manifestEntries ?? 'all'} entries hash-match)` : 'not confirmed'}.` : ''} Full verification is ${defect.fullVerificationComplete ? 'reported complete' : 'incomplete/held pending respin'}; a replacement candidate is required and public release remains blocked. A private packaged artifact is not public-release or full-verification evidence.`,
      responsibleRoleKey: defect.responsibleRoleKey || assemblyRoleKey(config),
      evidence,
      revisions: [{ sha: revision, treeSha: defect.tree || null, role: 'defective_candidate' }, ...(artifact ? [{ sha: artifact.revision, treeSha: artifact.tree || null, role: 'private_artifact_source' }] : [])],
      confidence: 'confirmed',
      confidenceRationale: 'Confirmed by a verification report and/or explicit reproduction; private packaging evidence is tracked separately from verification applicability.',
      suggestedResolution: 'Fix the product defect in a replacement candidate revision, rebuild/repackage, and rerun exact-candidate verification; keep public release blocked until the replacement candidate is verified.',
      humanIntervention: false,
      closureCondition: 'The defect is fixed in a new declared candidate and exact-candidate verification confirms the fix; replacement package and verification evidence are observed.',
      raw: {
        subtype: 'artifact_product_defect', defectId: defect.id, defectKind: defect.kind, candidateRevision: revision, candidateTree: defect.tree || null,
        fullVerificationComplete: defect.fullVerificationComplete === true, replacementCandidateRequired: defect.replacementCandidateRequired === true,
        publicReleaseBlocked: defect.publicReleaseBlocked === true, sourceUrl: defect.sourceUrl,
        artifact: artifact ? { id: artifact.id, name: artifact.name, sha256: artifact.sha256, sourceRevision: artifact.revision, manifestChecked: artifact.packageChecks?.manifestInternalConsistency, manifestEntries: artifact.packageChecks?.manifestEntries, distribution: artifact.distribution, runtimeVerified: artifact.runtimeVerified } : null,
      },
    }));
  }
  for (const discrepancy of model.versionDiscrepancies || []) {
    if (discrepancy.resolved === true) continue;
    findings.push(makeFinding(model, now, {
      category: 'D12', severity: 'medium', productKey: primaryKey(config),
      subjectKey: `d12:independent-version:${discrepancy.packageName || 'package'}:${discrepancy.revision || 'current'}`,
      title: `Independent package ${discrepancy.packageName || 'package'} version ${discrepancy.packageVersion} differs from root workspace ${discrepancy.workspaceVersion}`,
      summary: `The independent ${discrepancy.component} package (${discrepancy.packageName}) still reports version ${discrepancy.packageVersion} while the root workspace reports ${discrepancy.workspaceVersion}. This is an independent package-version discrepancy, separate from the root workspace version bump; it requires a Windows integrator/source-assembly decision and does not by itself change the candidate's root version status.`,
      responsibleRoleKey: assemblyRoleKey(config),
      evidence: [{ label: 'Version discrepancy report', url: discrepancy.sourceUrl || null, sourceType: 'comment', sourceId: (discrepancy.id || '').split(':').at(-1), revision: discrepancy.revision, observedAt: discrepancy.reportedAt }],
      revisions: [{ sha: discrepancy.revision || null, role: 'candidate_with_independent_package_version' }],
      confidence: 'confirmed',
      confidenceRationale: 'Explicit observed version-check statement for the independent package alongside the workspace version.',
      suggestedResolution: `Decide and record the intended ${discrepancy.packageName} package version policy, update the independent package metadata in the next candidate if required, and keep this separate from workspace version checks.`,
      humanIntervention: false,
      closureCondition: `${discrepancy.packageName} reports a version consistent with the chosen release policy, or the integrator explicitly records why ${discrepancy.packageVersion} is expected.`,
      raw: { subtype: 'independent_package_version_discrepancy', component: discrepancy.component, packageName: discrepancy.packageName, packageVersion: discrepancy.packageVersion, workspaceVersion: discrepancy.workspaceVersion, candidateRevision: discrepancy.revision, sourceUrl: discrepancy.sourceUrl },
    }));
  }
  return findings;
}

export function detectD13(config, model, now) {
  const findings = [];
  const thresholdHours = config.stallHours || 24;
  const thresholdMs = thresholdHours * 3600_000;
  const explanationPattern = /\b(?:blocked|waiting|pending|parked|deferred|owner decision|on hold|dependency|expected duration|scheduled for|intentionally|keep open|preserve|superseded|inactive|paused)\b/i;
  const commentsByPull = new Map();
  for (const comment of model._comments || []) {
    if (!comment.pullNumber) continue;
    if (!commentsByPull.has(comment.pullNumber)) commentsByPull.set(comment.pullNumber, []);
    commentsByPull.get(comment.pullNumber).push(comment);
  }
  for (const pull of model.pulls || []) {
    if (pull.state !== 'open' || pull.merged) continue;
    const pullComments = commentsByPull.get(pull.number) || [];
    const lastTimes = [pull.updatedAt, pull.createdAt, ...pullComments.map((comment) => comment.createdAt)].filter(Boolean).map((value) => Date.parse(value)).filter(Number.isFinite);
    const lastActivity = lastTimes.length ? Math.max(...lastTimes) : null;
    if (!lastActivity) continue;
    const ageMs = now - lastActivity;
    if (ageMs <= thresholdMs) continue;
    const text = `${pull.title}\n${pull.body || ''}\n${pullComments.map((comment) => comment.body || '').join('\n')}`;
    if (explanationPattern.test(text)) continue;
    const hours = Math.round(ageMs / 3600_000);
    findings.push(makeFinding(model, now, {
      category: 'D13', severity: 'low', productKey: inferProductKey(config, `${pull.title} ${pull.headRef || ''}`, { branch: pull.headRef, fallback: primaryKey(config) }),
      subjectKey: `d13:pull:${pull.number}`,
      title: `Investigation candidate: PR #${pull.number} inactive for ${hours}h`,
      summary: `Open pull request #${pull.number} ('${pull.title}') has had no observed GitHub activity for about ${hours} hours (threshold ${thresholdHours}h) and no recorded explanation (blocked/waiting/parked/owner decision/scheduled) was found in its body or comments. This is an investigation candidate only: absence of GitHub activity does not prove an agent stopped working, and no failed/expired execution is known.`,
      responsibleRoleKey: pull.ownerRoleKey || null,
      evidence: [{
        label: `PR #${pull.number}: ${truncate(pull.title, 140)} (last observed ${new Date(lastActivity).toISOString()})`, url: pull.htmlUrl,
        sourceType: 'pull_request', sourceId: `pull:${pull.number}`, revision: pull.headSha, observedAt: new Date(lastActivity).toISOString(),
      }],
      revisions: [{ sha: pull.headSha || null, branch: pull.headRef || null, role: 'stalled_pr' }],
      confidence: 'tentative',
      confidenceRationale: 'Inactivity inferred only from observed GitHub timestamps; live execution state is unknown and no explicit failure/expiry is known.',
      suggestedResolution: `Check with the responsible role whether PR #${pull.number} is still active, close/defer it, or record the reason for the pause on the PR.`,
      humanIntervention: false,
      closureCondition: `New activity, a recorded explanation/blocker, or closure of PR #${pull.number} is observed.`,
      raw: { pullNumber: pull.number, lastActivityAt: new Date(lastActivity).toISOString(), inactiveHours: hours, thresholdHours },
    }));
  }
  for (const request of model.verificationRequests || []) {
    if (request.isClaim) {
      if (request.status !== 'claimed') continue;
      if (request.matchedVerificationId) continue;
      const at = request.claimedAt ? Date.parse(request.claimedAt) : null;
      if (!at || now - at <= thresholdMs) continue;
      const text = `${request.title} ${request.summary || ''}`;
      if (explanationPattern.test(text)) continue;
      const hours = Math.round((now - at) / 3600_000);
      findings.push(makeFinding(model, now, {
        category: 'D13', severity: 'low', productKey: request.productKey || null,
        subjectKey: `d13:claim:${request.id}`,
        title: `Investigation candidate: verification claim inactive for ${hours}h`,
        summary: `Verification claim "${request.title}" has had no matching completed result observed for about ${hours} hours (threshold ${thresholdHours}h) and no explanation was recorded. This is an investigation candidate; absence of a result does not prove the run stopped or failed.`,
        responsibleRoleKey: request.claimedByRoleKey || request.ownerRoleKey || null,
        evidence: [{
          label: `Verification claim: ${truncate(request.title, 160)}`, url: request.source?.url || null,
          sourceType: 'claim', sourceId: request.source?.id || request.id, revision: request.primaryRevision || null, observedAt: request.claimedAt,
        }],
        revisions: request.primaryRevision ? [{ sha: request.primaryRevision, role: 'claimed_target' }] : [],
        confidence: 'tentative', confidenceRationale: 'Based on observed claim time without an observed completion or explanation.',
        suggestedResolution: 'Ask the claiming role for status, or record why the verification is paused/canceled.',
        humanIntervention: false,
        closureCondition: 'A matching verification result, explanation/blocker, or cancellation is observed.',
        raw: { claimId: request.id, claimedAt: request.claimedAt, inactiveHours: hours, thresholdHours },
      }));
    }
  }
  for (const item of model.workItems || []) {
    if (!['active'].includes(item.state)) continue;
    const last = Date.parse(item.lastObservedAt || 0);
    if (!Number.isFinite(last) || now - last <= thresholdMs) continue;
    if (explanationPattern.test(`${item.title} ${item.summary || ''}`)) continue;
    const hours = Math.round((now - last) / 3600_000);
    findings.push(makeFinding(model, now, {
      category: 'D13', severity: 'low', productKey: item.productKey || null,
      subjectKey: `d13:work:${item.id}`,
      title: `Investigation candidate: ${item.cardId || item.id} active without observed activity for ${hours}h`,
      summary: `Work item ${item.cardId || item.id} ('${truncate(item.title, 140)}') is recorded active and has no observed mention for about ${hours} hours (threshold ${thresholdHours}h) with no explanation recorded. Investigation candidate only; no failed or expired execution is known.`,
      responsibleRoleKey: item.ownerRoleKey || null,
      evidence: [{ label: `${item.cardId || item.id}: ${truncate(item.title, 150)}`, url: item.sourceUrl || item.evidenceUrl || null, sourceType: 'work_item', sourceId: item.id, observedAt: item.lastObservedAt }],
      revisions: [],
      confidence: 'tentative', confidenceRationale: 'Ledger/comment mention timestamps only; absence of activity is not evidence of stopped execution.',
      suggestedResolution: `Confirm with the assigned worker/coordinator whether ${item.cardId || item.id} is still active; record a blocker/explanation or update the ledger state.`,
      humanIntervention: false,
      closureCondition: 'New observed activity/explanation is recorded or the work item leaves active state.',
      raw: { workItemId: item.id, lastObservedAt: item.lastObservedAt, inactiveHours: hours, thresholdHours },
    }));
  }
  return findings;
}

export function evaluateSources(config, sources, now) {
  const repoConfig = config.repositories[0] || {};
  const required = repoConfig.requiredSources || DEFAULT_REQUIRED_SOURCES;
  const sourceList = Array.isArray(sources) ? sources : [];
  const findSource = (name) => sourceList.find((source) => source.sourceType === name || source.sourceKey === name || String(source.sourceKey || '').endsWith(`:${name}`));
  const freshnessMsFor = name => Math.max(1, Number(repoConfig.sourceFreshnessMinutes?.[name] || config.freshnessMinutes || 30)) * 60_000;
  const problems = [];
  const statuses = new Map();
  for (const name of required) {
    const source = findSource(name);
    if (!source) {
      problems.push({ name, problem: 'unavailable', required: true, detail: 'no successful synchronization state has been recorded' });
      statuses.set(name, { name, ok: false, status: 'unavailable' });
      continue;
    }
    const status = source.status || 'pending';
    const checkTimes = [source.lastAttemptAt, source.lastSuccessAt, source.lastConditionalAt].map(v => v ? Date.parse(v) : NaN).filter(Number.isFinite);
    const lastChecked = checkTimes.length ? Math.max(...checkTimes) : null;
    if (['error', 'partial', 'pending'].includes(status)) {
      problems.push({
        name, problem: status === 'pending' ? 'never_succeeded' : status === 'error' ? 'failing' : 'incomplete',
        required: true, source, detail: source.errorCode || (source.details?.pending ? `incomplete coverage (${source.details.pending} pending)` : 'source synchronization did not complete'), lastSuccessAt: source.lastSuccessAt || null,
      });
      statuses.set(name, { name, ok: false, status, source });
      continue;
    }
    if (lastChecked === null || !Number.isFinite(lastChecked)) {
      problems.push({ name, problem: 'never_succeeded', required: true, source, detail: 'no successful or conditional-check timestamp', lastSuccessAt: null });
      statuses.set(name, { name, ok: false, status, source });
      continue;
    }
    const ageMs = now - lastChecked;
    const freshnessMs = freshnessMsFor(name);
    if (ageMs > freshnessMs) {
      problems.push({
        name, problem: 'stale', required: true, source, detail: `last check was ${Math.round(ageMs / 60000)} minutes ago (freshness threshold ${freshnessMs / 60000} minutes); local snapshot may be unchanged but upstream was not recently validated`,
        lastSuccessAt: source.lastSuccessAt || null, lastConditionalAt: source.lastConditionalAt || null, ageSeconds: Math.round(ageMs / 1000),
      });
      statuses.set(name, { name, ok: false, status: 'stale', source });
      continue;
    }
    statuses.set(name, { name, ok: true, status, source });
  }
  // Non-required sources that explicitly fail are still surfaced.
  for (const source of sourceList) {
    const type = source.sourceType || source.sourceKey;
    if (required.includes(type) || !type) continue;
    if (['error', 'partial'].includes(source.status)) {
      problems.push({ name: type, problem: source.status === 'error' ? 'failing' : 'incomplete', required: false, source, detail: source.errorCode || 'optional source failed', lastSuccessAt: source.lastSuccessAt || null });
    }
  }
  const coreOk = ['repo', 'branches', 'pulls', 'issues', 'issue_comments'].every((name) => statuses.get(name)?.ok);
  const docsOk = ['documents'].every((name) => statuses.get(name)?.ok);
  const commitsOk = ['commits'].every((name) => statuses.get(name)?.ok);
  const releasesOk = ['releases', 'tags'].every((name) => statuses.get(name)?.ok);
  const evaluatedCategories = {
    D01: coreOk && docsOk, D02: coreOk && docsOk, D03: coreOk && docsOk && commitsOk,
    D04: coreOk && commitsOk, D05: coreOk, D06: coreOk, D07: coreOk, D08: coreOk,
    D09: coreOk && docsOk && commitsOk, D10: coreOk && docsOk && commitsOk,
    D11: coreOk, D12: coreOk && docsOk && releasesOk, D13: coreOk, D14: true,
  };
  return {
    problems, statuses, evaluatedCategories,
    visibilityHealthy: problems.length === 0,
    freshnessMinutes: config.freshnessMinutes || 30,
  };
}

export function detectD14(config, model, now, sourceEvaluation) {
  const findings = [];
  const repoConfig = config.repositories[0] || {};
  for (const problem of sourceEvaluation.problems) {
    const ageSeconds = problem.ageSeconds || null;
    const summary = `Synchronization source '${problem.name}' is ${problem.problem.replace(/_/g, ' ')}${problem.detail ? `: ${problem.detail}` : ''}. Last successful sync: ${problem.lastSuccessAt || 'never observed'}. Rizzforge cannot claim the project is healthy or settled while evidence collection for this source is incomplete.`;
    findings.push(makeFinding(model, now, {
      category: 'D14', severity: problem.required ? 'high' : 'medium', productKey: null,
      subjectKey: `d14:${problem.name}`,
      title: `Coordination visibility failure: ${problem.name} is ${problem.problem.replace(/_/g, ' ')}`,
      summary,
      responsibleRoleKey: humanRoleKey(config),
      evidence: [{
        label: `Source ${problem.name} (${problem.problem})`, url: model.repository.htmlUrl, sourceType: 'sync_source',
        sourceId: problem.name, observedAt: problem.source?.lastAttemptAt || null,
        excerpt: truncate(problem.detail || '', 260),
      }],
      revisions: [],
      confidence: 'confirmed',
      confidenceRationale: 'Derived from durable synchronization state and freshness deadline.',
      suggestedResolution: `Check the read-only synchronization worker, credential/token availability, rate limits and network access; rerun synchronization and inspect source state for ${problem.name}. Do not rely on other findings as settled until the source is fresh and complete.`,
      humanIntervention: true,
      closureCondition: `Source '${problem.name}' completes a fresh, complete synchronization within the freshness window (last success newer than ${config.freshnessMinutes || 30} minutes) with no current error.`,
      raw: {
        source: problem.name, problem: problem.problem, required: problem.required,
        lastSuccessAt: problem.lastSuccessAt || null, lastAttemptAt: problem.source?.lastAttemptAt || null,
        errorCode: problem.source?.errorCode || null, ageSeconds,
        freshnessMinutes: config.freshnessMinutes || 30, visibilityHealthy: false,
      },
    }));
  }
  return findings;
}
