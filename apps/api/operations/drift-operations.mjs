// Deterministic reconciliation rules D05-D14 (ownership, handoffs, duplicate
// verification, documentation drift, shared interfaces, decisions, release
// candidate, stalled work and visibility failures).

import { classifyPaths, productsForBranch, repositoryList, trackedBranch } from './config.mjs';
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
  const tokens = [role.name.toLowerCase(), role.key.toLowerCase().replace(/-/g, ' ')];
  if (role.key === 'forge-shared-interface') tokens.push('shared forge interface', 'interface agent');
  if (role.key === 'forge-plugin') tokens.push('forge plugin', 'plugin agent');
  if (role.key === 'windows-verification') tokens.push('windows verification');
  if (role.key === 'release-engineering') tokens.push('release engineering');
  if (role.key === 'linux-coordinator') tokens.push('linux coordinator');
  if (role.key === 'windows-integrator') tokens.push('windows integrator');
  return tokens.some((token) => lower.includes(token));
}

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
  return 'rizzdaw-desktop';
}

export function detectD06(config, model, now) {
  const findings = [];
  for (const pull of model.pulls || []) {
    if (pull.state !== 'open' || pull.merged) continue;
    if (pull.ownerRoleKey && !['unknown', 'conflicting'].includes(pull.attribution?.confidence)) continue;
    const productKey = inferProductKey(config, `${pull.title} ${pull.headRef || ''}`, { branch: pull.headRef, fallback: 'rizzdaw-desktop' });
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
      category: 'D06', severity: 'low', productKey: inferProductKey(config, branch.name, { branch: branch.name, fallback: 'rizzdaw-desktop' }),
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
      category: 'D07', severity: 'medium', productKey: 'rizzdaw-desktop',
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
      category: 'D09', severity: 'medium', productKey: items.some((item) => item.pin.branch.includes('forge')) ? 'forge-vst3' : 'rizzdaw-desktop',
      subjectKey: `d09:${key}`,
      title: `Stale development documentation: ${first.docPath} pins active branches behind observed heads`,
      summary: `${first.docPath} (${first.docRef}) still presents current/active branch pins that differ from the observed branch heads: ${lines.join(' | ')}. Historical baselines and published controls are excluded from this check; only active pins are compared.`,
      responsibleRoleKey: items.some((item) => /forge/i.test(item.pin.branch)) ? 'forge-plugin' : (first.docPath.includes('readiness') ? 'release-engineering' : 'linux-coordinator'),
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
        title: `Shared Forge interface drift: ${candidate.branch.name} changes ${surface.name} without consumer compatibility evidence`,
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
            label: `Forge consumer gate: ${surface.gateDocument}`, url: `${model.repository.htmlUrl}/blob/${encodeURIComponent(candidate.branch.name)}/${surface.gateDocument}`,
            sourceType: 'document', sourceId: surface.gateDocument, revision: null, observedAt: null,
          }] : []),
        ],
        revisions: [
          ...net.map((item) => ({ sha: item.commit.sha, treeSha: item.commit.treeSha || null, branch: candidate.branch.name, role: 'shared_interface_change' })),
          { sha: headSha, treeSha: headTree, branch: candidate.branch.name, role: 'branch_head' },
        ],
        confidence: 'strongly_inferred',
        confidenceRationale: 'Net shared-surface commits were reconstructed from observed commit metadata with revert pairs excluded; no consumer-gate receipt or joint-check result covers the head.',
        suggestedResolution: `Run the shared Forge consumer gate on the exact combined head/tree (${(surface.gateCommands || []).join('; ')}), include both ${surface.consumers.join(' and ')}, publish the receipt/evidence, or revert/defer the shared-interface change.`,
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
      category: 'D11', severity: 'high', productKey: 'rizzdaw-desktop',
      subjectKey: `d11:${topic}:${decisions.map((decision) => decision.id).sort().join('+')}`,
      title: `Conflicting decisions: ${topic.replace(/-/g, ' ')}`,
      summary: `Authoritative/apparently authoritative instructions disagree on ${topic.replace(/-/g, ' ')} (values: ${values.join(' vs ')}). Neither later record marks the other as superseded. Both are preserved for human review; the system does not select one. Decisions: ${decisions.map((decision) => `${decision.title} [${decision.roleKey || 'unknown'} · ${decision.decidedAt || 'unknown time'}]`).join('; ')}.`,
      responsibleRoleKey: 'human-owner',
      evidence: decisions.map((decision) => ({
        label: `Decision: ${truncate(decision.title, 150)}`, url: decision.sourceUrl, sourceType: 'decision',
        sourceId: decision.sourceId || decision.id, observedAt: decision.decidedAt || decision.requestedAt || null,
        excerpt: truncate(decision.text, 260),
      })),
      revisions: [],
      confidence: decisions.every((decision) => decision.roleKey === 'human-owner' && decision.kind === 'owner_directive') ? 'strongly_inferred' : 'tentative',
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
    const release = product.release || (product.key === 'rizzdaw-desktop' ? model.release : null);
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
      responsibleRoleKey: 'windows-integrator',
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
      category: 'D13', severity: 'low', productKey: inferProductKey(config, `${pull.title} ${pull.headRef || ''}`, { branch: pull.headRef, fallback: 'rizzdaw-desktop' }),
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
  const freshnessMs = (config.freshnessMinutes || 30) * 60_000;
  const problems = [];
  const statuses = new Map();
  for (const name of required) {
    const source = findSource(name);
    if (!source) {
      problems.push({ name, problem: 'unavailable', required: true, detail: 'no successful synchronization state has been recorded' });
      statuses.set(name, { name, ok: false, status: 'unavailable' });
      continue;
    }
    const lastSuccess = source.lastSuccessAt ? Date.parse(source.lastSuccessAt) : null;
    const lastAttempt = source.lastAttemptAt ? Date.parse(source.lastAttemptAt) : null;
    const status = source.status || 'pending';
    if (['error', 'partial', 'pending'].includes(status)) {
      problems.push({
        name, problem: status === 'pending' ? 'never_succeeded' : status === 'error' ? 'failing' : 'incomplete',
        required: true, source, detail: source.errorCode || 'source synchronization did not complete', lastSuccessAt: source.lastSuccessAt || null,
      });
      statuses.set(name, { name, ok: false, status, source });
      continue;
    }
    if (lastSuccess === null || !Number.isFinite(lastSuccess)) {
      problems.push({ name, problem: 'never_succeeded', required: true, source, detail: 'no successful completion timestamp', lastSuccessAt: null });
      statuses.set(name, { name, ok: false, status, source });
      continue;
    }
    const ageMs = now - lastSuccess;
    if (ageMs > freshnessMs) {
      problems.push({
        name, problem: 'stale', required: true, source, detail: `last successful sync was ${Math.round(ageMs / 60000)} minutes ago (freshness threshold ${config.freshnessMinutes || 30} minutes)`,
        lastSuccessAt: source.lastSuccessAt, ageSeconds: Math.round(ageMs / 1000),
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
      category: 'D14', severity: problem.required ? 'high' : 'medium', productKey: 'rizzdaw-desktop',
      subjectKey: `d14:${problem.name}`,
      title: `Coordination visibility failure: ${problem.name} is ${problem.problem.replace(/_/g, ' ')}`,
      summary,
      responsibleRoleKey: 'human-owner',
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
