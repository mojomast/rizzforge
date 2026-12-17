// Deterministic reconciliation rules D01-D04 (coordination, verification evidence,
// release gates and unverified production changes).

import { classifyPaths, independentProducts, primaryProductKey, repositoryList, roleProductKeys, trackedBranch } from './config.mjs';
import { sha256, truncate } from './evidence.mjs';
import { requestMatchScore } from './extract.mjs';
import { branchNameFromText, tokenSet, topicOverlap, verificationCoversGroup } from './parsing.mjs';

export function dedupeEvidence(items) {
  const seen = new Set();
  const out = [];
  for (const item of items.filter(Boolean)) {
    const key = `${item.url || ''}|${item.label || ''}|${item.sourceId || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      label: truncate(item.label || item.url || 'evidence', 220),
      url: item.url || null,
      sourceType: item.sourceType || null,
      sourceId: item.sourceId || null,
      revision: item.revision || null,
      observedAt: item.observedAt || null,
      excerpt: item.excerpt ? truncate(item.excerpt, 300) : null,
    });
  }
  return out.slice(0, 24);
}

export function dedupeRevisions(items) {
  const seen = new Set();
  const out = [];
  for (const item of items.filter(Boolean)) {
    const normalized = typeof item === 'string' ? { sha: item } : item;
    const sha = normalized.sha || null;
    const branch = normalized.branch || null;
    const role = normalized.role || null;
    const treeSha = normalized.treeSha || null;
    const key = `${sha}|${branch}|${role}|${treeSha}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ sha, branch, role, treeSha });
  }
  return out.slice(0, 24);
}

export function makeFinding(model, now, data) {
  const subjectKey = String(data.subjectKey);
  const id = `F-${sha256(`${model.repository.id}|${data.category}|${subjectKey}`).slice(0, 12)}`;
  const evidence = dedupeEvidence(data.evidence || []);
  const revisions = dedupeRevisions(data.revisions || []);
  const finding = {
    id, category: data.category, severity: data.severity || 'medium', productKey: data.productKey || null,
    subjectKey, title: truncate(data.title, 260), summary: truncate(data.summary, 1600),
    responsibleRoleKey: data.responsibleRoleKey || null, evidence, revisions,
    confidence: data.confidence || 'strongly_inferred',
    confidenceRationale: data.confidenceRationale || null,
    suggestedResolution: truncate(data.suggestedResolution || 'Review the linked evidence and reconcile the records.', 600),
    humanIntervention: data.humanIntervention === true,
    closureCondition: truncate(data.closureCondition || 'The inconsistency is removed in authoritative sources and re-observed.', 500),
    raw: data.raw || {},
  };
  finding.evidenceHash = sha256({
    category: finding.category, subjectKey, title: finding.title, summary: finding.summary,
    evidence: finding.evidence.map((item) => [item.url, item.label, item.revision]),
    revisions: finding.revisions, confidence: finding.confidence, closureCondition: finding.closureCondition,
  });
  return finding;
}

function representativeRequestTitle(request) {
  return (request.title || '').replace(/\s+/g, ' ').trim();
}

function verificationRef(verification) {
  return {
    id: verification.id, title: verification.title, result: verification.result, platform: verification.platform,
    revision: verification.primaryRevision || verification.sourceRevision || null, treeSha: verification.treeSha || null,
    counts: verification.counts || null, occurredAt: verification.occurredAt || null,
    sourceUrl: verification.source?.url || null,
  };
}

export function detectD01(config, model, now) {
  const groups = new Map();
  for (const request of model.verificationRequests || []) {
    if (request.isClaim || request.isCommentRequest) continue;
    if (!['open', 'in_progress', 'pending', 'blocked'].includes(request.status)) continue;
    const matched = request.matchedVerification;
    if (!matched || !['passed', 'failed'].includes(matched.result)) continue;
    const matchKey = request.primaryRevision || request.primaryBranch || matched.id;
    const key = `${request.productKey || 'unknown'}:${matchKey}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(request);
  }
  const findings = [];
  for (const [key, requests] of groups.entries()) {
    const first = requests[0];
    const mvs = requests.map((request) => request.matchedVerification).filter(Boolean);
    const matched = mvs[0];
    const revisionExact = Boolean(first.primaryRevision && matched.revision === first.primaryRevision);
    const statuses = [...new Set(requests.map((request) => `${request.sourceStatus || request.status}${request.status !== request.sourceStatus ? ` (${request.status})` : ''}`))];
    const titles = requests.map(representativeRequestTitle).filter(Boolean);
    const partial = mvs.some((item) => item.satisfaction === 'partial');
    const uncovered = [...new Set(mvs.flatMap((item) => item.uncoveredGroups || []))];
    const covered = [...new Set(mvs.flatMap((item) => item.coveredGroups || []))];
    const evidence = [
      ...requests.flatMap((request) => {
        const items = [];
        const sourceUrl = request.source?.url || request.evidence?.[0]?.url || null;
        if (sourceUrl) items.push({
          label: `Stale status ${request.sourceStatus || request.status}: ${truncate(request.requirementId || request.id, 120)}`,
          url: sourceUrl, sourceType: request.source?.type || 'document', sourceId: request.source?.id || request.id,
          revision: request.primaryRevision || null, observedAt: request.requestedAt || null, excerpt: truncate(request.title, 240),
        });
        for (const item of (request.evidence || []).slice(0, 2)) items.push({ ...item, sourceType: 'reference' });
        return items;
      }),
      ...mvs.map((mv) => ({
        label: `Matching verification: ${mv.result} · ${mv.platform}${mv.counts?.passed != null ? ` · ${mv.counts.passed}${mv.counts.total != null ? `/${mv.counts.total}` : ''} passed` : ''} · ${String(mv.revision || '').slice(0, 12)}`,
        url: mv.sourceUrl, sourceType: 'verification', sourceId: mv.id, revision: mv.revision, observedAt: mv.occurredAt,
      })),
    ];
    const revisionText = matched.revision ? `revision ${matched.revision.slice(0, 12)}` : (matched.treeSha ? `tree ${matched.treeSha.slice(0, 12)}` : 'matched scope');
    const summaryParts = [
      `${requests.length} verification record${requests.length === 1 ? '' : 's'} still marked ${statuses.join(', ')} but a matching completed ${matched.result} result exists (${matched.platform}${matched.counts?.passed != null ? `, ${matched.counts.passed}${matched.counts.total != null ? `/${matched.counts.total}` : ''} passed` : ''}, ${revisionText}).`,
      `Requests: ${titles.slice(0, 4).join('; ')}.`,
    ];
    if (partial) summaryParts.push(`The matching evidence covers ${covered.join(', ') || 'part of the request'} but leaves ${uncovered.join(', ') || 'some required scope'} uncovered; this is a candidate for a status/scope update, not automatic gate satisfaction.`);
    else summaryParts.push('The documented verification scope appears covered; update the stale status or record why the result does not apply.');
    findings.push(makeFinding(model, now, {
      category: 'D01', severity: requests.some((request) => request.gateType === 'existing_gate' || request.status === 'blocked') ? 'high' : 'medium',
      productKey: first.productKey || null,
      subjectKey: `d01:${key}`,
      title: `Stale verification status: ${truncate(titles[0] || 'verification request', 150)}`,
      summary: summaryParts.join(' '),
      responsibleRoleKey: first.ownerRoleKey || matched.roleKey || null,
      evidence, revisions: [
        ...requests.map((request) => ({ sha: request.primaryRevision || null, branch: request.primaryBranch || request.linkedBranch || null, role: 'requested' })),
        { sha: matched.revision || null, treeSha: matched.treeSha || null, role: 'verified' },
      ],
      confidence: matched.satisfaction === 'full' && (revisionExact || matched.counts?.passed != null) ? 'strongly_inferred' : 'tentative',
      confidenceRationale: revisionExact ? 'Matched exact revision and verification result.' : 'Matched by branch/topic and result; confirm applicability before closing.',
      suggestedResolution: `Update ${[...new Set(requests.map((request) => request.requirementId || request.id))].join(', ')} to the observed outcome and link ${matched.sourceUrl || 'the verification evidence'}; if scope only partially matches, narrow or replace the requirement.`,
      humanIntervention: false,
      closureCondition: `All matching request statuses for ${key} are updated to completed/failed/superseded with evidence for ${matched.revision || 'the matched scope'}, or the records are superseded by a new request.`,
      raw: {
        requestIds: requests.map((request) => request.id), matchKey: key, matchedVerification: matched,
        coveredGroups: covered, uncoveredGroups: uncovered, sourceStatuses: statuses, candidateForClosure: true,
      },
    }));
  }
  return findings;
}

export function detectD02(config, model, now) {
  const groups = new Map();
  for (const gate of model.releaseBlockers || []) {
    if (['passed', 'closed', 'done', 'resolved', 'explicitly_deferred'].includes(gate.status)) continue;
    const requestLike = {
      title: gate.title, requiredVerification: gate.requiredVerification || '', resolution: gate.resolution || '',
      impact: gate.impact || '', evidence: gate.evidence || [], productKey: gate.productKey,
      primaryRevision: gate.primaryRevision || null, primaryBranch: gate.linkedBranch || null,
      searchText: gate.searchText || '',
    };
    const matches = [];
    for (const verification of model.verifications || []) {
      if (verification.result !== 'passed' || verification.isDocOnly) continue;
      const match = requestMatchScore(requestLike, verification, config);
      if (match) matches.push({ verification, match });
    }
    matches.sort((a, b) => b.match.score - a.match.score || String(b.verification.occurredAt || '').localeCompare(String(a.verification.occurredAt || '')));
    const best = matches[0];
    if (!best) continue;
    const groupKey = `${gate.productKey || 'unknown'}:${best.verification.id}:${best.match.coveredGroups.slice().sort().join(',')}`;
    if (!groups.has(groupKey)) groups.set(groupKey, { gates: [], matches: [] });
    groups.get(groupKey).gates.push(gate);
    groups.get(groupKey).matches.push(best);
  }
  const findings = [];
  for (const [groupKey, group] of groups.entries()) {
    const firstMatch = group.matches[0];
    const verification = firstMatch.verification;
    const match = firstMatch.match;
    const covered = [...new Set(group.matches.flatMap((item) => item.match.coveredGroups))];
    const uncovered = [...new Set(group.matches.flatMap((item) => item.match.uncoveredGroups))];
    const gates = group.gates;
    const gateIds = [...new Set(gates.map((gate) => gate.id))];
    const records = gates.map((gate) => `${gate.id} (${gate.status})`);
    const revisionExact = gates.some((gate) => gate.primaryRevision && (
      [verification.primaryRevision, verification.sourceRevision, ...(verification.mergeParents || [])].includes(gate.primaryRevision)));
    const partial = uncovered.length > 0 || match.satisfaction === 'partial';
    const countsText = verification.counts?.passed != null
      ? `${verification.counts.passed}${verification.counts.total != null ? `/${verification.counts.total}` : ''} passed` : verification.result;
    const evidence = [
      ...gates.flatMap((gate) => {
        const list = [];
        if (gate.docUrl) list.push({
          label: `Stale ${gate.gateType.replace(/_/g, ' ')}: ${gate.id} (${gate.status})`, url: gate.docUrl,
          sourceType: 'document', sourceId: gate.sourceId, revision: gate.docRefSha || null,
          observedAt: gate.docGeneratedAt || null, excerpt: truncate(gate.title, 260),
        });
        for (const item of (gate.evidence || []).slice(0, 2)) list.push({ ...item, sourceType: 'reference' });
        return list;
      }),
      {
        label: `Matching verification: ${verification.result} · ${verification.platform} · ${countsText} · ${String(verification.primaryRevision || '').slice(0, 12)}${verification.treeSha ? ` · tree ${verification.treeSha.slice(0, 12)}` : ''}`,
        url: verification.source?.url || null, sourceType: 'verification', sourceId: verification.id,
        revision: verification.primaryRevision || null, observedAt: verification.occurredAt || null,
      },
    ];
    const summaryParts = [
      `${gates.length} readiness record${gates.length === 1 ? '' : 's'} still ${gates.length === 1 ? 'describes' : 'describe'} an issue as open (${records.join(', ')}), but matching passed verification exists: ${verification.title} (${verification.platform}, ${countsText}, revision ${String(verification.primaryRevision || '').slice(0, 12) || 'unknown'}).`,
    ];
    if (partial) {
      summaryParts.push(`Candidate for closure of covered scope (${covered.join(', ') || 'automated checks'}) — NOT a fully satisfied release gate: uncovered scope remains (${uncovered.join(', ') || 'manual/owner checks'}). Keep the remaining manual/hardware/interactive checks open and separate.`);
    } else {
      summaryParts.push('Candidate for closure: the evidence appears to cover the documented scope, but the release gate remains open until the owner/role confirms the status update and any manual checks.');
    }
    const independentKeys = new Set(independentProducts(config).map((product) => product.key));
    const independentGate = gates.some((gate) => independentKeys.has(gate.productKey) || gate.productKey === verification.productKey && independentKeys.has(verification.productKey));
    if (independentGate) {
      const product = (config.products || []).find((item) => independentKeys.has(item.key));
      summaryParts.push(`${product?.name || 'This product'} is tracked as an independent product; evidence here does not by itself satisfy ${config.products?.find((item) => item.independent !== true)?.name || 'primary product'} release gates.`);
    }
    if (gates.some((gate) => /still needs|not yet|remains?|in progress/i.test(`${gate.title} ${gate.impact || ''}`)) && verification.primaryRevision) {
      summaryParts.push(`Evidence is tied to revision ${verification.primaryRevision.slice(0, 12)}${verification.treeSha ? ` (tree ${verification.treeSha.slice(0, 12)})` : ''}; any newer production changes need fresh applicable evidence.`);
    }
    findings.push(makeFinding(model, now, {
      category: 'D02', severity: gates.some((gate) => gate.gateType === 'release_blocker' || gate.gateType === 'existing_gate' || gate.status === 'blocked') ? 'high' : 'medium',
      productKey: gates[0].productKey || verification.productKey || null,
      subjectKey: `d02:${groupKey}`,
      title: gates.length === 1
        ? `Stale ${gates[0].gateType === 'release_blocker' ? 'release blocker' : gates[0].gateType.replace(/_/g, ' ')}: ${truncate(gates[0].title, 140)}`
        : `Stale release readiness records (${gates.length}) have matching evidence`,
      summary: summaryParts.join(' '),
      responsibleRoleKey: gates[0].ownerRoleKey || verification.roleKey || null,
      evidence, revisions: [
        ...gates.map((gate) => ({ sha: gate.primaryRevision || null, branch: gate.linkedBranch || null, role: 'documented' })),
        { sha: verification.primaryRevision || null, treeSha: verification.treeSha || null, role: 'verified', branch: verification.branch || null },
        ...(verification.mergeParents || []).map((sha) => ({ sha, role: 'merge_parent' })),
      ],
      confidence: revisionExact || match.score >= 5 ? 'strongly_inferred' : 'tentative',
      confidenceRationale: revisionExact ? 'Verification covers the exact revision referenced by the gate.' : 'Matched by scope keywords, owner role and verification counts; confirm the release scope.',
      suggestedResolution: `Update ${gateIds.join(', ')} with the observed result and link ${verification.source?.url || 'the verification'}; if only part of the gate is covered, split off the remaining ${uncovered.join(', ') || 'manual checks'} with named owners instead of leaving stale pending wording.`,
      humanIntervention: true,
      closureCondition: `The affected readiness records are closed/passed with the verified scope and revision, or narrowed to explicitly retain only the uncovered scope (${uncovered.join(', ') || 'remaining manual checks'}).`,
      raw: {
        gateIds, matchedVerificationId: verification.id, coveredGroups: covered, uncoveredGroups: uncovered,
        satisfaction: partial ? 'partial' : 'full', candidateForClosure: true, gateSatisfied: false,
        matchedVerification: verificationRef(verification),
      },
    }));
  }
  // Stale candidate/version readiness actions contradicted by a later candidate declaration.
  const latestCandidate = model.latestCandidate || null;
  const primaryKey = primaryProductKey(config);
  const desktopRelease = model.release || (model.products || []).find((product) => product.key === primaryKey)?.release || null;
  const desktopProduct = (model.products || []).find((product) => product.key === primaryKey) || null;
  const manifestCandidate = desktopRelease?.candidateSourceRevision || desktopProduct?.candidateRevision || null;
  const manifestRoleKey = (config.roles || []).find((role) => role.manifestReconciliation === true || role.requestTriage === true)?.key || (config.roles || []).find((role) => role.canActOnRelease === true)?.key || null;
  if (latestCandidate && latestCandidate.revision) {
    const openDesktopGates = (model.releaseBlockers || []).filter((gate) =>
      (gate.productKey || primaryKey) === primaryKey && gate.gateType === 'release_blocker' &&
      !['passed', 'closed', 'done', 'resolved', 'explicitly_deferred'].includes(gate.status));
    const candidateGates = openDesktopGates.filter((gate) => /candidate[-_ ]not[-_ ]selected|no .*candidate.*selected/i.test(`${gate.id} ${gate.title}`));
    const versionGates = openDesktopGates.filter((gate) => /version[-_ ]not[-_ ]bumped|version.*not.*bumped/i.test(`${gate.id} ${gate.title}`));
    const coveredGates = [];
    if (manifestCandidate !== latestCandidate.revision) coveredGates.push(...candidateGates);
    if (latestCandidate.versionBumped && manifestCandidate !== latestCandidate.revision) coveredGates.push(...versionGates);
    const uniqueCovered = [...new Map(coveredGates.map((gate) => [gate.id, gate])).values()];
    if (uniqueCovered.length) {
      const manifestGeneratedAt = desktopRelease?.generatedAt || desktopProduct?.generatedAt || null;
      const candidateShort = latestCandidate.revision.slice(0, 12);
      const coveredVersion = uniqueCovered.some((gate) => versionGates.some((item) => item.id === gate.id));
      const coveredCandidate = uniqueCovered.some((gate) => candidateGates.some((item) => item.id === gate.id));
      const evidence = [
        {
          label: `Candidate declared: ${latestCandidate.branch || 'branch unknown'} @ ${candidateShort}${latestCandidate.tree ? ` (tree ${latestCandidate.tree.slice(0, 12)})` : ''}`,
          url: latestCandidate.sourceUrl, sourceType: 'comment', sourceId: latestCandidate.commentId,
          revision: latestCandidate.revision, observedAt: latestCandidate.declaredAt,
          excerpt: `Version ${latestCandidate.version || 'unknown'}; frontend ${latestCandidate.frontend || 'unspecified'}; version bumped: ${latestCandidate.versionBumped ? 'yes' : 'no'}`,
        },
        ...uniqueCovered.map((gate) => ({
          label: `Stale readiness blocker: ${gate.id} (${gate.status})${manifestGeneratedAt ? ` · manifest generated ${manifestGeneratedAt}` : ''}`,
          url: gate.docUrl || desktopRelease?.docUrl || gate.evidence?.[0]?.url || null,
          sourceType: 'document', sourceId: gate.sourceId, revision: gate.docRefSha || null,
          observedAt: gate.docGeneratedAt || manifestGeneratedAt, excerpt: truncate(gate.title, 220),
        })),
      ];
      const summaryParts = [
        `Candidate ${candidateShort}${latestCandidate.tree ? ` (tree ${latestCandidate.tree.slice(0, 12)})` : ''} was declared at ${latestCandidate.declaredAt} on ${latestCandidate.branch || 'an unknown branch'}${latestCandidate.version ? ` for intended version ${latestCandidate.version}` : ''}${latestCandidate.versionBumped ? ' with an in-candidate version bump' : ''}.`,
        `The readiness manifest${manifestGeneratedAt ? ` generated at ${manifestGeneratedAt}` : ''} still records candidate_source_revision=${manifestCandidate ? manifestCandidate.slice(0, 12) : 'not set'} and lists ${uniqueCovered.map((gate) => `${gate.id} (${gate.status})`).join(', ')} as outstanding.`,
        `Candidate for closure of these${uniqueCovered.length === 1 ? '' : ' bookkeeping'} gate${uniqueCovered.length === 1 ? '' : 's'} (${[coveredCandidate ? 'candidate selected' : null, coveredVersion ? 'version bumped' : null].filter(Boolean).join(', ')}) — NOT a release-ready verdict: candidate gate verification, packaging and manual/hardware evidence still remain separate.`,
      ];
      findings.push(makeFinding(model, now, {
        category: 'D02', severity: 'high', productKey: primaryKey,
        subjectKey: `d02:${primaryKey}:candidate-declaration:${latestCandidate.revision}`,
        title: uniqueCovered.length > 1
          ? `Stale release blockers: candidate ${candidateShort} declared and version bumped, but readiness manifest still lists both outstanding`
          : `Stale release blocker: readiness manifest still lists ${uniqueCovered[0].id} despite declared candidate ${candidateShort}`,
        summary: summaryParts.join(' '),
        responsibleRoleKey: manifestRoleKey,
        evidence,
        revisions: [
          { sha: latestCandidate.revision, treeSha: latestCandidate.tree || null, branch: latestCandidate.branch || null, role: 'declared_candidate' },
          ...(latestCandidate.includedRevisions || []).filter((item) => item.revision).slice(0, 8).map((item) => ({ sha: item.revision, branch: item.branch, role: 'declared_parent' })),
        ],
        confidence: latestCandidate.confidence === 'confirmed' ? 'strongly_inferred' : (latestCandidate.roleKey ? 'strongly_inferred' : 'tentative'),
        confidenceRationale: 'Candidate declaration comment explicitly names the candidate commit/tree and version status; the readiness manifest still lists the contradictory blocked actions.',
        suggestedResolution: `Regenerate the readiness manifest from the declared candidate ${candidateShort}${latestCandidate.tree ? ` / tree ${latestCandidate.tree.slice(0, 12)}` : ''}: set release.candidate_source_revision and candidate_tree, record intended frontend ${latestCandidate.frontend || 'decision'}, and close ${uniqueCovered.map((gate) => gate.id).join(', ')} while keeping the remaining candidate verification, packaging and manual gates open.`,
        humanIntervention: true,
        closureCondition: `The authoritative readiness manifest records candidate_source_revision ${latestCandidate.revision}${latestCandidate.tree ? ` / candidate_tree ${latestCandidate.tree}` : ''}${coveredVersion ? ' and version bump evidence' : ''}, and ${uniqueCovered.map((gate) => gate.id).join(', ')} are no longer outstanding.`,
        raw: {
          gateIds: uniqueCovered.map((gate) => gate.id), coveredGroups: [coveredCandidate ? 'candidate_declared' : null, coveredVersion ? 'version_bumped' : null].filter(Boolean),
          uncoveredGroups: ['candidate_gate_verification', 'packaging', 'manual_checks'], satisfaction: 'full', candidateForClosure: true, gateSatisfied: false,
          candidateRevision: latestCandidate.revision, candidateTree: latestCandidate.tree, version: latestCandidate.version,
          frontend: latestCandidate.frontend, versionBumped: latestCandidate.versionBumped, manifestCandidate, manifestGeneratedAt,
          sourceUrl: latestCandidate.sourceUrl,
        },
      }));
    }
  }
  return findings;
}

function scopeDefectResolved(config, model, defect) {
  const resolutions = (model.reportingResolutions || []).filter((resolution) =>
    !resolution.occurredAt || !defect.detectedAt || Date.parse(resolution.occurredAt) >= Date.parse(defect.detectedAt));
  if (!resolutions.length) return null;
  const defectTokens = tokenSet(`${defect.title} ${defect.summary} ${defect.rawText}`);
  const sorted = resolutions.slice().sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)));
  const scopePatterns = (config?.conventions?.verification?.reportingDefect?.scopePatterns || ['parity-report', 'reporting defect']).map((pattern) => { try { return new RegExp(pattern, 'i'); } catch { return null; } }).filter(Boolean);
  for (const resolution of sorted) {
    const text = `${resolution.summary} ${resolution.rawText || ''}`;
    const overlap = topicOverlap(defectTokens, tokenSet(text));
    if (overlap.length >= 2 || scopePatterns.some((pattern) => pattern.test(text))) return resolution;
  }
  return null;
}

export function detectD03(config, model, now) {
  const findings = [];
  const activeDefects = [];
  for (const defect of model.reportingDefects || []) {
    if (scopeDefectResolved(config, model, defect)) continue;
    activeDefects.push(defect);
  }
  const grouped = new Map();
  for (const defect of activeDefects) {
    const key = defect.productKey || independentProducts(config)[0]?.key || primaryProductKey(config);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(defect);
  }
  for (const [productKey, defects] of grouped.entries()) {
    const first = defects[0];
    findings.push(makeFinding(model, now, {
      category: 'D03', severity: 'high', productKey,
      subjectKey: 'd03:parity-report-os-coverage',
      title: 'Verification scope mismatch: Windows parity report claimed Linux-only tests were covered',
      summary: `Windows verification at revision ${String(first.revision || '').slice(0, 12)}${first.treeSha ? ` (tree ${first.treeSha.slice(0, 12)})` : ''} reported a Test-Reporting Finding: the generated forge-parity-report.json still marked Linux-only bundle/DLL tests as covered by the enclosing cargo test command even though those tests were not compiled or executed on Windows. ${defects.length > 1 ? `${defects.length} reports show the same scope mismatch.` : ''} A later correction/retest has not been observed in the supplied evidence.`,
      responsibleRoleKey: first.roleKey || (config.roles || []).find((role) => roleProductKeys(config, role.key).includes(productKey))?.key || null,
      evidence: defects.map((defect) => ({
        label: `Scope defect observed in verification at ${String(defect.revision || '').slice(0, 12)}`,
        url: defect.sourceUrl, sourceType: 'verification', sourceId: defect.detectedByComment,
        revision: defect.revision, observedAt: defect.detectedAt, excerpt: defect.summary,
      })),
      revisions: defects.map((defect) => ({ sha: defect.revision || null, treeSha: defect.treeSha || null, role: 'defective_report' })),
      confidence: 'strongly_inferred',
      confidenceRationale: 'Explicit finding logged in the Windows verification report and repeated in the ownership map; correction not yet observed.',
      suggestedResolution: 'Correct the parity report classification per target OS (Linux-only harnesses must be not_run/filtered on Windows), then publish a focused retest or correction comment linked to the finding.',
      humanIntervention: false,
      closureCondition: 'A later verification retest or correction explicitly reports Linux-only harnesses as filtered/not_run on Windows and removes the unconditional compiled-coverage claim for the affected pin.',
      raw: { defectIds: defects.map((defect) => defect.id), detectedByComment: first.detectedByComment, verifiedRevision: first.revision },
    }));
  }
  // A report cited as evidence for a different OS/revision than it verified.
  const verificationByComment = new Map();
  for (const verification of model.verifications || []) {
    if (verification.source?.type === 'comment') verificationByComment.set(String(verification.source.id), verification);
  }
  const citationMismatches = new Map();
  const checkItem = (item, kind) => {
    const requiresWindows = /\b(?:windows|msvc)\b/i.test(`${item.title || ''} ${item.requiredVerification || ''} ${item.resolution || ''}`);
    const itemRevisions = [item.primaryRevision, ...(item.revisions || [])].filter(Boolean);
    for (const ev of item.evidence || []) {
      const match = /#issuecomment-(\d+)/.exec(ev.url || '');
      if (!match) continue;
      const verification = verificationByComment.get(match[1]);
      if (!verification) continue;
      const revisionMismatch = itemRevisions.length > 0 && verification.primaryRevision && !itemRevisions.includes(verification.primaryRevision);
      const osMismatch = requiresWindows && verification.platform && verification.platform !== 'windows';
      if (!revisionMismatch && !osMismatch) continue;
      const key = `${productKeyFor(item)}:${verification.id}`;
      if (!citationMismatches.has(key)) citationMismatches.set(key, { item, verification, kind, itemRevisions, requiresWindows });
    }
  };
  function productKeyFor(item) { return item.productKey || item.verification?.productKey || primaryProductKey(config); }
  for (const item of model.releaseBlockers || []) checkItem(item, 'gate');
  for (const item of model.verificationRequests || []) if (!item.isClaim) checkItem(item, 'request');
  for (const [key, mismatch] of citationMismatches.entries()) {
    const { item, verification, itemRevisions, requiresWindows } = mismatch;
    const reason = verification.platform !== 'windows' && requiresWindows
      ? `requires Windows/MSVC evidence but cites a ${verification.platform} result`
      : `targets revision ${String(itemRevisions[0] || '').slice(0, 12)} but cites verification of ${String(verification.primaryRevision || '').slice(0, 12)}`;
    findings.push(makeFinding(model, now, {
      category: 'D03', severity: 'high', productKey: productKeyFor(item),
      subjectKey: `d03:${item.id}:${verification.id}`,
      title: `Verification scope mismatch: ${truncate(item.title || item.id, 140)}`,
      summary: `Readiness item ${item.id || item.title} ${reason}. The cited report is '${verification.title}' (${verification.platform}, revision ${verification.primaryRevision || 'unknown'}, ${verification.result}). Evidence from a different OS, revision or scope cannot satisfy this requirement.`,
      responsibleRoleKey: item.ownerRoleKey || verification.roleKey || null,
      evidence: [
        { label: `Readiness item ${item.id || ''}`, url: item.docUrl || item.source?.url || null, sourceType: 'document', sourceId: item.id, observedAt: item.docGeneratedAt || item.requestedAt || null },
        { label: `Cited verification (${verification.platform}, ${verification.result})`, url: verification.source?.url || null, sourceType: 'verification', sourceId: verification.id, revision: verification.primaryRevision, observedAt: verification.occurredAt },
      ],
      revisions: [
        ...itemRevisions.map((sha) => ({ sha, role: 'required' })),
        { sha: verification.primaryRevision || null, treeSha: verification.treeSha || null, role: 'cited_verification' },
      ],
      confidence: 'strongly_inferred',
      confidenceRationale: 'The cited report records a different platform or revision from the requirement.',
      suggestedResolution: `Run verification on the required platform/revision (${itemRevisions[0]?.slice(0, 12) || 'exact input'}) and update the requirement; do not reuse the mismatched result.`,
      humanIntervention: false,
      closureCondition: `The requirement cites applicable evidence for its required OS/revision, or the mismatched citation is removed.`,
      raw: { itemId: item.id, verificationId: verification.id, itemRevisions, requiresWindows },
    }));
  }
  return findings;
}

export function findPathBetween(headSha, targetSha, commitsBySha) {
  if (!headSha || !targetSha) return { reached: false, commits: [] };
  if (headSha === targetSha) return { reached: true, commits: [] };
  const queue = [headSha];
  const parentOf = new Map();
  const visited = new Set([headSha]);
  let found = false;
  while (queue.length) {
    const sha = queue.shift();
    const commit = commitsBySha.get(sha);
    if (!commit) continue;
    for (const parent of commit.parents || []) {
      if (visited.has(parent)) continue;
      visited.add(parent);
      parentOf.set(parent, sha);
      if (parent === targetSha) { found = true; queue.length = 0; break; }
      queue.push(parent);
    }
  }
  if (!found) return { reached: false, commits: [] };
  const path = [];
  let current = targetSha;
  while (current !== headSha) {
    const child = parentOf.get(current);
    if (!child) break;
    const commit = commitsBySha.get(child);
    if (commit) path.push(commit);
    current = child;
  }
  return { reached: true, commits: path };
}

export function detectD04(config, model, now) {
  const findings = [];
  const commitsBySha = new Map((model.commits || []).map((commit) => [commit.sha, commit]));
  const repoId = model.repository.alias || model.repository.id;
  const activeCutoff = now - (config.activeBranchHours || 72) * 3600_000;
  for (const product of config.products) {
    const branches = (model.branches || []).filter((branch) => (product.branchPatterns || []).some((pattern) => new RegExp(pattern).test(branch.name)) && branch.name !== (config.repositories[0]?.defaultBranch || 'main'));
    for (const branch of branches) {
      const headCommit = commitsBySha.get(branch.headSha) || null;
      const applicable = (model.verifications || []).filter((verification) => {
        if (verification.productKey !== product.key || verification.result !== 'passed' || verification.isDocOnly) return false;
        if ((verification.branch || verification.primaryBranch) === branch.name) return true;
        const rev = verification.primaryRevision || verification.sourceRevision;
        if (rev && rev === branch.headSha) return true;
        if (rev && commitsBySha.has(rev) && commitsBySha.has(branch.headSha)) {
          const path = findPathBetween(branch.headSha, rev, commitsBySha);
          if (path.reached) return true;
        }
        return false;
      });
      if (!applicable.length) continue;
      const byPlatform = new Map();
      for (const platform of product.platforms || ['unspecified']) {
        const list = applicable.filter((verification) => verification.platform === platform ||
          (platform === 'unspecified' && !['windows', 'linux'].includes(verification.platform)))
          .sort((a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')));
        if (list.length) byPlatform.set(platform, list[0]);
      }
      const unverifiedPlatforms = [];
      const baselines = [];
      const unverifiedCommits = new Map();
      let tentative = false;
      for (const [platform, baseline] of byPlatform.entries()) {
        const verifiedRev = baseline.primaryRevision || baseline.sourceRevision || null;
        if (!verifiedRev) continue;
        if (verifiedRev === branch.headSha) continue;
        let path = findPathBetween(branch.headSha, verifiedRev, commitsBySha);
        let confidence = 'strongly_inferred';
        let commits = path.commits;
        if (!path.reached) {
          tentative = true;
          confidence = 'tentative';
          const baselineCommit = commitsBySha.get(verifiedRev);
          const headTime = headCommit?.committedAt ? Date.parse(headCommit.committedAt) : now;
          const baselineTime = baselineCommit?.committedAt ? Date.parse(baselineCommit.committedAt) : 0;
          commits = [...commitsBySha.values()].filter((commit) => {
            if (commit.sha === verifiedRev || commit.sha === branch.headSha && false) return false;
            const t = commit.committedAt ? Date.parse(commit.committedAt) : 0;
            return t > baselineTime && t <= headTime;
          });
          if (!commits.length) continue;
        }
        const production = [];
        const nonProduction = [];
        for (const commit of commits) {
          const paths = (commit.files || []).map((file) => file.path || file.filename).filter(Boolean);
          if (!paths.length) {
            production.push({ sha: commit.sha, message: (commit.message || '').split('\n')[0], committedAt: commit.committedAt, classification: 'unknown_paths', productionPaths: [], nonProductionPaths: [] });
            continue;
          }
          const classification = classifyPaths(config, repoId, paths);
          if (classification.production.length) {
            production.push({
              sha: commit.sha, message: (commit.message || '').split('\n')[0], committedAt: commit.committedAt,
              classification: classification.classification, productionPaths: classification.production.slice(0, 12),
              nonProductionPaths: [...classification.docs, ...classification.tests, ...classification.ci].slice(0, 6),
              url: commit.htmlUrl || null,
            });
          } else if (classification.classification !== 'empty') {
            nonProduction.push({ sha: commit.sha, classification: classification.classification, paths: [...classification.docs, ...classification.tests, ...classification.ci, ...classification.other].slice(0, 4) });
          }
        }
        if (production.length) {
          unverifiedPlatforms.push(platform);
          baselines.push({
            platform, revision: verifiedRev, treeSha: baseline.treeSha || null, verifiedAt: baseline.occurredAt || null,
            title: baseline.title, sourceUrl: baseline.source?.url || null, verificationId: baseline.id,
            commitsAfter: production.length,
          });
          for (const item of production) {
            if (!unverifiedCommits.has(item.sha)) unverifiedCommits.set(item.sha, { ...item, platforms: [platform], graphConfidence: confidence });
            else unverifiedCommits.get(item.sha).platforms.push(platform);
          }
          for (const item of nonProduction.slice(0, 6)) {
            if (!baselines.at(-1).excludedNonProduction) baselines.at(-1).excludedNonProduction = [];
            baselines.at(-1).excludedNonProduction.push(item);
          }
        }
      }
      if (!unverifiedPlatforms.length) continue;
      const unverified = [...unverifiedCommits.values()];
      const headTree = headCommit?.treeSha || null;
      const roleMatch = config.roles.find((role) => (role.branchPatterns || []).some((pattern) => new RegExp(pattern).test(branch.name)));
      const pull = (model.pulls || []).find((item) => item.headRef === branch.name && item.state === 'open');
      const activeCandidate = model.latestCandidate && model.latestCandidate.revision ? model.latestCandidate : ((model.candidateSequence || []).find((item) => item.status === 'declared_active') || null);
      const candidateBranch = activeCandidate?.branch || null;
      const includedBranches = new Set((activeCandidate?.includedRevisions || []).map((item) => item.branch).filter(Boolean));
      // Follow explicit supersession lineage so a respin inherits composition inputs from the candidate it supersedes unless a later declaration explicitly replaces them.
      let cursorCandidate = activeCandidate;
      const seenCandidates = new Set();
      while (cursorCandidate?.revision && !seenCandidates.has(cursorCandidate.revision)) {
        seenCandidates.add(cursorCandidate.revision);
        const declaration = (model.candidateDeclarations || []).find((item) => item.revision === cursorCandidate.revision);
        for (const inc of declaration?.includedRevisions || []) if (inc.branch) includedBranches.add(inc.branch);
        const supersededRevision = declaration?.supersedes?.[0] || null;
        cursorCandidate = supersededRevision ? ((model.candidateDeclarations || []).find((item) => item.revision === supersededRevision) || (model.candidateSequence || []).find((item) => item.revision === supersededRevision)) : null;
      }
      const branchDisposition = product.independent
        ? 'independent_product_actionable'
        : branch.name === candidateBranch || includedBranches.has(branch.name)
          ? 'candidate_scope'
          : pull ? 'open_pr_tracked' : 'branch_disposition_unknown';
      const branchDispositionAmbiguous = ['branch_disposition_unknown', 'open_pr_tracked'].includes(branchDisposition);
      const excluded = baselines.flatMap((baseline) => baseline.excludedNonProduction || []);
      const prodPaths = [...new Set(unverified.flatMap((commit) => commit.productionPaths || []))];
      const counts = unverified.map((commit) => `${commit.sha.slice(0, 8)} "${commit.message}" (${commit.productionPaths.slice(0, 2).join(', ') || 'paths unknown'})`).join('; ');
      findings.push(makeFinding(model, now, {
        category: 'D04', severity: unverifiedPlatforms.includes('windows') || product.independent ? 'high' : 'medium',
        productKey: product.key,
        subjectKey: `d04:${product.key}:${branch.name}`,
        title: `Unverified production changes on ${branch.name} (${product.name})`,
        summary: `${unverified.length} production-affecting commit${unverified.length === 1 ? '' : 's'} landed on ${branch.name} after the latest applicable ${unverifiedPlatforms.join('/')} verification. Verified baseline${baselines.length === 1 ? '' : 's'}: ${baselines.map((baseline) => `${baseline.platform} @ ${baseline.revision.slice(0, 12)}${baseline.treeSha ? ` (tree ${baseline.treeSha.slice(0, 12)})` : ''} · ${baseline.title}`).join('; ')}. Unverified production commits: ${counts}. Affected paths: ${prodPaths.slice(0, 6).join(', ') || 'unavailable'}${excluded.length ? `. ${excluded.length} documentation/test-only commit(s) were excluded: ${excluded.map((item) => item.sha.slice(0, 8)).join(', ')}.` : ''}${tentative ? ' Commit graph was incomplete; this finding is tentative and should be confirmed against the branch.' : ''}`,
        responsibleRoleKey: pull?.ownerRoleKey || roleMatch?.key || null,
        evidence: [
          ...baselines.map((baseline) => ({
            label: `Last applicable ${baseline.platform} verification at ${baseline.revision.slice(0, 12)}: ${baseline.title}`,
            url: baseline.sourceUrl, sourceType: 'verification', sourceId: baseline.verificationId,
            revision: baseline.revision, observedAt: baseline.verifiedAt,
          })),
          ...unverified.slice(0, 12).map((commit) => ({
            label: `Unverified production commit ${commit.sha.slice(0, 8)}: ${truncate(commit.message, 120)}`,
            url: commit.url || `${model.repository.htmlUrl}/commit/${commit.sha}`, sourceType: 'commit', sourceId: commit.sha,
            revision: commit.sha, observedAt: commit.committedAt,
          })),
          {
            label: `Branch ${branch.name} head ${branch.headSha.slice(0, 12)}${headTree ? ` (tree ${headTree.slice(0, 12)})` : ''}`,
            url: pull?.htmlUrl || `${model.repository.htmlUrl}/tree/${encodeURIComponent(branch.name)}`, sourceType: 'branch', sourceId: `branch:${branch.name}`,
            revision: branch.headSha, observedAt: headCommit?.committedAt || null,
          },
        ],
        revisions: [
          ...baselines.map((baseline) => ({ sha: baseline.revision, treeSha: baseline.treeSha, role: 'verified_baseline', branch: branch.name })),
          ...unverified.map((commit) => ({ sha: commit.sha, role: 'unverified_production', branch: branch.name })),
          { sha: branch.headSha, treeSha: headTree, role: 'branch_head', branch: branch.name },
        ],
        confidence: tentative ? 'tentative' : 'strongly_inferred',
        confidenceRationale: tentative ? 'Commit ancestry was incomplete; inferred from commit timestamps.' : 'Commit ancestry from the observed branch head to the verified revision was reconstructed from fetched commit metadata.',
        suggestedResolution: `Run applicable ${unverifiedPlatforms.join('/')} verification on exact revision ${branch.headSha}${headTree ? ` (tree ${headTree})` : ''} for ${product.name}, or revert/remove the unverified production commits and link the result.`,
        humanIntervention: false,
        closureCondition: `An applicable passed ${unverifiedPlatforms.join('/')} verification covers ${branch.headSha} and its tree${headTree ? ` ${headTree}` : ''}, or the production changes after ${baselines.map((b) => b.revision.slice(0, 12)).join('/')} are reverted.`,
        raw: {
          branch: branch.name, headSha: branch.headSha, headTree, platforms: unverifiedPlatforms, baselines,
          unverifiedCommits: unverified, excludedNonProduction: excluded, productKey: product.key,
          branchDisposition, branchDispositionAmbiguous, candidateBranch, branchIncludedInActiveCandidate: includedBranches.has(branch.name),
        },
      }));
    }
  }
  return findings;
}
