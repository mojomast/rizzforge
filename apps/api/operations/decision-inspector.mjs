// Deterministic read-only decision inspection (RizzForge development v2.5).
// Pure projection: no LLM inference, no mutation, no write authority. Accepts
// materialized operational inputs and returns an owner-readable audit trail for
// a recommendation, obligation, blocker, package/artifact or finding.

const arr = value => Array.isArray(value) ? value : [];
const text = value => value === null || value === undefined ? null : String(value);
const lower = value => String(value || '').trim().toLowerCase();
const sortedUnique = values => [...new Set(values.filter(Boolean).map(String))].sort();
const compactRef = value => value && typeof value === 'object' ? {
  commentId: value.commentId || null, sourceUrl: value.sourceUrl || null,
  occurredAt: value.occurredAt || null, observedAt: value.observedAt || null,
  label: value.label || value.title || value.summary || value.excerpt || null,
} : value ? {url: String(value)} : null;

function obligationBuckets(prioritization = {}) {
  return {
    recommended: arr(prioritization.recommendedActions).map(item => ({...item, queue: 'recommended'})),
    actionable: arr(prioritization.actionableObligations).map(item => ({...item, queue: 'actionable'})),
    unresolved: arr(prioritization.unresolvedObligations).map(item => ({...item, queue: 'unresolved'})),
    excluded: arr(prioritization.excludedObligations).map(item => ({...item, queue: 'excluded'})),
    auditOnly: arr(prioritization.auditOnly).map(item => ({...item, queue: 'audit_only'})),
    monitoring: arr(prioritization.monitoringObligations).map(item => ({...item, queue: 'monitoring'})),
    blocked: arr(prioritization.blockedObligations).map(item => ({...item, queue: 'blocked'})),
    releaseGates: arr(prioritization.releaseGates).map(item => ({...item, queue: 'release_gate'})),
    confirmedBlockers: arr(prioritization.confirmedBlockers).map(item => ({...item, queue: 'confirmed_blocker'})),
    uncertainties: arr(prioritization.uncertainties).map(item => ({...item, queue: 'uncertainty'})),
    awaiting: arr(prioritization.awaitingVerificationObligations).map(item => ({...item, queue: 'awaiting_verification'})),
    informational: arr(prioritization.informationalFindings).map(item => ({...item, queue: 'informational'})),
  };
}

const QUEUE_PRIORITY = ['recommended','actionable','unresolved','confirmed_blocker','release_gate','blocked','monitoring','awaiting_verification','excluded','audit_only','uncertainty','finding','package','evidence_subject','critical_omission','informational'];
const QUEUE_RANK = new Map(QUEUE_PRIORITY.map((q, i) => [q, i]));
const stablePartKey = part => {
  const parts = [part.obligationId, part.id, part.rawId, part.requestId, part.commentId, part.sha256, part.artifactSha256, part.name, part.artifactName, part.title, part.whatChanged, part.category, part.queue].filter(v => v !== null && v !== undefined).map(String);
  return parts.join('|') || JSON.stringify(part).slice(0, 120);
};
const collectStrings = (value, out) => {
  if (Array.isArray(value)) { for (const item of value) collectStrings(item, out); return; }
  if (value === null || value === undefined) return;
  const str = String(value).trim();
  if (str) out.push(str);
};
function bundleIdentifiers(bundle) {
  const out = {ids: new Set(), sourceUrls: new Set(), digests: new Set(), revisions: new Set(), names: new Set(), titles: new Set(), checks: new Set(), products: new Set(), commentIds: new Set()};
  const add = (set, value) => { if (value === null || value === undefined) return; const v = String(value).trim().toLowerCase(); if (v) set.add(v); };
  for (const part of bundle.parts) {
    for (const field of ['obligationId', 'id', 'requestId', 'rawId', 'findingId', 'subjectId', 'code']) add(out.ids, part[field]);
    add(out.ids, part.commentId); add(out.commentIds, part.commentId);
    if (part.sourceUrl) add(out.sourceUrls, part.sourceUrl);
    if (part.url) add(out.sourceUrls, part.url);
    for (const field of ['sha256', 'artifactSha256', 'linkedArtifactHash']) { if (part[field]) add(out.digests, part[field]); }
    const isPackagePart = part.__sourceKind === 'package';
    if (!isPackagePart) for (const field of ['targetRevision', 'targetCommit', 'targetTree', 'sourceRevision', 'sourceTree', 'currentRevision', 'artifactRevision', 'revision']) { if (part[field]) add(out.revisions, part[field]); }
    for (const field of ['name', 'artifactName']) if (part[field]) add(out.names, part[field]);
    for (const name of arr(part.names).concat(arr(part.artifactNames))) add(out.names, name);
    for (const field of ['title', 'whatChanged', 'summary']) if (part[field]) add(out.titles, part[field]);
    if (part.name) add(out.titles, part.name);
    add(out.products, part.productKey);
    if (!isPackagePart) {
      const checkArrays = [part.failedScopes, part.failedChecks, part.passedChecks, part.passedScopes, part.unaffectedScopedChecks, part.verificationRun?.failedChecks, part.verificationRun?.passedChecks, part.currentVerificationRun?.failedChecks, part.currentVerificationRun?.passedChecks];
      for (const list of checkArrays) for (const check of arr(list)) add(out.checks, check);
      for (const detail of arr(part.verificationScopeDetails)) { add(out.checks, detail.check); add(out.checks, detail.scopeLabel); }
      for (const detail of arr(part.verificationScopes ? Object.values(part.verificationScopes) : [])) { add(out.checks, detail.check); add(out.checks, detail.scopeLabel); }
    }
    if (part.confirmedBlocker) { for (const check of arr(part.confirmedBlocker.failedScopes)) add(out.checks, check); add(out.digests, part.confirmedBlocker.artifactSha256); add(out.names, part.confirmedBlocker.artifactName); }
    if (part.replacement) { add(out.digests, part.replacement.sha256); add(out.names, part.replacement.name); add(out.revisions, part.replacement.sourceRevision); }
    if (part.artifact && typeof part.artifact === 'object') { add(out.names, part.artifact.name); add(out.digests, part.artifact.sha256); add(out.revisions, part.artifact.sourceRevision); }
  }
  return out;
}
function bundleSummary(bundle) {
  const ids = bundleIdentifiers(bundle);
  const primary = bundle.parts.slice().sort((a, b) => (QUEUE_RANK.get(a.queue) ?? 99) - (QUEUE_RANK.get(b.queue) ?? 99) || stablePartKey(a).localeCompare(stablePartKey(b)))[0] || {};
  const id = primary.id || primary.obligationId || primary.requestId || primary.rawId || primary.sha256 || primary.commentId || bundle.key;
  const title = primary.title || primary.action || primary.name || primary.whatChanged || bundle.subject?.whatChanged || bundle.package?.name || primary.whatChanged || id;
  return {
    id: String(id), title: String(title), kind: primary.kind || bundle.kind || (bundle.package ? 'package' : bundle.finding ? 'finding' : bundle.subject ? 'evidence_subject' : primary.sourceType || 'evidence'),
    queue: bundle.queue, commentId: [...ids.commentIds][0] || null,
    artifactSha256: [...ids.digests].find(d => /^[0-9a-f]{64}$/.test(d)) || null, artifactName: [...ids.names][0] || null,
    productKey: [...ids.products][0] || null, targetRevision: [...ids.revisions][0] || null,
    receiverRoleKey: primary.receiverRoleKey || null,
  };
}
function matchBundle(bundle, target) {
  const ids = bundleIdentifiers(bundle);
  const raw = target.trim(); if (!raw) return null;
  const tl = raw.toLowerCase();
  const hex7to63 = /^[0-9a-f]{7,63}$/i.test(raw);
  const hex40 = /^[0-9a-f]{40}$/i.test(raw);
  const hex64 = /^[0-9a-f]{64}$/i.test(raw);
  const tier0 = [];
  const tier1 = [];
  const match = (tier, kind, value) => (tier === 0 ? tier0 : tier1).push({tier, matchType: kind, matchValue: value});
  if (ids.ids.has(tl)) match(0, 'exact_id', raw);
  if (ids.commentIds.has(tl)) match(0, 'exact_comment_id', raw);
  if (ids.sourceUrls.has(tl)) match(0, 'exact_source_url', raw);
  if (hex64 && bundle.package?.sha256 && lower(bundle.package.sha256) === tl) match(0, 'exact_artifact_sha256', raw);
  else if (hex64 && ids.digests.has(tl)) match(1, 'exact_artifact_reference', raw);
  if (hex40 && ids.revisions.has(tl)) match(0, 'exact_revision', raw);
  if (ids.names.has(tl)) match(1, 'exact_artifact_filename', raw);
  if (ids.titles.has(tl)) match(1, 'exact_title', raw);
  if (ids.checks.has(tl)) match(1, 'exact_check_scope', raw);
  if (hex7to63 && !hex40 && !hex64) {
    const digestPrefix = [...ids.digests].find(v => /^[0-9a-f]{40,64}$/.test(v) && v.startsWith(tl));
    const revisionPrefix = [...ids.revisions].find(v => /^[0-9a-f]{7,40}$/.test(v) && v.startsWith(tl));
    if (digestPrefix) match(1, 'abbreviated_sha256', digestPrefix);
    else if (revisionPrefix) match(1, 'abbreviated_revision', revisionPrefix);
  }
  if (tier0.length) return tier0[0];
  if (tier1.length) return tier1[0];
  // Loose matches are only suggestions; they never silently select an entity.
  if (raw.length >= 3) {
    const loose = [...ids.ids, ...ids.digests, ...ids.revisions, ...ids.names, ...ids.titles, ...ids.checks].find(v => v.includes(tl));
    if (loose) return {tier: 2, matchType: 'partial_search_candidate', matchValue: loose};
  }
  return null;
}
function buildCandidateBundles({subjects = [], prioritization = {}, findings = [], canonicalPackages = [], completeness = null} = {}) {
  const bundles = new Map();
  const registerBundle = (key, partial = {}) => {
    if (!bundles.has(key)) bundles.set(key, {key, parts: [], ...partial});
    return bundles.get(key);
  };
  const addObligationPart = (part, queue) => {
    if (!part) return;
    const ids = [part.obligationId, part.id, part.requestId, part.rawId].filter(v => v !== null && v !== undefined && String(v) !== '');
    const key = ids.length ? `id:${lower(ids[0])}` : (part.commentId ? `comment:${part.commentId}` : (part.sha256 || part.artifactSha256 ? `sha:${lower(part.sha256 || part.artifactSha256)}` : `part:${stablePartKey({...part, queue})}`));
    const bundle = registerBundle(key);
    if (!bundle.parts.some(existing => existing === part || (existing.queue === queue && stablePartKey(existing) === stablePartKey(part) && existing.id === part.id))) bundle.parts.push({...part, queue});
    bundle.queue = QUEUE_PRIORITY.find(q => bundle.parts.some(p => p.queue === q)) || queue;
  };
  const buckets = obligationBuckets(prioritization || {});
  for (const [queue, items] of Object.entries(buckets)) {
    for (const item of arr(items).slice().sort((a, b) => stablePartKey(a).localeCompare(stablePartKey(b)))) addObligationPart(item, queue);
  }
  for (const omission of arr(completeness?.criticalOmissions).slice().sort((a, b) => stablePartKey(a).localeCompare(stablePartKey(b)))) {
    const key = omission.subjectId ? `omit:${lower(omission.subjectId)}` : null;
    if (key && bundles.has(key)) continue;
    const bundle = registerBundle(key || `omit:${stablePartKey(omission)}`);
    bundle.parts.push({...omission, queue: 'critical_omission', id: omission.subjectId || omission.code, title: omission.title, whatChanged: omission.title});
    bundle.queue = 'critical_omission';
  }
  // Attach subjects to exactly matching obligation bundles by exact commentId; otherwise they are independent inspectable evidence candidates.
  for (const subject of arr(subjects).slice().sort((a, b) => stablePartKey(a).localeCompare(stablePartKey(b)))) {
    const matches = subject.commentId ? [...bundles.values()].filter(bundle => bundle.parts.some(part => part.commentId && String(part.commentId) === String(subject.commentId))) : [];
    if (matches.length) {
      for (const bundle of matches) if (!bundle.subject) bundle.subject = subject;
      for (const bundle of matches) if (!bundle.parts.some(part => part.__sourceKind === 'subject' && stablePartKey(part) === stablePartKey(subject))) bundle.parts.push({...subject, queue: 'evidence_subject', __sourceKind: 'subject'});
    } else {
      const key = subject.id ? `subject:${lower(subject.id)}` : (subject.commentId ? `subject:${subject.commentId}` : `subject:${stablePartKey(subject)}`);
      const bundle = registerBundle(key, {subject, kind: 'evidence_subject'});
      bundle.parts.push({...subject, queue: 'evidence_subject', __sourceKind: 'subject'});
      bundle.queue = bundle.queue || 'evidence_subject';
    }
  }
  for (const finding of arr(findings).slice().sort((a, b) => stablePartKey(a).localeCompare(stablePartKey(b)))) {
    const linkedKey = finding.id ? `id:${lower(finding.id)}` : (finding.subjectKey ? `id:${lower(finding.subjectKey)}` : null);
    const linked = linkedKey && bundles.get(linkedKey);
    const bundle = linked || registerBundle(finding.id ? `finding:${lower(finding.id)}` : `finding:${stablePartKey(finding)}`, {finding, kind: 'finding'});
    bundle.finding = finding;
    bundle.parts.push({...finding, queue: 'finding', __sourceKind: 'finding'});
    if (!bundle.queue) bundle.queue = 'finding';
  }
  for (const pkg of arr(canonicalPackages).slice().sort((a, b) => stablePartKey(a).localeCompare(stablePartKey(b)))) {
    const key = pkg.sha256 ? `package:${lower(pkg.sha256)}` : `package-name:${lower(pkg.name || 'unnamed')}`;
    const bundle = registerBundle(key, {package: pkg, kind: 'package'});
    bundle.package = pkg;
    bundle.parts.push({...pkg, id: pkg.sha256 || pkg.name, title: pkg.name || pkg.sha256, queue: 'package', __sourceKind: 'package'});
    bundle.queue = bundle.queue || 'package';
  }
  const list = [...bundles.values()].sort((a, b) => a.key.localeCompare(b.key));
  for (const bundle of list) bundle.summary = bundleSummary(bundle);
  return list;
}
function selectBundle(bundles, target) {
  const raw = String(target || '').trim();
  if (!raw) return {error: 'target_not_found', candidates: []};
  const matched = bundles.map(bundle => ({bundle, match: matchBundle(bundle, raw)})).filter(item => item.match);
  const tier0 = matched.filter(item => item.match.tier === 0).sort((a, b) => a.bundle.key.localeCompare(b.bundle.key));
  const tier1 = matched.filter(item => item.match.tier === 1).sort((a, b) => a.bundle.key.localeCompare(b.bundle.key));
  const loose = matched.filter(item => item.match.tier === 2).sort((a, b) => a.bundle.key.localeCompare(b.bundle.key));
  const describe = item => ({...item.bundle.summary, matchType: item.match.matchType, matchValue: item.match.matchValue});
  if (tier0.length === 1) return {bundle: tier0[0].bundle, match: tier0[0].match};
  if (tier0.length > 1) return {error: 'ambiguous_target', candidates: tier0.map(describe), reason: 'multiple distinct entities share this exact canonical identifier'};
  if (tier1.length === 1) return {bundle: tier1[0].bundle, match: tier1[0].match};
  if (tier1.length > 1) return {error: 'ambiguous_target', candidates: tier1.map(describe), reason: 'multiple distinct entities match this filename/title/check/abbreviated identity; provide an exact canonical id, comment id or full SHA-256'};
  if (loose.length) return {error: 'ambiguous_target', candidates: loose.map(describe), reason: 'partial/substring search candidates require disambiguation; provide an exact canonical id, comment id or full SHA-256'};
  return {error: 'target_not_found', candidates: []};
}
function selectMatchedParts(bundle) {
  if (!bundle) return {matched: null, subject: null, pkg: null, finding: null};
  const obligationParts = bundle.parts.filter(part => !part.__sourceKind && part.queue !== 'package' && part.queue !== 'finding' && part.queue !== 'evidence_subject' && part.queue !== 'critical_omission');
  const ranked = obligationParts.slice().sort((a, b) => (QUEUE_RANK.get(a.queue) ?? 99) - (QUEUE_RANK.get(b.queue) ?? 99) || stablePartKey(a).localeCompare(stablePartKey(b)));
  const rec = ranked.find(part => part.queue === 'recommended') || null;
  const base = ranked.find(part => part.queue !== 'recommended') || ranked[0] || null;
  let matched = null;
  if (rec) matched = {...(base || {}), ...rec, queue: 'recommended', recommendation: rec.recommendation || base?.recommendation || null, classification: base?.classification || rec.classification || (rec.category === 'confirmed_blocker' ? 'legitimately_unresolved' : undefined)};
  else if (base) matched = {...base};
  else if (bundle.package) matched = null;
  const subject = bundle.subject || bundle.parts.find(part => part.__sourceKind === 'subject') || null;
  const pkg = bundle.package || bundle.parts.find(part => part.__sourceKind === 'package') || null;
  const finding = bundle.finding || bundle.parts.find(part => part.__sourceKind === 'finding') || null;
  return {matched, subject, pkg, finding};
}

export function decisionInspectionTargets({subjects = [], prioritization = {}, findings = [], canonicalPackages = [], completeness = null} = {}) {
  return buildCandidateBundles({subjects, prioritization, findings, canonicalPackages, completeness}).map(bundle => bundle.summary).sort((a, b) => String(a.id).localeCompare(String(b.id)) || String(a.queue).localeCompare(String(b.queue)));
}

function determineEligibility(item, queue, prioritization) {
  if (!item) return {eligible: false, queue: 'not_found', reasons: ['Target was not found in the current materialized state.']};
  const classification = item.classification || null;
  const category = item.category || null;
  const monitoring = arr(prioritization?.monitoringObligations).some(x => x.id === item.id);
  const blocked = arr(prioritization?.blockedObligations).some(x => x.id === item.id);
  const gate = arr(prioritization?.releaseGates).some(x => x.id === item.id);
  const excluded = queue === 'excluded' || queue === 'audit_only' || ['historical', 'superseded', 'duplicate', 'ambiguous', 'false_positive'].includes(classification);
  const awaiting = queue === 'awaiting_verification' || item.awaitingVerification === true;
  const reasons = [];
  if (excluded) reasons.push(item.reason || `Excluded before ranking: classification=${classification || 'unknown'}${category ? `, category=${category}` : ''}.`);
  if (monitoring) reasons.push(item.reason || 'Monitoring/conflicting evidence only; not an executable assignment.');
  if (blocked || gate) reasons.push(item.reason || 'Blocked by prerequisites or release gate; reported separately from executable actions.');
  if (awaiting) reasons.push(item.reason || 'Verification work is claimed and awaiting an observed result.');
  if (queue === 'recommended') reasons.push('Eligible executable recommendation after identity, applicability, lifecycle and dependency checks.');
  if (queue === 'actionable' || queue === 'unresolved') reasons.push(item.reason || 'Current unresolved obligation with receiver and concrete scope.');
  if (!reasons.length) reasons.push(item.reason || 'Current observation retained for inspection.');
  return {
    eligible: queue === 'recommended' || (!excluded && !monitoring && !blocked && !gate && !awaiting && ['actionable', 'legitimately_unresolved'].includes(classification)),
    classification, category, queue, monitoring: monitoring || /monitoring|missing_transfer_receipt|conflicting_evidence_requires_review/.test(category || ''),
    blocked: blocked || gate, awaitingVerification: awaiting, historicalOrExcluded: excluded,
    reasons: sortedUnique(reasons), stale: item.stale === true || classification === 'ambiguous' && /stale/i.test(category || ''),
  };
}

export function explainOperationalItem({target, role = null, revision = null, now = Date.now(), subjects = [], completeness = null, prioritization = null, canonicalPackages = [], findings = [], freshness = null, recentChanges = [], inspectionHistory = null} = {}) {
  const targetKey = text(target) || '';
  const bundles = buildCandidateBundles({subjects, prioritization, findings, canonicalPackages, completeness});
  const selected = selectBundle(bundles, targetKey);
  if (selected.error) {
    const ambiguous = selected.error === 'ambiguous_target';
    return {
      schemaVersion: 1, generatedAt: new Date(now).toISOString(), revision, role, target: targetKey || null,
      found: false, error: selected.error,
      message: ambiguous
        ? `Ambiguous target “${targetKey}”: ${selected.reason || 'multiple entities match'}. No entity was selected; inspect candidates and retry with an exact canonical identifier.`
        : 'No recommendation, obligation, package, evidence subject or finding matched this exact target in the current materialized snapshot. Substring matches are never auto-selected.',
      ...(ambiguous ? {requiresDisambiguation: true, candidates: selected.candidates} : {}),
      availableTargets: decisionInspectionTargets({subjects, prioritization, findings, canonicalPackages, completeness}).slice(0, 40),
      disambiguationFields: ['id/obligationId/commentId', 'artifact full SHA-256', 'exact source URL', 'product-qualified exact comment/id'],
      readOnly: true, authority: 'advisory_only_no_write_dispatch_or_approval',
    };
  }
  const selectedParts = selectMatchedParts(selected.bundle);
  let matched = selectedParts.matched;
  let pkg = selectedParts.pkg;
  let subject = selectedParts.subject;
  let finding = selectedParts.finding;
  const selectionMatch = selected.match || null;
  if (!matched && !pkg && !subject && !finding) {
    return {schemaVersion: 1, generatedAt: new Date(now).toISOString(), revision, role, target: targetKey || null, found: false, error: 'target_not_found', message: 'No inspectable entity matched this target.', readOnly: true, authority: 'advisory_only_no_write_dispatch_or_approval'};
  }
  const obligation = matched || null;
  const refCommentId = obligation?.commentId || subject?.commentId || pkg?.sourceCommentIds?.[0] || finding?.commentId || null;
  const refUrl = obligation?.sourceUrl || subject?.sourceUrl || pkg?.sourceUrl || finding?.sourceEvidence?.[0]?.url || finding?.evidence?.[0]?.url || null;
  if (!subject && refCommentId) subject = arr(subjects).find(s => String(s.commentId) === String(refCommentId)) || null;
  if (!pkg && obligation?.artifactSha256) pkg = arr(canonicalPackages).find(p => lower(p.sha256) === lower(obligation.artifactSha256)) || null;
  if (!pkg && subject?.artifactSha256) pkg = arr(canonicalPackages).find(p => lower(p.sha256) === lower(subject.artifactSha256)) || null;
  if (!pkg && obligation?.artifactName && !obligation.artifactSha256) {
    const named = arr(canonicalPackages).filter(p => p.name === obligation.artifactName && !p.sha256);
    if (named.length === 1) pkg = named[0];
  }
  const originalEvidence = [];
  const pushEvidence = (ref, kind = 'source') => {
    if (!ref) return;
    const item = {kind, commentId: ref.commentId || refCommentId || null, sourceUrl: ref.sourceUrl || ref.url || refUrl || null, occurredAt: ref.occurredAt || ref.sourceOccurredAt || subject?.occurredAt || null, observedAt: ref.observedAt || subject?.observedAt || null, excerpt: ref.excerpt || ref.whatChanged || subject?.whatChanged || null, title: ref.title || ref.summary || null};
    if (!item.commentId && !item.sourceUrl && !item.excerpt) return;
    const key = `${item.commentId || ''}|${item.sourceUrl || ''}|${item.title || ''}`;
    if (!originalEvidence.some(existing => existing._key === key)) originalEvidence.push({...item, _key: key});
  };
  if (subject) { pushEvidence(subject, 'actionable_subject'); for (const ev of arr(subject.sourceEvidence)) pushEvidence(ev, 'source_excerpt'); }
  if (obligation) for (const ev of arr(obligation.recommendation?.supportingEvidence)) pushEvidence(ev, 'recommendation_evidence');
  if (finding) { for (const ev of arr(finding.evidence)) pushEvidence(ev, 'finding_evidence'); for (const ev of arr(finding.sourceEvidence)) pushEvidence(ev, 'finding_evidence'); }
  if (pkg) { for (const id of arr(pkg.sourceCommentIds)) pushEvidence({commentId: id}, 'package_verification_run'); if (pkg.sourceUrl) pushEvidence({sourceUrl: pkg.sourceUrl}, 'package_source'); }
  if (!originalEvidence.length && refUrl) pushEvidence({sourceUrl: refUrl, commentId: refCommentId, title: obligation?.title || finding?.title || pkg?.name || targetKey}, 'target_reference');
  const cleanEvidence = originalEvidence.map(({_key, ...rest}) => rest).sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')) || String(a.commentId || '').localeCompare(String(b.commentId || '')));
  const latestRun = pkg?.currentVerificationRun || subject?.verificationRun || null;
  const applicability = latestRun?.applicability || subject?.applicability || null;
  const dimensions = {
    productKey: applicability?.product?.[0] || pkg?.productKey || subject?.productKey || obligation?.productKey || null,
    platform: applicability ? (applicability.platform?.length ? applicability.platform : 'unresolved_or_unspecified') : (latestRun?.platform || 'unresolved'),
    hardware: applicability ? (applicability.hardware?.length ? applicability.hardware : 'unresolved_or_unspecified') : 'unresolved',
    executionScope: applicability ? (applicability.execution?.length ? applicability.execution : 'unresolved_or_unspecified') : (latestRun?.executionScope || 'unresolved'),
    profile: applicability ? (applicability.profile?.length ? applicability.profile : 'unresolved_or_unspecified') : (latestRun?.profile || 'unresolved'),
    verifierCapability: applicability?.capability || (latestRun?.verifierRevision ? [`verifier:${latestRun.verifierRevision}`] : ['unresolved']),
    verificationScope: {
      requested: arr(latestRun?.requestedChecks), executed: arr(latestRun?.executedChecks || latestRun?.passedChecks || latestRun?.failedChecks),
      passed: arr(latestRun?.passedChecks), failed: arr(latestRun?.failedChecks), skipped: arr(latestRun?.skippedChecks), unavailable: arr(latestRun?.unavailableChecks),
    },
    missingDimensions: [
      !(applicability?.platform?.length || latestRun?.platform) ? 'platform' : null,
      !(applicability?.hardware?.length) ? 'hardware/backend' : null,
      !(applicability?.execution?.length || latestRun?.executionScope) ? 'executionScope/host' : null,
      !(applicability?.profile?.length || latestRun?.profile) ? 'buildProfile' : null,
      !(pkg?.sha256 || subject?.artifactSha256 || obligation?.artifactSha256) && /package|artifact/.test(obligation?.kind || pkg?.name || '') ? 'artifactSha256' : null,
    ].filter(Boolean),
  };
  const lifecycleTransitions = [];
  if (subject?.occurredAt) lifecycleTransitions.push({at: subject.occurredAt, observedAt: subject.observedAt || null, from: null, to: subject.action || 'observed', reason: 'Evidence comment extracted into normalized subject.', evidenceCommentId: subject.commentId || null, sourceUrl: subject.sourceUrl || null});
  if (obligation?.closure) lifecycleTransitions.push({at: obligation.closure.subject?.occurredAt || obligation.occuredAt || null, observedAt: obligation.closure.subject?.observedAt || null, from: 'open', to: 'completed', reason: obligation.reason, evidenceCommentId: obligation.closure.commentId || obligation.closure.subject?.commentId || null, sourceUrl: obligation.closure.subject?.sourceUrl || null});
  if (obligation?.closureClaim) lifecycleTransitions.push({at: obligation.closureClaim.claimedAt || null, observedAt: null, from: 'requested', to: 'claimed', reason: obligation.reason, evidenceCommentId: obligation.closureClaim.commentId || null, sourceUrl: obligation.closureClaim.sourceUrl || null});
  if (pkg?.receiptLifecycle) for (const stage of arr(pkg.receiptLifecycle.stages)) lifecycleTransitions.push({at: stage.occurredAt || null, observedAt: null, from: null, to: stage.stage, reason: `Artifact receipt stage ${stage.stage}`, evidenceCommentId: stage.commentId || null, sourceUrl: stage.sourceUrl || null, actors: stage.actors || null});
  if (obligation?.replacement) lifecycleTransitions.push({at: null, observedAt: null, from: 'failed_or_open', to: 'superseded', reason: 'Newer verified artifact has the same source revision; original failure retained as historical provenance.', evidence: obligation.replacement});
  lifecycleTransitions.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')) || String(a.to || '').localeCompare(String(b.to || '')));
  const supersedingEvidence = [];
  if (obligation?.closure) supersedingEvidence.push({kind: obligation.closure.closure?.kind || 'closure', commentId: obligation.closure.commentId || null, sourceUrl: obligation.closure.closure?.sourceUrl || obligation.closure.subject?.sourceUrl || null, occurredAt: obligation.closure.subject?.occurredAt || null, result: obligation.closure.closure?.result || null, reason: obligation.reason});
  if (obligation?.replacement) supersedingEvidence.push({kind: 'replacement_artifact', artifactName: obligation.replacement.name, artifactSha256: obligation.replacement.sha256, sourceRevision: obligation.replacement.sourceRevision, reason: 'Newer verified replacement artifact; does not erase original failure provenance.'});
  if (pkg?.historicalVerificationRuns?.length) for (const run of pkg.historicalVerificationRuns) supersedingEvidence.push({kind: 'historical_verification_run', commentId: run.commentId || null, sourceUrl: run.sourceUrl || null, verifierRevision: run.verifierRevision || null, result: run.result, reason: run.status || 'Superseded by a newer verifier run/capability'});
  if (pkg?.receiptLifecycle?.receiverHashVerified) supersedingEvidence.push({kind: 'receiver_hash_verified_receipt', [pkg.receiptLifecycle.latestAt ? 'occurredAt' : 'kind']: pkg.receiptLifecycle.latestAt, reason: 'Receiver independently verified package hash; transfer receipt obligation satisfied.', stages: pkg.receiptLifecycle.stages});
  const rejectedEvidence = [];
  if (obligation && obligation.queue === 'excluded') rejectedEvidence.push({kind: obligation.category || obligation.classification, reason: obligation.reason || 'Excluded before ranking.', evidenceCommentId: obligation.commentId || null, sourceUrl: obligation.sourceUrl || null});
  if (pkg?.identityUnresolvedEvidence) rejectedEvidence.push({kind: 'unresolved_identity_failure_evidence', reason: 'Conflicting failure evidence lacked complete identity; retained as fail-closed provenance, not treated as verified pass.', scopes: pkg.unresolvedFailureScopes || [], provenance: (pkg.unresolvedEvidence || []).map(item => ({commentId: item.commentId, sourceUrl: item.sourceUrl, occurredAt: item.occurredAt, names: item.names}))});
  if (pkg?.unresolvedEvidence?.length) for (const item of pkg.unresolvedEvidence) rejectedEvidence.push({kind: 'unresolved_observation', commentId: item.commentId || null, sourceUrl: item.sourceUrl || null, result: item.result || null, reason: 'Missing digest/identity; observation retained but cannot grant or transfer a verification verdict.'});
  if (subject) for (const check of arr(subject.rejectedEvidence || [])) rejectedEvidence.push(check);
  if (subject?.statementClaims) for (const claim of arr(subject.statementClaims)) if (!claim.activeFailure) rejectedEvidence.push({kind: claim.kind || 'non_failure_statement', reason: 'Classified as requirement, negative control, hypothesis, historical or quoted statement; not an active observed failure.', excerpt: claim.text});
  const explanationEvidence = [];
  if (pkg?.receiptLifecycle?.note) explanationEvidence.push({kind: 'delivery_state', reason: pkg.receiptLifecycle.note});
  const decisionItem = matched || {
    id: pkg?.sha256 || pkg?.name || subject?.commentId || finding?.id || targetKey,
    title: pkg?.name || subject?.whatChanged || finding?.title || targetKey,
    category: pkg ? 'package' : subject ? subject.action : finding?.category || 'finding',
    artifactName: pkg?.name || subject?.artifactNames?.[0] || null, artifactSha256: pkg?.sha256 || subject?.artifactSha256 || null,
    productKey: pkg?.productKey || subject?.productKey || null,
    targetRevision: subject?.targetRevision || pkg?.sourceRevision || null, targetTree: subject?.targetTree || pkg?.sourceTree || null,
    receiverRoleKey: pkg ? 'release-assembly/verification per obligation' : subject?.requestedReceiverRoleKey || subject?.responsibleRoleKey || null,
    receiverCandidates: [], receiverConfidence: 'not_applicable', lifecycleState: pkg ? (pkg.packageFullyCompliant === false ? 'non_compliant' : pkg.receiptLifecycle?.currentStage || 'observed') : subject ? 'observed' : finding?.state || 'observed',
    reason: pkg?.identityUnresolvedEvidence ? 'Unresolved identity-conflicting failure evidence blocks compliant conclusion.' : pkg?.receiptLifecycle?.deliveryBlocked || finding?.summary || 'Current observation.',
  };
  const queue = obligation?.queue || (pkg ? 'package' : subject ? 'evidence_subject' : 'finding');
  const eligibility = determineEligibility(obligation || pkg || subject || finding, queue, prioritization);
  const priorityScore = obligation?.priorityScore ?? obligation?.rank ?? null;
  const priorityCalculation = {
    score: priorityScore, rank: obligation?.rank ?? null,
    components: obligation ? {classification: obligation.classification, category: obligation.category, primaryScope: obligation.primaryScope === true, independentProduct: obligation.independentProduct === true, stalenessAgeHours: obligation.ageHours ?? null, lifecycleState: obligation.lifecycleState || null, receiverConfidence: obligation.receiverConfidence || null, actionType: obligation.actionType || null} : null,
    explanation: obligation?.rank ? `Ranked #${obligation.rank} with priority ${priorityScore ?? 'n/a'} after identity/applicability/lifecycle/dependency eligibility filtering.` : obligation?.classification === 'historical' || queue === 'excluded' ? 'Not ranked because the item was retired/excluded before ranking.' : 'Not ranked as an executable recommendation in the current snapshot.',
  };
  const dependencyState = {
    blocked: eligibility.blocked, blockedReasons: eligibility.blocked ? eligibility.reasons : [],
    awaitingVerification: eligibility.awaitingVerification,
    prerequisites: obligation?.gapKey === 'transfer_receipt' ? ['artifact attachment/receipt', 'receiver hash verification'] : arr(obligation?.dependencies),
    deliveryBlocked: pkg?.receiptLifecycle?.deliveryBlocked || null,
    closureClaim: obligation?.closureClaim || null,
  };
  const priorObservation = inspectionHistory?.previous || null;
  const changedSincePrevious = arr(recentChanges).length ? arr(recentChanges).map(change => ({at: change.at || change.occurredAt || null, kind: change.kind || change.action || null, title: change.title || change.whatChanged || null, sourceUrl: change.sourceUrl || null, commentId: change.commentId || null})) : (priorObservation ? [{at: priorObservation.observedAt || null, kind: 'previous_observation', title: `Previous inspected state: ${priorObservation.lifecycleState || priorObservation.queue || 'observed'}`, sourceUrl: null, commentId: null}] : lifecycleTransitions.slice(-5).map(t => ({at: t.at, kind: t.to, title: t.reason, sourceUrl: t.sourceUrl, commentId: t.evidenceCommentId})));
  const whyStillOpen = eligibility.historicalOrExcluded ? 'It is not open in the actionable queue: ' + eligibility.reasons.join(' ') : (obligation?.reason || eligibility.reasons.join(' ') || determinationWhy(decisionItem));
  const whyRecommended = queue === 'recommended' ? (obligation?.recommendation?.whyNow || obligation?.reason || 'Eligible after identity/applicability/lifecycle/dependency checks.') : `Not currently a recommended executable action (${queue}). ${eligibility.reasons.join(' ')}`;
  const insufficient = [];
  if (pkg) {
    if (pkg.packageFullyCompliant === false) insufficient.push(`package is not fully compliant${arr(pkg.failedScopes).length ? `; failed/incompatible scopes: ${arr(pkg.failedScopes).join(', ')}` : ''}`);
    if (pkg.identityUnresolvedEvidence) insufficient.push('unresolved identity-conflicting failure evidence keeps the package fail-closed');
    if (pkg.receiptLifecycle?.deliveryBlocked) insufficient.push(`delivery is blocked at ${pkg.receiptLifecycle.deliveryBlocked}`);
    if (pkg.receiptLifecycle && !pkg.receiptLifecycle.receiverHashVerified) insufficient.push('receiver hash verification receipt is absent');
    if (pkg.receiptLifecycle && !pkg.receiptLifecycle.verificationComplete) insufficient.push('independent verification completion is not observed');
    if (pkg.transferMismatch) insufficient.push('transfer/re-hash identity mismatch observed');
  }
  if (subject?.verificationRun) {
    if (arr(subject.verificationRun.failedChecks).length) insufficient.push(`reported failed scopes: ${arr(subject.verificationRun.failedChecks).join(', ')}`);
    if (subject.verificationRun.scopeComplete !== true && !arr(subject.verificationRun.executedChecks).length) insufficient.push('execution scope metadata is incomplete or unscoped');
    if (subject.negativeControl || (subject.statementKind || '').includes('negative')) insufficient.push('negative-control/hypothesis statement is not an observed failure');
  }
  if (obligation?.category === 'claimed_awaiting_verification') insufficient.push('verification work is claimed but no result is observed yet');
  if (obligation?.category === 'missing_transfer_receipt') insufficient.push('receiver hash/attachment receipt is missing; this is delivery state, not a product defect');
  if (!insufficient.length) insufficient.push(eligibility.eligible ? 'No known evidence insufficiency remains in the current snapshot; closure still requires the documented completion event.' : 'Evidence supports the current non-actionable classification; see eligibility reasons.');
  const whatCloses = obligation?.recommendation?.completionCriteria || obligation?.completionCriteria || obligation?.criteria || (() => {
    if (obligation?.category === 'missing_transfer_receipt' || pkg?.receiptLifecycle?.deliveryBlocked) return 'An explicit receiver hash verification / available-to-receiver receipt (or explicit acceptance/rejection) referencing the exact artifact digest; missing receipt alone never requires a replacement build.';
    if (pkg) return 'Exact-digest applicable verification evidence covering required scopes and receiver/verification completion stages; no unrelated or narrower rerun clears an active failure.';
    if (subject) return 'Later evidence explicitly referencing or matching the exact subject/revision/scope and recording closure, corrected scope result or supersession.';
    if (finding) return 'Source evidence resolving the finding condition on the current revision, with state transition recorded by reconciliation.';
    return 'Explicit source evidence satisfying the obligation on the exact normalized identity and applicability scope.';
  })();
  return {
    schemaVersion: 1, generatedAt: new Date(now).toISOString(), revision: revision || null, role: role || null,
    target: targetKey, found: true, selectionMatch: selectionMatch ? {tier: selectionMatch.tier, matchType: selectionMatch.matchType, matchValue: selectionMatch.matchValue, canonicalKey: selected.bundle?.key || null} : null, readOnly: true, advisoryOnly: true, authority: 'advisory_only_no_write_dispatch_or_approval',
    summary: {id: decisionItem.id, title: decisionItem.title, kind: obligation?.kind || (pkg ? 'package' : subject ? 'evidence_subject' : 'finding'), queue, lifecycleState: decisionItem.lifecycleState || obligation?.lifecycleState || null, foundIn: obligation?.queue || queue, productKey: decisionItem.productKey || null, receiverRoleKey: decisionItem.receiverRoleKey || null, recipientConfidence: obligation?.receiverConfidence || decisionItem.receiverConfidence || null},
    originalEvidence: cleanEvidence.slice(0, 30),
    extractedFacts: subject ? {
      commentId: subject.commentId || null, action: subject.action || null, result: subject.result ?? null, executionCompleted: subject.executionCompleted === true,
      failedChecks: arr(subject.failedChecks), passedChecks: arr(subject.passedChecks), testOutcomes: arr(subject.testOutcomes), exitCodes: arr(subject.exitCodes),
      verificationRun: subject.verificationRun || null, transfer: subject.transfer || null, receiptSignals: subject.receiptSignals || null,
      statementClaims: subject.statementClaims || null, nonFinal: subject.nonFinal === true, closedAssessment: subject.closedAssessment === true, doNotRepeat: subject.doNotRepeat === true,
      requestedAction: subject.requestedAction || null, sourceEvidence: arr(subject.sourceEvidence).slice(0, 5),
    } : obligation ? {
      kind: obligation.kind, rawSource: obligation.rawSource || null, rawId: obligation.rawId || null, gapKey: obligation.gapKey || null, title: obligation.title || null,
      requestedAction: obligation.requestedAction || null, rationale: obligation.reason || null, evidenceAuthorRoleKey: obligation.evidenceAuthorRoleKey || null,
      recipientBasis: obligation.recipientBasis || null, closure: obligation.closure || null, replacement: obligation.replacement || null,
      confirmedBlocker: obligation.confirmedBlocker || null, priorities: obligation.priorities || null,
    } : {title: decisionItem.title, category: decisionItem.category || null, reason: decisionItem.reason || null},
    normalizedIdentities: {
      artifact: {name: pkg?.name || subject?.artifactNames?.[0] || obligation?.artifactName || null, sha256: pkg?.sha256 || subject?.artifactSha256 || obligation?.artifactSha256 || null, digestAlgorithm: pkg?.digestAlgorithm || null, filenameIsDescriptiveOnly: true, identityResolution: pkg?.identityResolution || null, identityUnresolvedEvidence: pkg?.identityUnresolvedEvidence === true},
      targetCommit: obligation?.targetRevision || subject?.targetRevision || pkg?.sourceRevision || null,
      targetTree: subject?.targetTree || pkg?.sourceTree || null,
      productKey: dimensions.productKey, repository: pkg?.repository || null,
      sourceComments: sortedUnique([...(pkg?.sourceCommentIds || []), refCommentId]),
      normalizedAt: new Date(now).toISOString(),
    },
    applicableVerificationDimensions: dimensions,
    lifecycleTransitions,
    supersedingEvidence,
    rejectedEvidence,
    eligibilityDetermination: eligibility,
    dependencyState,
    priorityCalculation,
    finalRecipient: {receiverRoleKey: decisionItem.receiverRoleKey || obligation?.receiverRoleKey || null, receiverCandidates: arr(obligation?.receiverCandidates || decisionItem.receiverCandidates), confidence: obligation?.receiverConfidence || decisionItem.receiverConfidence || 'unresolved'},
    suggestedAction: obligation?.action || obligation?.requestedAction || obligation?.recommendation?.completionCriteria || (eligibility.eligible ? decisionItem.title : 'No executable assignment; inspect evidence or apply documented eligibility reason.'),
    recommendationExplanation: obligation?.recommendation || null,
    answers: {
      whyStillOpen, whyRecommended,
      whyVerificationInsufficient: sortedUnique(insufficient),
      whatChangedSincePreviousObservation: {
        previousObservationAt: priorObservation?.observedAt || priorObservation?.at || null,
        currentObservedAt: subject?.observedAt || null, evidenceOccurredAt: subject?.occurredAt || cleanEvidence.at(-1)?.occurredAt || null,
        changes: changedSincePrevious.slice(0, 20),
        note: 'Evidence occurrence time is distinct from observation/reconciliation time; missing changes mean no matching materialized change was found in this bounded view, not upstream quietness.',
      },
      whatEvidenceWouldCloseIt: whatCloses,
    },
    inspectionHistory: inspectionHistory || null,
    readOnlyProvenance: {sourcePolicy: 'materialized observed state only; no remote fetch in this request', noWrites: true, noLlm: true},
  };
}

function determinationWhy(decisionItem) {
  if (decisionItem.packageFullyCompliant === false) return 'Package is not fully compliant under current evidence.';
  return 'Retained as observed evidence or finding in the current materialized snapshot.';
}

export function explanationMarkdown(explanation) {
  if (!explanation?.found) return `# Decision explanation\n\nTarget: ${explanation?.target || 'n/a'}\n\nNot found: ${explanation?.message || 'target_not_found'}`;
  const e = explanation;
  const lines = [
    `# Decision explanation — ${e.summary.title}`,
    '',
    `Target: \`${e.target}\` · kind=${e.summary.kind} · queue=${e.summary.queue} · lifecycle=${e.summary.lifecycleState || 'unknown'} · revision=${String(e.revision || '').slice(0, 12)}`,
    '',
    '## Answers',
    `- Why open / current state: ${e.answers.whyStillOpen}`,
    `- Why recommended / not executable: ${e.answers.whyRecommended}`,
    `- Why verification is insufficient: ${e.answers.whyVerificationInsufficient.join('; ')}`,
    `- What changed since previous observation: ${e.answers.whatChangedSincePreviousObservation.changes.map(c => `${c.at || 'unknown time'} ${c.kind || ''} ${c.title || ''}`).join(' | ') || 'none recorded in bounded view'}`,
    `- What evidence would close it: ${e.answers.whatEvidenceWouldCloseIt}`,
    '',
    `## Eligibility (${e.eligibilityDetermination.queue})`,
    ...e.eligibilityDetermination.reasons.map(r => `- ${r}`),
    '',
    `## Recipient and action`,
    `- Recipient: ${e.finalRecipient.receiverRoleKey || (e.finalRecipient.receiverCandidates || []).join(', ') || 'unresolved'} (${e.finalRecipient.confidence})`,
    `- Suggested action: ${e.suggestedAction}`,
    '',
    `## Normalized identity and scope`,
    `- Artifact: ${e.normalizedIdentities.artifact.name || 'unknown'} · SHA-256=${e.normalizedIdentities.artifact.sha256 || 'unresolved'} · resolution=${e.normalizedIdentities.artifact.identityResolution || 'unresolved'}`,
    `- Target commit=${e.normalizedIdentities.targetCommit || 'unresolved'} · tree=${e.normalizedIdentities.targetTree || 'unresolved'} · product=${e.normalizedIdentities.productKey || 'unresolved'}`,
    `- Dimensions: platform=${JSON.stringify(e.applicableVerificationDimensions.platform)} hardware=${JSON.stringify(e.applicableVerificationDimensions.hardware)} execution=${JSON.stringify(e.applicableVerificationDimensions.executionScope)} profile=${JSON.stringify(e.applicableVerificationDimensions.profile)} capability=${JSON.stringify(e.applicableVerificationDimensions.verifierCapability)} missing=${e.applicableVerificationDimensions.missingDimensions.join(', ') || 'none recorded'}`,
    `- Scope: requested=${e.applicableVerificationDimensions.verificationScope.requested.join(',') || '—'} passed=${e.applicableVerificationDimensions.verificationScope.passed.join(',') || '—'} failed=${e.applicableVerificationDimensions.verificationScope.failed.join(',') || '—'} skipped=${e.applicableVerificationDimensions.verificationScope.skipped.join(',') || '—'} unavailable=${e.applicableVerificationDimensions.verificationScope.unavailable.join(',') || '—'}`,
    '',
    `## Lifecycle transitions (${e.lifecycleTransitions.length})`,
    ...e.lifecycleTransitions.slice(0, 20).map(t => `- ${t.at || 'time unknown'} ${t.from || '∅'} → ${t.to}${t.evidenceCommentId ? ` (#${t.evidenceCommentId})` : ''}${t.sourceUrl ? ` ${t.sourceUrl}` : ''}: ${t.reason || ''}`),
    '',
    `## Priority calculation`,
    `- ${e.priorityCalculation.explanation}`,
    ...(e.priorityCalculation.components ? Object.entries(e.priorityCalculation.components).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `- ${k}: ${v}`) : []),
    '',
    `## Dependencies`,
    `- blocked=${e.dependencyState.blocked} awaitingVerification=${e.dependencyState.awaitingVerification} deliveryBlocked=${e.dependencyState.deliveryBlocked || 'none'}`,
    ...(e.dependencyState.prerequisites || []).map(p => `- prerequisite: ${p}`),
    '',
    `## Original evidence (${e.originalEvidence.length})`,
    ...e.originalEvidence.slice(0, 12).map(ev => `- [${ev.kind}]${ev.commentId ? ` #${ev.commentId}` : ''}${ev.occurredAt ? ` ${ev.occurredAt}` : ''}${ev.sourceUrl ? ` ${ev.sourceUrl}` : ''}: ${String(ev.excerpt || ev.title || '').replace(/\s+/g, ' ').slice(0, 180)}`),
    '',
    `## Superseding evidence (${e.supersedingEvidence.length})`,
    ...e.supersedingEvidence.slice(0, 10).map(s => `- [${s.kind}]${s.commentId ? ` #${s.commentId}` : ''}: ${s.reason || s.result || ''}`),
    '',
    `## Rejected / non-transferable evidence (${e.rejectedEvidence.length})`,
    ...e.rejectedEvidence.slice(0, 10).map(r => `- [${r.kind}]${r.commentId ? ` #${r.commentId}` : ''}: ${r.reason || ''}${r.scopes?.length ? ` (${r.scopes.join(',')})` : ''}`),
    '',
    'Read-only advisory inspection. No dispatch, assignment, approval or write authority.',
  ];
  return lines.join('\n');
}
