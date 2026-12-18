// Deterministic operational completeness assessment. For candidates, packages,
// verification requests/claims, handoffs, decisions and work packages this
// reports required facts, observed facts, missing/conflicting evidence,
// superseded evidence, unresolved dependencies, confidence/attribution and
// whether the conclusion is safe to use. No LLM inference or arbitrary
// percentage confidence is used.

import {classifyWorkItem, classifyVerificationRequest, classifyVerificationOutcome, classifyDecision, classifyReleaseBlocker, classifyHandoff} from './operational-entities.mjs';
import {summarizeObservedPackages} from './operational-state.mjs';

const arr = value => Array.isArray(value) ? value : [];
const uniq = values => [...new Set(values.filter(Boolean))];
const norm = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const iso = value => value ? new Date(value).toISOString() : null;
function fact(key, label, status, {detail = null, evidence = [], confidence = 'unknown', blocking = null} = {}) {
  return {key, label, status, detail, evidence: arr(evidence).slice(0, 6), confidence, blocking: blocking === null ? ['missing', 'conflicting'].includes(status) : blocking};
}
function evidenceOf(subject) {
  return arr(subject?.sourceEvidence).map(ev => ({type: 'comment', commentId: ev.commentId, url: ev.url, excerpt: ev.excerpt || null}));
}
function findSubjects(subjects, predicate) {
  return subjects.filter(subject => { try { return predicate(subject); } catch { return false; } });
}
function subjectTargetsCandidate(subject, candidate, artifacts = []) {
  if (!subject) return false;
  const rev = candidate?.revision || null;
  const matchesRevision = rev && [subject.targetRevision, subject.currentRevision, subject.previousRevision].filter(Boolean).some(value => rev.startsWith(String(value)) || String(value).startsWith(rev.slice(0, 8)));
  const artifactShas = artifacts.map(a => String(a.sha256 || '').toLowerCase()).filter(Boolean);
  const subjectSha = String(subject.artifactSha256 || '').toLowerCase();
  const matchesArtifact = Boolean(subjectSha && artifactShas.some(sha => sha === subjectSha));
  const artifactNames = arr(artifacts.map(a => a.name)).filter(Boolean).map(norm);
  const matchesName = artifactNames.some(name => arr(subject.artifactNames).some(n => norm(n) === name));
  return Boolean(matchesRevision || matchesArtifact || matchesName);
}
function summaryStatus(facts) {
  if (facts.some(f => f.status === 'conflicting')) return 'conflicting';
  if (facts.some(f => f.status === 'missing')) return 'incomplete';
  return 'complete';
}
function compactReferences(evidence) {
  return arr(evidence).map(ev => ev.url || ev.commentId || ev.label || ev.id).filter(Boolean).slice(0, 5);
}

export function assessCompleteness(ctx, {applicability = null, freshness = null, role = null} = {}) {
  const now = ctx.now || Date.now();
  const subjects = arr(ctx.entities?.actionable_subject).slice().sort((a, b) => String(a.occurredAt || '').localeCompare(String(b.occurredAt || '')));
  const actionApp = applicability || {
    activeCandidate: null, candidates: [], artifacts: [], productStates: [], productDefects: [],
    verification: [], activeCandidate: null, candidateSequence: [],
  };
  const active = actionApp.activeCandidate || null;
  const candidateRecords = actionApp.candidates || actionApp.candidateSequence || [];
  const artifacts = actionApp.artifacts || [];
  const productDefects = actionApp.productDefects || [];
  const verificationRows = actionApp.verification || ctx.verification?.matrix || [];
  const notices = arr(ctx.productStates).map(p => p?.reconciled?.packaging?.notices).find(n => n && (n.recordedOwnerApproval || n.licensing))
    || arr(ctx.entities?.packaging_review).map(r => r?.validation?.noticesClaim).find(n => n && (n.recordedOwnerApproval || n.licensing))
    || null;

  // Closed exact-artifact assessment scopes prevent duplicate execution requests.
  const closedAssessments = [];
  for (const subject of subjects) {
    if (!subject.closedAssessment && !subject.doNotRepeat && !arr(subject.closedScopes).length) continue;
    const referencedSubjects = subjects.filter(other => other.id !== subject.id && arr(subject.referencedCommentIds).includes(other.commentId));
    const artifactNames = uniq([...arr(subject.artifactNames), ...referencedSubjects.flatMap(other => arr(other.artifactNames))]);
    const artifactSha256 = subject.artifactSha256 || referencedSubjects.map(other => other.artifactSha256).find(Boolean) || null;
    const scopes = uniq([...artifactNames, artifactSha256, ...referencedSubjects.map(other => other.artifactNames?.[0]), ...arr(subject.closedScopes)]).filter(Boolean);
    if (!scopes.length) continue;
    closedAssessments.push({
      id: subject.id, commentId: subject.commentId, sourceUrl: subject.sourceUrl,
      scope: scopes[0], scopes, artifactSha256, artifactNames,
      artifactIds: [], result: subject.result || referencedSubjects.map(s => s.result).find(Boolean) || null,
      executionCompleted: subject.executionCompleted === true || referencedSubjects.some(s => s.executionCompleted),
      closedAssessment: true, doNotRepeat: subject.doNotRepeat === true || referencedSubjects.some(s => s.doNotRepeat),
      reason: arr(subject.closedScopes).join('; ') || 'exact artifact scope assessed and closed for further execution',
    });
  }
  const candidateFindings = [];
  const candidateAssessments = [];
  for (const candidate of candidateRecords) {
    const isActive = Boolean(active && candidate.revision === active.revision);
    if (!isActive && !candidate.formal) continue;
    const linkedArtifacts = artifacts.filter(a => candidate.revision && (a.revision === candidate.revision || (candidate.tree && a.tree === candidate.tree) || String(candidate.revision).startsWith(String(a.revision || '').slice(0, 8))));
    const linkedSubjects = findSubjects(subjects, s => subjectTargetsCandidate(s, candidate, linkedArtifacts));
    const candidateVerification = isActive ? actionApp.activeCandidate?.exactCandidateVerification || candidate.verification?.result || null : candidate.verification?.result || null;
    const requiredFacts = [];
    requiredFacts.push(fact('candidate_identity', 'Candidate revision and git tree', candidate.revision && candidate.tree ? 'observed' : 'missing', {detail: candidate.revision && candidate.tree ? `${candidate.revision} / ${candidate.tree}` : 'candidate revision or tree is not established', evidence: candidate.sourceUrl ? [{url: candidate.sourceUrl}] : [], confidence: candidate.confidence || 'strongly_inferred'}));
    requiredFacts.push(fact('formal_declaration', 'Formal candidate declaration', candidate.formal ? 'observed' : 'missing', {detail: candidate.formal ? 'formal declaration observed' : 'no formal declaration observed; intermediate/input pin', evidence: candidate.sourceUrl ? [{url: candidate.sourceUrl}] : [], confidence: candidate.confidence || 'unknown', blocking: isActive && !candidate.formal}));
    requiredFacts.push(fact('candidate_composition', 'Candidate composition/lineage', arr(candidate.includedRevisions).length || candidate.tree ? 'observed' : 'missing', {detail: arr(candidate.includedRevisions).length ? `${candidate.includedRevisions.length} included revision record(s) observed` : candidate.tree ? 'tree observed; full included revision list not established' : 'composition not observed', evidence: candidate.sourceUrl ? [{url: candidate.sourceUrl}] : []}));
    requiredFacts.push(fact('exact_candidate_verification', 'Exact-candidate full gate verification', candidateVerification === 'verified' ? 'observed' : (['failed', 'failed_or_partial', 'partial'].includes(candidateVerification) ? 'conflicting' : 'missing'), {detail: candidateVerification === 'verified' ? 'passed exact-candidate full gate observed' : `exact-candidate full gate status: ${candidateVerification || 'not_verified'}`, evidence: certEvidence(actionApp, candidate), confidence: 'strongly_inferred', blocking: Boolean(isActive)}));
    requiredFacts.push(fact('blocking_defects', 'Confirmed blocking product defects', productDefects.some(d => d.confirmed && d.blocking && !d.resolved && (!d.revision || d.revision === candidate.revision)) ? 'conflicting' : 'observed', {detail: productDefects.some(d => d.confirmed && d.blocking && !d.resolved && (!d.revision || d.revision === candidate.revision)) ? 'confirmed blocking defect remains open for this candidate' : 'no open confirmed blocking defect observed for this candidate', evidence: productDefects.filter(d => d.confirmed && d.blocking).map(d => ({url: d.sourceUrl, label: d.title}))}));
    const packageRequired = linkedArtifacts.length > 0 || linkedSubjects.some(s => s.artifactSha256 || arr(s.artifactNames).length);
    const transferSubjects = linkedSubjects.filter(s => s.action === 'artifact_transfer' || s.transfer?.observed);
    const complianceSubjects = linkedSubjects.filter(s => s.complianceOutcome);
    const assessmentSubjects = linkedSubjects.filter(s => s.action === 'verification_assessment' || s.action === 'handoff_acknowledgement' || s.closedAssessment || s.doNotRepeat);
    if (packageRequired) {
      requiredFacts.push(fact('package_identity', 'Exact package/artifact identity (name + SHA-256)', linkedArtifacts.some(a => a.sha256 && a.name) || subjects.some(s => subjectTargetsCandidate(s, candidate, linkedArtifacts) && s.artifactSha256) ? 'observed' : 'missing', {detail: linkedArtifacts.map(a => `${a.name}:${String(a.sha256 || '').slice(0, 12)}`).join(', ') || uniq(linkedSubjects.map(s => `${arr(s.artifactNames)[0] || 'package'}:${String(s.artifactSha256 || '').slice(0, 12)}`)).join(', '), evidence: linkedSubjects.flatMap(evidenceOf)}));
      const exactMatch = transferSubjects.some(s => s.transfer?.exactMatch === true) || linkedArtifacts.some(a => a.transfer?.exactMatch === true);
      const transferConflict = transferSubjects.some(s => s.transfer?.exactMatch === false);
      requiredFacts.push(fact('transfer_receipt', 'Artifact transfer/receipt re-hash identity', exactMatch ? 'observed' : (transferConflict ? 'conflicting' : 'missing'), {detail: exactMatch ? 'transferred/re-hashed artifact hash exact match observed' : transferConflict ? 'transferred artifact hash mismatch observed' : 'no transfer/receipt hash match observed for exact package', evidence: transferSubjects.flatMap(evidenceOf), blocking: true}));
      const executionFacts = linkedSubjects.filter(s => s.action === 'verification_assessment' || s.executionCompleted || s.testOutcomes?.length);
      requiredFacts.push(fact('verification_execution_result', 'Verification execution and result separated', executionFacts.length ? (executionFacts.some(s => ['failed', 'partial', 'blocked'].includes(s.result)) ? 'conflicting' : 'observed') : 'missing', {detail: executionFacts.length ? executionFacts.map(s => `execution=${s.executionStatus || 'observed'} result=${s.result || 'observed'}${s.testOutcomes?.length ? ` counts=${s.testOutcomes.map(x => `${x.passed || 0}p/${x.failed || 0}f/${x.skipped ?? 0}s`).join(';')}` : ''}`).join(' | ') : 'no verification execution/result evidence for exact package', evidence: executionFacts.flatMap(evidenceOf)}));
      const complianceLatest = complianceSubjects.at(-1) || null;
      requiredFacts.push(fact('compliance_outcome', 'Compliance/notices outcome', complianceLatest ? (['failed_or_blocker'].includes(complianceLatest.complianceOutcome) ? 'conflicting' : 'observed') : 'missing', {detail: complianceLatest ? `compliance outcome: ${complianceLatest.complianceOutcome}` : 'no package compliance outcome observed', evidence: complianceLatest ? evidenceOf(complianceLatest) : []}));
      const outstanding = uniq(linkedSubjects.flatMap(s => arr(s.outstandingHardwareChecks)));
      requiredFacts.push(fact('outstanding_hardware_or_runtime_checks', 'Outstanding hardware/runtime checks', outstanding.length ? 'missing' : (linkedSubjects.some(s => s.action === 'verification_assessment') ? 'observed' : 'missing'), {detail: outstanding.length ? `outstanding: ${outstanding.join('; ')}` : (linkedSubjects.some(s => s.action === 'verification_assessment') ? 'no outstanding hardware check listed in observed assessment' : 'hardware/runtime check coverage not established'), evidence: linkedSubjects.flatMap(evidenceOf)}));
      const closed = assessmentSubjects.filter(s => s.closedAssessment || s.doNotRepeat);
      requiredFacts.push(fact('qa_closeout_no_repeat', 'QA assessment closure / duplicate execution avoidance', closed.length ? 'observed' : 'missing', {detail: closed.length ? closed.flatMap(s => arr(s.closedScopes)).join('; ') || 'closed for further execution' : 'no explicit closeout/no-repeat scope observed', evidence: closed.flatMap(evidenceOf), blocking: false}));
      const repro = uniq(linkedSubjects.flatMap(s => arr(s.reproducibilityLimitations)));
      requiredFacts.push(fact('reproducibility_limitations', 'Reproducibility/provenance limitations', repro.length ? 'observed' : 'missing', {detail: repro.join('; ') || 'reproducibility status not explicitly observed', evidence: assessmentSubjects.flatMap(evidenceOf), blocking: false}));
      requiredFacts.push(fact('publication_eligibility', 'Publication eligibility', 'observed', {detail: 'NOT established; observed private/evaluation/input packages are never release-ready evidence', confidence: 'confirmed', blocking: false}));
    }
    const contextFacts = [];
    const ownerApproval = notices?.recordedOwnerApproval || null;
    if (ownerApproval && ownerApproval.commentId && linkedSubjects.some(s => s.commentId === ownerApproval.commentId && s.action === 'verification_assessment')) {
      contextFacts.push(fact('decision_provenance_conflict', 'Owner decision provenance', 'conflicting', {detail: 'recorded owner approval cites a verification/assessment report instead of an owner decision record', evidence: [{url: ownerApproval.sourceUrl}]}));
    }
    if (ownerApproval) contextFacts.push(fact('owner_decision_recorded_not_authenticated', 'Recorded owner decision boundary', 'observed', {detail: `recorded via comment ${ownerApproval.commentId} (${ownerApproval.provenance}); independently authenticated owner authorization NOT granted`, evidence: [{url: ownerApproval.sourceUrl}], confidence: ownerApproval.attributionConfidence || 'strongly_inferred', blocking: false}));
    const allFacts = [...requiredFacts, ...contextFacts];
    const status = summaryStatus(allFacts);
    const missing = allFacts.filter(f => f.status === 'missing').map(f => ({key: f.key, label: f.label, detail: f.detail, blocking: f.blocking, evidence: f.evidence}));
    const conflicting = allFacts.filter(f => f.status === 'conflicting').map(f => ({key: f.key, label: f.label, detail: f.detail, evidence: f.evidence}));
    const blocking = missing.filter(f => f.blocking).length + conflicting.length;
    const assessment = {
      entityType: 'candidate', id: `candidate:${candidate.revision || candidate.key || candidate.status}`, candidateRevision: candidate.revision || null,
      candidateTree: candidate.tree || null, active: isActive, formal: candidate.formal === true, status,
      requiredFacts: requiredFacts.map(({key, label, status, detail, blocking, confidence}) => ({key, label, status, detail, blocking, confidence})),
      observedFacts: allFacts.filter(f => f.status === 'observed').map(f => ({key: f.key, detail: f.detail, evidence: compactReferences(f.evidence), confidence: f.confidence})),
      missingEvidence: missing, conflictingEvidence: conflicting,
      applicableEvidence: linkedSubjects.filter(s => s.action !== 'verification_assessment' || s.executionCompleted).map(s => ({id: s.id, action: s.action, commentId: s.commentId, sourceUrl: s.sourceUrl, summary: s.whatChanged})).slice(0, 12),
      supersededEvidence: candidate.superseded ? [{revision: candidate.revision, status: candidate.status, note: 'superseded/historical candidate; not current release evidence'}] : [],
      unresolvedDependencies: missing.filter(f => f.blocking).map(f => f.key),
      confidence: {level: candidate.confidence || 'strongly_inferred', attribution: 'observed candidate declaration'},
      safeToUse: status === 'complete' && blocking === 0,
      safeConclusion: 'public_release_not_ready',
      noFalseReleaseReady: true,
      sourceEvidence: compactReferences([...(candidate.sourceUrl ? [{url: candidate.sourceUrl}] : []), ...linkedSubjects.flatMap(evidenceOf)]),
    };
    if (isActive) candidateAssessments.push(assessment);
    else candidateFindings.push({...assessment, active: false});
  }
  if (!candidateAssessments.length) {
    candidateAssessments.push({
      entityType: 'candidate', id: 'candidate:none', active: false, status: 'incomplete',
      requiredFacts: [fact('candidate_identity', 'Active formal candidate declaration', 'missing', {detail: 'no active formal candidate declaration observed'})],
      observedFacts: [], missingEvidence: [{key: 'candidate_identity', label: 'Active formal candidate declaration', detail: 'no active formal candidate declaration observed', blocking: true}],
      conflictingEvidence: [], applicableEvidence: [], supersededEvidence: [], unresolvedDependencies: ['candidate_identity'],
      confidence: {level: 'unknown', attribution: 'no active candidate'}, safeToUse: false, safeConclusion: 'no_active_candidate', noFalseReleaseReady: true, sourceEvidence: [],
    });
  }

  // Package/artifact assessments: existing observed packages plus package facts
  // captured in actionable transfer/QA/closeout comments.
  let packageAssessments = [];
  const handledSubjects = new Set();
  for (const artifact of artifacts) {
    const linked = subjects.filter(s => ['artifact_transfer', 'verification_assessment'].includes(s.action) && ((artifact.sha256 && String(s.artifactSha256 || '').toLowerCase() === String(artifact.sha256).toLowerCase()) || (artifact.name && arr(s.artifactNames).some(name => norm(name) === norm(artifact.name)))));
    if (!linked.length && artifact.revision) {
      for (const s of subjects.filter(s => s.action === 'artifact_transfer' && s.targetRevision && String(artifact.revision).startsWith(String(s.targetRevision).slice(0, 8)))) linked.push(s);
    }
    for (const s of linked) handledSubjects.add(s.id);
    const transfer = linked.find(s => s.action === 'artifact_transfer' || s.transfer?.observed) || null;
    const execution = linked.filter(s => s.action === 'verification_assessment' || s.executionCompleted) || [];
    const compliance = linked.find(s => s.complianceOutcome) || null;
    const closed = linked.filter(s => s.closedAssessment || s.doNotRepeat);
    const outstanding = uniq(linked.flatMap(s => arr(s.outstandingHardwareChecks)));
    const repro = uniq([...(artifact.limitations || []), ...linked.flatMap(s => arr(s.reproducibilityLimitations))]);
    const facts = [
      fact('package_identity', 'Package name and SHA-256 identity', artifact.name && artifact.sha256 ? 'observed' : 'missing', {detail: `${artifact.name || 'unnamed artifact'}: ${artifact.sha256 || 'sha256 not observed'}`, evidence: artifact.sourceUrl ? [{url: artifact.sourceUrl}] : [], confidence: 'confirmed'}),
      fact('source_binding', 'Source revision/tree binding', artifact.revision ? 'observed' : 'missing', {detail: `source revision ${artifact.revision || 'not observed'}${artifact.tree ? ` tree ${artifact.tree}` : ''}; exact match to active candidate: ${artifact.currentForActiveCandidate === true ? 'yes' : 'no/not established'}`, confidence: 'strongly_inferred', evidence: artifact.sourceUrl ? [{url: artifact.sourceUrl}] : []}),
      fact('transfer_receipt', 'Transfer/receipt exact hash', transfer?.transfer?.exactMatch === true || artifact.transfer?.exactMatch === true ? 'observed' : (transfer?.transfer?.exactMatch === false ? 'conflicting' : 'missing'), {detail: transfer?.transfer?.exactMatch === true || artifact.transfer?.exactMatch === true ? 'exact transferred/re-hashed hash match observed' : transfer?.transfer?.exactMatch === false ? 'transfer hash mismatch observed' : 'no artifact transfer/receipt evidence for this exact package', evidence: transfer ? evidenceOf(transfer) : [], blocking: true}),
      fact('verification_execution_result', 'Verification execution and test/compliance result', execution.length ? (execution.some(s => ['failed', 'partial', 'blocked'].includes(s.result)) ? 'conflicting' : 'observed') : 'missing', {detail: execution.length ? execution.map(s => `execution=${s.executionStatus || 'observed'} result=${s.result || 'observed'}${s.testOutcomes?.length ? ` (${s.testOutcomes.map(t => `${t.passed || 0}p/${t.failed || 0}f/${t.skipped ?? 0}s`).join(';')})` : ''}`).join(' | ') : 'verification execution/result for this package not observed', evidence: execution.flatMap(evidenceOf)}),
      fact('compliance_notices', 'Compliance/notices outcome', compliance ? (compliance.complianceOutcome === 'failed_or_blocker' ? 'conflicting' : 'observed') : 'missing', {detail: compliance ? `compliance outcome=${compliance.complianceOutcome}` : 'compliance outcome not observed for this package', evidence: compliance ? evidenceOf(compliance) : []}),
      fact('qa_closeout_no_repeat', 'QA assessment closure / no-repeat scope', closed.length ? 'observed' : 'missing', {detail: closed.length ? closed.flatMap(s => arr(s.closedScopes)).join('; ') : 'no explicit closeout/no-repeat scope observed', evidence: closed.flatMap(evidenceOf), blocking: false}),
      fact('outstanding_hardware_runtime_checks', 'Outstanding hardware/runtime checks', outstanding.length ? 'missing' : (linked.some(s => s.action === 'verification_assessment') ? 'observed' : 'missing'), {detail: outstanding.length ? outstanding.join('; ') : (linked.some(s => s.action === 'verification_assessment') ? 'no outstanding hardware check listed' : 'hardware/runtime coverage not established'), evidence: linked.flatMap(evidenceOf), blocking: false}),
      fact('reproducibility_limitations', 'Reproducibility/provenance limitations', repro.length ? 'observed' : 'missing', {detail: repro.join('; ') || 'reproducibility status not explicitly observed', evidence: execution.flatMap(evidenceOf), blocking: false}),
      fact('publication_eligibility', 'Publication eligibility', 'observed', {detail: 'NOT release-ready; private/evaluation/input artifacts are not publication authorization', confidence: 'confirmed', blocking: false}),
    ];
    const status = summaryStatus(facts);
    const missing = facts.filter(f => f.status === 'missing');
    const conflicting = facts.filter(f => f.status === 'conflicting');
    packageAssessments.push({
      entityType: 'package', id: `package:${artifact.id || artifact.name}`, name: artifact.name, sha256: artifact.sha256 || null,
      artifactKind: artifact.kind || (artifact.artifactKind || null), activeCandidateMatch: artifact.currentForActiveCandidate === true,
      nonFinal: linked.some(s => s.nonFinal) || /eval|input|non[- ]final|rebuild/i.test(`${artifact.name || ''} ${artifact.kind || ''}`),
      status, requiredFacts: facts.map(({key, label, status, detail, blocking, confidence}) => ({key, label, status, detail, blocking, confidence})),
      observedFacts: facts.filter(f => f.status === 'observed').map(f => ({key: f.key, detail: f.detail, evidence: compactReferences(f.evidence), confidence: f.confidence})),
      missingEvidence: missing.map(f => ({key: f.key, label: f.label, detail: f.detail, blocking: f.blocking})),
      conflictingEvidence: conflicting.map(f => ({key: f.key, label: f.label, detail: f.detail})),
      applicableEvidence: linked.map(s => ({id: s.id, action: s.action, commentId: s.commentId, sourceUrl: s.sourceUrl, summary: s.whatChanged})).slice(0, 12),
      supersededEvidence: artifact.supersededBy ? [{by: artifact.supersededBy, note: 'superseded private artifact'}] : [],
      unresolvedDependencies: missing.filter(f => f.blocking).map(f => f.key),
      confidence: {level: 'strongly_inferred', attribution: 'observed comment/artifact evidence'},
      safeToUse: status === 'complete', safeConclusion: 'not_publication_eligible', doNotRepeatVerification: closed.some(s => s.doNotRepeat) || closedAssessments.some(c => c.artifactSha256 && artifact.sha256 && c.artifactSha256 === artifact.sha256),
      transferExactMatch: transfer?.transfer?.exactMatch === true || artifact.transfer?.exactMatch === true,
      complianceOutcome: compliance?.complianceOutcome || null,
      executionResult: execution.some(s => ['failed', 'partial', 'blocked'].includes(s.result)) ? 'failed_or_partial' : execution.length ? 'observed' : null,
      executionStatus: execution.map(s => s.executionStatus).filter(Boolean).join('; ') || null,
      testOutcomes: execution.flatMap(s => arr(s.testOutcomes)),
      sourceEvidence: compactReferences([...(artifact.sourceUrl ? [{url: artifact.sourceUrl}] : []), ...linked.flatMap(evidenceOf)]),
    });
  }
  for (const subject of subjects) {
    if (handledSubjects.has(subject.id)) continue;
    const zipNames = arr(subject.artifactNames).filter(name => /\.(?:zip|tar\.gz|tgz|tar\.bz2|tar\.xz|7z|whl|deb|rpm|dmg|pkg|exe|bin)$/i.test(String(name)));
    if (!zipNames.length) continue;
    if (!['artifact_transfer', 'verification_assessment'].includes(subject.action)) continue;
    handledSubjects.add(subject.id);
    subject.artifactNames = zipNames;
    const related = subjects.filter(s => s.id !== subject.id && subjectTargetsCandidate(s, {revision: subject.targetRevision}, [{name: arr(subject.artifactNames)[0], sha256: subject.artifactSha256, revision: subject.targetRevision}]));
    const linked = uniqSubjects([subject, ...related]).filter(s => s.artifactSha256 && subject.artifactSha256 ? s.artifactSha256 === subject.artifactSha256 : true);
    const transferSubject = linked.find(s => s.action === 'artifact_transfer' || s.transfer?.observed) || null;
    const assessmentSubject = linked.find(s => s.executionCompleted || s.result) || null;
    const complianceSubject = linked.find(s => s.complianceOutcome) || null;
    const closed = linked.filter(s => s.closedAssessment || s.doNotRepeat);
    const outstanding = uniq(linked.flatMap(s => arr(s.outstandingHardwareChecks)));
    const facts = [
      fact('package_identity', 'Package name and SHA-256 identity', subject.artifactSha256 && (arr(subject.artifactNames)[0] || subject.whatChanged) ? 'observed' : 'missing', {detail: `${arr(subject.artifactNames)[0] || 'observed package'} SHA-256 ${subject.artifactSha256 || 'not observed'}`, evidence: evidenceOf(subject), confidence: 'strongly_inferred'}),
      fact('source_binding', 'Source revision/tree binding', subject.targetRevision || arr(subject.artifactNames).length ? 'observed' : 'missing', {detail: `observed source/target revision ${subject.targetRevision || 'not explicit'}; active candidate match ${active?.revision && subject.targetRevision && active.revision.startsWith(String(subject.targetRevision).slice(0, 8)) ? 'yes' : 'not established'}`, evidence: evidenceOf(subject), confidence: subject.confidence}),
      fact('transfer_receipt', 'Artifact transfer/receipt exact hash', transferSubject?.transfer?.exactMatch === true ? 'observed' : (transferSubject?.transfer?.exactMatch === false ? 'conflicting' : 'missing'), {detail: transferSubject?.transfer?.exactMatch === true ? 'exact match of expected and re-hashed package SHA-256 observed' : transferSubject?.transfer?.exactMatch === false ? 'transfer hash mismatch observed' : 'transfer/receipt evidence not observed for this exact package', evidence: transferSubject ? evidenceOf(transferSubject) : [], blocking: true}),
      fact('verification_execution_result', 'Verification execution and result', assessmentSubject ? (['failed', 'partial', 'blocked'].includes(assessmentSubject.result) ? 'conflicting' : 'observed') : 'missing', {detail: assessmentSubject ? `execution=${assessmentSubject.executionStatus || 'observed'} result=${assessmentSubject.result || 'observed'}${assessmentSubject.testOutcomes?.length ? ` (${assessmentSubject.testOutcomes.map(t => `${t.passed || 0}p/${t.failed || 0}f/${t.skipped ?? 0}s`).join(';')})` : ''}` : 'verification execution/result evidence missing', evidence: assessmentSubject ? evidenceOf(assessmentSubject) : []}),
      fact('compliance_notices', 'Compliance/notices outcome', complianceSubject ? (complianceSubject.complianceOutcome === 'failed_or_blocker' ? 'conflicting' : 'observed') : 'missing', {detail: complianceSubject ? `compliance outcome=${complianceSubject.complianceOutcome}` : 'compliance outcome not observed', evidence: complianceSubject ? evidenceOf(complianceSubject) : []}),
      fact('qa_closeout_no_repeat', 'QA assessment closure / no-repeat scope', closed.length ? 'observed' : 'missing', {detail: closed.length ? closed.flatMap(s => arr(s.closedScopes)).join('; ') || (closed.some(s => s.action === 'handoff_acknowledgement') ? 'release/QA acknowledgement recorded' : 'closed') : 'no explicit closeout/no-repeat evidence', evidence: closed.flatMap(evidenceOf), blocking: false}),
      fact('non_final_input_boundary', 'Evaluation/input vs release-candidate status', subject.nonFinal || linked.some(s => s.nonFinal) ? 'observed' : 'missing', {detail: subject.nonFinal || linked.some(s => s.nonFinal) ? 'explicitly marked non-final/evaluation/input only; not a release candidate' : 'finality/input status not explicitly observed', evidence: evidenceOf(subject), blocking: false}),
      fact('outstanding_hardware_runtime_checks', 'Outstanding hardware/runtime checks', outstanding.length ? 'missing' : (assessmentSubject ? 'observed' : 'missing'), {detail: outstanding.length ? outstanding.join('; ') : (assessmentSubject ? 'no outstanding hardware checks listed in observed assessment' : 'hardware/runtime check coverage not established'), evidence: evidenceOf(subject), blocking: false}),
      fact('publication_eligibility', 'Publication eligibility', 'observed', {detail: 'NOT release-ready; authentic/transfer-verified package identity does not establish compliance, verification or authorization', confidence: 'confirmed', blocking: false}),
    ];
    const status = summaryStatus(facts);
    packageAssessments.push({
      entityType: 'package', id: `package:${subject.artifactSha256?.slice(0, 12) || subject.commentId}`, name: arr(subject.artifactNames)[0] || subject.whatChanged,
      sha256: subject.artifactSha256, sourceRevision: subject.targetRevision, commentId: subject.commentId, sourceUrl: subject.sourceUrl,
      artifactKind: subject.nonFinal ? 'evaluation_or_input_package' : (transferSubject ? 'reported_transfer_package' : 'observed_artifact'),
      nonFinal: subject.nonFinal || linked.some(s => s.nonFinal), status,
      requiredFacts: facts.map(({key, label, status, detail, blocking, confidence}) => ({key, label, status, detail, blocking, confidence})),
      observedFacts: facts.filter(f => f.status === 'observed').map(f => ({key: f.key, detail: f.detail, evidence: compactReferences(f.evidence), confidence: f.confidence})),
      missingEvidence: facts.filter(f => f.status === 'missing').map(f => ({key: f.key, label: f.label, detail: f.detail, blocking: f.blocking})),
      conflictingEvidence: facts.filter(f => f.status === 'conflicting').map(f => ({key: f.key, label: f.label, detail: f.detail})),
      applicableEvidence: linked.map(s => ({id: s.id, action: s.action, commentId: s.commentId, sourceUrl: s.sourceUrl, summary: s.whatChanged})).slice(0, 12),
      supersededEvidence: subject.action === 'target_amendment' ? arr(subject.supersededEvidence) : [],
      unresolvedDependencies: facts.filter(f => f.status === 'missing' && f.blocking).map(f => f.key),
      confidence: {level: subject.confidence || 'strongly_inferred', attribution: 'recorded observation/assessment'},
      safeToUse: status === 'complete', safeConclusion: 'not_publication_eligible',
      doNotRepeatVerification: closed.some(s => s.doNotRepeat) || subject.doNotRepeat === true || subject.closedAssessment === true,
      transferExactMatch: transferSubject?.transfer?.exactMatch === true,
      complianceOutcome: complianceSubject?.complianceOutcome || null,
      executionResult: assessmentSubject ? (['failed', 'partial', 'blocked'].includes(assessmentSubject.result) ? 'failed_or_partial' : assessmentSubject.result || 'observed') : null,
      executionStatus: assessmentSubject?.executionStatus || null,
      testOutcomes: arr(assessmentSubject?.testOutcomes),
      sourceEvidence: compactReferences(linked.flatMap(evidenceOf)),
    });
  }

  // Align package assessments with the shared canonical package summary so
  // coordinate, complete, Observed Board and release dashboard agree, and
  // collapse duplicate observed rows for the same artifact hash/name.
  const canonicalPackages = summarizeObservedPackages(ctx.entities, active);
  const mergedPackages = new Map();
  for (const pkg of packageAssessments) {
    const canon = (pkg.sha256 && canonicalPackages.find(item => item.sha256 && String(item.sha256).toLowerCase() === String(pkg.sha256).toLowerCase()))
      || (!pkg.sha256 && canonicalPackages.find(item => !item.sha256 && pkg.name && item.name && norm(item.name) === norm(pkg.name)))
      || (!pkg.sha256 && canonicalPackages.find(item => pkg.name && item.name && norm(item.name) === norm(pkg.name)))
      || null;
    let aligned = canon ? {
      ...pkg, name: canon.name || pkg.name, sha256: canon.sha256 || pkg.sha256,
      identityResolution: canon.identityResolution || pkg.identityResolution || null,
      identityUnresolvedEvidence: canon.identityUnresolvedEvidence === true,
      receiptLifecycle: canon.receiptLifecycle || null, receiptHashVerified: canon.receiptHashVerified === true,
      receiptTransferState: canon.receiptTransferState || null,
      failedScopeProvenance: canon.failedScopeProvenance || null,
      unresolvedFailureScopes: canon.unresolvedFailureScopes || [],
      sourceRevision: canon.sourceRevision || pkg.sourceRevision || null, artifactKind: canon.artifactKind || pkg.artifactKind || null,
      nonFinal: canon.nonFinal === true, transferExactMatch: canon.transferExactMatch === true,
      transferMismatch: canon.transferMismatch === true, transferState: canon.transferState || null,
      complianceOutcome: canon.complianceOutcome || null, scopedComplianceOutcome: canon.scopedComplianceOutcome || null,
      executionResult: canon.executionResult || null, packageFullyCompliant: canon.packageFullyCompliant ?? null,
      verifierRevision: canon.verifierRevision || null, currentVerificationRun: canon.currentVerificationRun || null,
      historicalVerificationRuns: canon.historicalVerificationRuns || [], failedScopes: canon.failedScopes || [],
      unaffectedScopedChecks: canon.unaffectedScopedChecks || [], supersededOverallPass: canon.supersededOverallPass === true,
      doNotRepeatVerification: pkg.doNotRepeatVerification === true || canon.closedForFurtherExecution === true,
    } : pkg;
    if (canon) {
      const setFact = (key, label, status, detail, evidence = [], blocking = null) => {
        const existing = arr(aligned.requiredFacts).find(item => item.key === key);
        const next = {key, label, status, detail, blocking: blocking === null ? ['missing', 'conflicting'].includes(status) : blocking, evidence, confidence: 'strongly_inferred'};
        aligned.requiredFacts = existing ? arr(aligned.requiredFacts).map(item => item.key === key ? next : item) : [...arr(aligned.requiredFacts), next];
        aligned.missingEvidence = arr(aligned.missingEvidence).filter(item => item.key !== key);
        aligned.conflictingEvidence = arr(aligned.conflictingEvidence).filter(item => item.key !== key);
        if (status === 'missing') aligned.missingEvidence = [...aligned.missingEvidence, {key, label, detail, blocking: next.blocking}];
        if (status === 'conflicting') aligned.conflictingEvidence = [...aligned.conflictingEvidence, {key, label, detail}];
      };
      if (canon.name && canon.sha256) setFact('package_identity', 'Package name and SHA-256 identity', 'observed', `${canon.name}: ${canon.sha256}`, canon.sourceUrl ? [{url: canon.sourceUrl}] : [], true);
      if (canon.receiptLifecycle?.receiverHashVerified === true) setFact('transfer_receipt', 'Artifact transfer/receipt re-hash identity', 'observed', `receiver hash verified receipt observed${canon.receiptLifecycle.intendedReceiver ? ` by ${canon.receiptLifecycle.intendedReceiver}` : ''}${canon.receiptLifecycle.latestAt ? ` at ${canon.receiptLifecycle.latestAt}` : ''}; sender=${canon.receiptLifecycle.sender || 'unknown'}; intermediary=${canon.receiptLifecycle.intermediary || 'unknown'}; independentVerifier=${canon.receiptLifecycle.independentVerifier || 'unclaimed'}`, [], true);
      else if (canon.transferExactMatch === true) setFact('transfer_receipt', 'Artifact transfer/receipt re-hash identity', 'observed', 'exact transferred/re-hashed artifact hash agreement observed', [], true);
      else if (canon.transferMismatch === true) setFact('transfer_receipt', 'Artifact transfer/receipt re-hash identity', 'conflicting', 'transferred/re-hashed artifact hash mismatch observed', [], true);
      else if (canon.receiptLifecycle?.deliveryBlocked) setFact('transfer_receipt', 'Artifact transfer/receipt re-hash identity', 'missing', canon.receiptLifecycle.note || 'delivery/attachment receipt incomplete; not a product defect', [], true);
      const latestRun = canon.currentVerificationRun || null;
      const failedScopeText = latestRun?.failedChecks?.length ? latestRun.failedChecks.join(', ') : arr(canon.failedScopes).join(', ');
      if (canon.executionResult === 'failed_or_partial' || failedScopeText) {
        setFact('verification_execution_result', 'Verification execution and test/compliance result', 'conflicting', `latest verifier ${latestRun?.verifierRevision || canon.verifierRevision || 'unknown'} failed scope(s): ${failedScopeText || 'verification result failed'}; unaffected scoped checks remain valid: ${arr(canon.unaffectedScopedChecks).slice(0, 16).join(', ') || 'see evidence'}${canon.supersededOverallPass ? '; earlier overall pass is historical/superseded' : ''}`, latestRun?.sourceUrl ? [{url: latestRun.sourceUrl}] : [], true);
      } else if (canon.executionResult === 'passed') {
        setFact('verification_execution_result', 'Verification execution and test/compliance result', 'observed', latestRun ? `latest verifier ${latestRun.verifierRevision || 'unknown'} passed (${latestRun.counts?.passed ?? '?'} passed, ${latestRun.counts?.failed ?? 0} failed)` : 'verification result passed', latestRun?.sourceUrl ? [{url: latestRun.sourceUrl}] : [], true);
      }
      if (canon.complianceOutcome === 'failed_or_blocker') setFact('compliance_notices', 'Compliance/notices/package outcome', 'conflicting', `package compliance outcome failed/blocker${canon.scopedComplianceOutcome === 'passed' ? '; scoped notices check passed but package not fully compliant' : ''}`, latestRun?.sourceUrl ? [{url: latestRun.sourceUrl}] : [], true);
      else if (canon.complianceOutcome === 'passed' && !failedScopeText) setFact('compliance_notices', 'Compliance/notices/package outcome', 'observed', 'compliance outcome passed', [], true);
      if (canon.packageFullyCompliant === false) {
        setFact('package_full_compliance', 'Package fully compliant across current verification scopes', 'conflicting', `not fully compliant: failed scope(s) ${failedScopeText || 'see verification'}; unaffected scoped checks preserved: ${arr(canon.unaffectedScopedChecks).slice(0, 16).join(', ') || 'see evidence'}${canon.historicalVerificationRuns?.length ? `; historical verifier runs preserved: ${canon.historicalVerificationRuns.map(run => `${run.verifierRevision || run.commentId}:${run.result}`).join(', ')}` : ''}`, latestRun?.sourceUrl ? [{url: latestRun.sourceUrl}] : [], true);
      } else if (canon.packageFullyCompliant === true) {
        aligned.conflictingEvidence = arr(aligned.conflictingEvidence).filter(item => item.key !== 'package_full_compliance');
      }
      if (canon.closedForFurtherExecution === true) setFact('qa_closeout_no_repeat', 'QA assessment closure / duplicate execution avoidance', 'observed', arr(canon.closedScopes).join('; ') || 'closed for further execution / no repeat', [], false);
      if (latestRun?.counts) {
        aligned.testOutcomes = [latestRun.counts];
        aligned.executionStatus = `latest verifier ${latestRun.verifierRevision || 'unknown'}: ${latestRun.counts.passed ?? 0} passed, ${latestRun.counts.failed ?? 0} failed, ${latestRun.counts.skipped ?? 0} skipped`;
      }
      if (latestRun?.sourceUrl) {
        aligned.sourceEvidence = uniq([latestRun.sourceUrl, ...arr(aligned.sourceEvidence)]);
        const latestEvidence = {id: `verification-run:${latestRun.commentId || latestRun.verifierRevision || 'latest'}`, action: 'verification_run', commentId: latestRun.commentId || null, sourceUrl: latestRun.sourceUrl, summary: `latest verifier ${latestRun.verifierRevision || 'unknown'}: ${latestRun.result || 'unknown'}${failedScopeText ? `; failed scopes: ${failedScopeText}` : ''}`};
        aligned.applicableEvidence = [...arr(aligned.applicableEvidence).filter(item => item.id !== latestEvidence.id), latestEvidence].slice(-12);
      }
    }
    const key = aligned.sha256 ? `sha:${String(aligned.sha256).toLowerCase()}` : `name:${norm(aligned.name || pkg.id)}`;
    if (!mergedPackages.has(key)) mergedPackages.set(key, aligned);
    else {
      const existing = mergedPackages.get(key);
      const mergeUnique = (a, b, k = item => `${item.key || item.code}|${item.label || item.detail || ''}`) => { const seen = new Set(); return [...arr(a), ...arr(b)].filter(item => { const id = k(item); if (seen.has(id)) return false; seen.add(id); return true; }); };
      const factMap = new Map();
      for (const item of [...arr(existing.requiredFacts), ...arr(aligned.requiredFacts)]) {
        const current = factMap.get(item.key);
        if (!current || (current.status !== 'observed' && item.status === 'observed') || (current.status === 'missing' && item.status === 'conflicting')) factMap.set(item.key, item);
      }
      existing.requiredFacts = [...factMap.values()];
      existing.missingEvidence = mergeUnique(existing.missingEvidence, aligned.missingEvidence, item => item.key || item.code);
      existing.conflictingEvidence = mergeUnique(existing.conflictingEvidence, aligned.conflictingEvidence, item => item.key || item.code);
      existing.requiredFacts.filter(f => f.status === 'missing').forEach(f => { if (!existing.missingEvidence.some(g => (g.key || g.code) === f.key)) existing.missingEvidence.push({key: f.key, label: f.label, detail: f.detail, blocking: f.blocking}); });
      existing.requiredFacts.filter(f => f.status === 'conflicting').forEach(f => { if (!existing.conflictingEvidence.some(g => (g.key || g.code) === f.key)) existing.conflictingEvidence.push({key: f.key, label: f.label, detail: f.detail}); });
      existing.missingEvidence = existing.missingEvidence.filter(g => !existing.requiredFacts.some(f => f.key === (g.key || g.code) && f.status !== 'missing'));
      existing.conflictingEvidence = existing.conflictingEvidence.filter(g => !existing.requiredFacts.some(f => f.key === (g.key || g.code) && f.status !== 'conflicting'));
      existing.applicableEvidence = mergeUnique(existing.applicableEvidence, aligned.applicableEvidence, item => item.id || item.commentId || JSON.stringify(item)).slice(-12);
      existing.sourceEvidence = uniq([...arr(aligned.sourceEvidence), ...arr(existing.sourceEvidence)]).slice(0, 12);
      existing.doNotRepeatVerification = existing.doNotRepeatVerification === true || aligned.doNotRepeatVerification === true;
      existing.testOutcomes = arr(aligned.testOutcomes).length ? aligned.testOutcomes : existing.testOutcomes;
      existing.executionStatus = aligned.executionStatus || existing.executionStatus;
      existing.sourceRevision = aligned.sourceRevision || existing.sourceRevision;
    }
  }
  packageAssessments = [...mergedPackages.values()].sort((a, b) => Number(Boolean(b.sha256)) - Number(Boolean(a.sha256)) || String(a.name || '').localeCompare(String(b.name || ''))).map(pkg => {
    const facts = arr(pkg.requiredFacts);
    const missing = arr(pkg.missingEvidence);
    const conflicting = arr(pkg.conflictingEvidence);
    const status = facts.length ? summaryStatus(facts) : pkg.status;
    return {
      ...pkg, status,
      observedFacts: facts.filter(f => f.status === 'observed').map(f => ({key: f.key, detail: f.detail, evidence: compactReferences(f.evidence), confidence: f.confidence})),
      unresolvedDependencies: missing.filter(f => f.blocking).map(f => f.key),
      safeToUse: status === 'complete',
    };
  });

  // Verification requests / claims, including prose actionable requests not in legacy extraction.
  const requestAssessments = [];
  const existingRequestComments = new Set();
  const verificationRequestsInput = arr(ctx.verification?.requests).length ? ctx.verification.requests : arr(ctx.entities?.verification_request);
  const verificationOutcomesInput = arr(ctx.verification?.matrix).length ? ctx.verification.matrix : arr(ctx.entities?.verification);
  for (const request of verificationRequestsInput) {
    const commentId = /#issuecomment-(\d+)/.exec(request.sourceUrl || '')?.[1] || (String(request.id || '').match(/comment:(\d+)/)?.[1] || null);
    if (commentId) existingRequestComments.add(commentId);
    const classification = classifyVerificationRequest(request, {outcomes: verificationOutcomesInput.map(o => ({...o, ...classifyVerificationOutcome(o)})), closedAssessments, activeCandidate: active});
    const facts = [
      fact('target_identity', 'Target artifact/revision identity', request.primaryRevision || (request.summary || request.title || '').match(/\bartifact|`[a-f0-9]{7,40}`/i) ? 'observed' : 'missing', {detail: request.primaryRevision ? `revision ${request.primaryRevision}` : 'no explicit target revision/artifact in structured request', evidence: request.sourceUrl ? [{url: request.sourceUrl}] : [], confidence: request.confidence || 'strongly_inferred', blocking: false}),
      fact('verification_scope', 'Requested verification scope', request.summary || request.title ? 'observed' : 'missing', {detail: request.summary || request.title || '', evidence: request.sourceUrl ? [{url: request.sourceUrl}] : []}),
      fact('responsible_target', 'Target/owning role', request.targetRoleKey || request.ownerRoleKey ? 'observed' : 'missing', {detail: request.targetRoleKey || request.ownerRoleKey || 'target role not observed', evidence: request.sourceUrl ? [{url: request.sourceUrl}] : [], blocking: false}),
      fact('result_or_duplicate_status', 'Matching result or closure', classification.classification === 'matched_result_observed' ? (classification.matchedResult?.result === 'passed' ? 'observed' : 'conflicting') : classification.classification === 'satisfied_by_closed_assessment' ? 'observed' : 'missing', {detail: classification.duplicateAvoidance ? classification.duplicateAvoidance.reason : classification.matchedResult ? `matched result ${classification.matchedResult.result} (${classification.matchedResult.executionStatus})` : 'no matching completed verification result observed', evidence: request.sourceUrl ? [{url: request.sourceUrl}] : [], blocking: classification.classification === 'pending_actionable'}),
    ];
    const status = summaryStatus(facts);
    const missing = facts.filter(f => f.status === 'missing');
    requestAssessments.push({
      entityType: 'verification_request', id: request.id, title: request.title, status: classification.classification,
      occurredAt: request.requestedAt || request.sourceTimestamp || request.observedAt || null,
      sourceUrl: request.sourceUrl || request.source?.url || null,
      productKey: request.productKey || null, targetRoleKey: request.targetRoleKey || null, ownerRoleKey: request.ownerRoleKey || null,
      isClaim: request.isClaim === true, actionable: classification.actionable, duplicateAvoidance: classification.duplicateAvoidance,
      matchedResult: classification.matchedResult, currentStatus: request.status,
      requiredFacts: facts.map(({key, label, status, detail, blocking}) => ({key, label, status, detail, blocking})),
      observedFacts: facts.filter(f => f.status === 'observed').map(f => ({key: f.key, detail: f.detail, evidence: compactReferences(f.evidence)})),
      missingEvidence: missing.map(f => ({key: f.key, label: f.label, detail: f.detail, blocking: f.blocking})),
      conflictingEvidence: facts.filter(f => f.status === 'conflicting').map(f => ({key: f.key, label: f.label, detail: f.detail})),
      applicableEvidence: classification.matchedResult ? [classification.matchedResult] : [],
      supersededEvidence: classification.classification === 'superseded_candidate_claim' ? [{reason: 'target revision differs from active candidate'}] : [],
      unresolvedDependencies: missing.filter(f => f.blocking).map(f => f.key),
      confidence: {level: request.confidence || 'strongly_inferred', attribution: request.isClaim ? 'observed claim, not confirmation' : 'observed verification request'},
      safeToUse: !classification.actionable ? true : status === 'complete',
      safeConclusion: classification.actionable ? 'verification_obligation_open' : classification.classification === 'satisfied_by_closed_assessment' ? 'do_not_repeat_already_closed_exact_scope' : classification.matchedResult?.result === 'passed' ? 'verification_result_observed' : 'status_observed_not_complete',
      sourceEvidence: compactReferences(request.sourceUrl ? [{url: request.sourceUrl}] : []),
    });
  }
  const proseRequestSubjects = subjects.filter(s => ['verification_request', 'verification_request_and_assembly', 'target_amendment', 'verification_claim'].includes(s.action) && !existingRequestComments.has(s.commentId) && !s.owner_decision && (s.targetRevision || arr(s.artifactNames).length || s.commentId));
  for (const subject of proseRequestSubjects) {
    const isAmendment = subject.action === 'target_amendment';
    const isClaim = subject.action === 'verification_claim' || subject.claimContext === true;
    const facts = [
      fact('target_identity', 'Target revision/branch/artifact', subject.targetRevision || subject.targetBranch || arr(subject.artifactNames).length ? 'observed' : 'missing', {detail: `${subject.targetRevision || 'no explicit revision'}${subject.targetBranch ? ` branch ${subject.targetBranch}` : ''}${arr(subject.artifactNames).length ? ` artifact ${arr(subject.artifactNames)[0]}` : ''}`, evidence: evidenceOf(subject), confidence: subject.confidence}),
      fact('requested_action', 'Requested action/scope', subject.requestedAction || subject.whatChanged ? 'observed' : 'missing', {detail: subject.requestedAction || subject.whatChanged, evidence: evidenceOf(subject)}),
      fact('responsible_target', 'Target/owning role', subject.responsibleRoleKey || arr(subject.affectedRoleKeys).length ? 'observed' : 'missing', {detail: arr(subject.affectedRoleKeys).join(', ') || 'role not established from text', evidence: evidenceOf(subject), blocking: true}),
      fact('result_or_duplicate_status', 'Matched result / closure', 'missing', {detail: 'no matching completed verification result observed for this request/amendment', evidence: evidenceOf(subject), blocking: true}),
    ];
    const missing = facts.filter(f => f.status === 'missing');
    requestAssessments.push({
      entityType: 'actionable_request', id: subject.id, commentId: subject.commentId, sourceUrl: subject.sourceUrl,
      title: subject.whatChanged, action: subject.action, status: isAmendment ? 'target_amendment' : (isClaim ? 'claimed' : 'pending_actionable'),
      occurredAt: subject.occurredAt || null, actionable: !isClaim, lifecycleState: isClaim ? 'claimed' : (isAmendment ? 'proposed' : 'requested'),
      productKey: subject.productKey, targetRoleKeys: arr(subject.affectedRoleKeys), responsibleRoleKey: subject.responsibleRoleKey,
      targetRevision: subject.targetRevision, targetBranch: subject.targetBranch, artifactSha256: subject.artifactSha256,
      artifactNames: subject.artifactNames || [], requestedAction: subject.requestedAction,
      requiredFacts: facts.map(({key, label, status, detail, blocking}) => ({key, label, status, detail, blocking})),
      observedFacts: facts.filter(f => f.status === 'observed').map(f => ({key: f.key, detail: f.detail, evidence: compactReferences(f.evidence)})),
      missingEvidence: missing.map(f => ({key: f.key, label: f.label, detail: f.detail, blocking: f.blocking})),
      conflictingEvidence: [], applicableEvidence: [{id: subject.id, commentId: subject.commentId, sourceUrl: subject.sourceUrl}],
      supersededEvidence: isAmendment ? arr(subject.supersededEvidence) : [],
      unresolvedDependencies: missing.filter(f => f.blocking).map(f => f.key),
      confidence: {level: subject.confidence || 'strongly_inferred', attribution: 'observed comment instruction/amendment'},
      safeToUse: isClaim ? true : false, safeConclusion: isClaim ? 'claimed_awaiting_verification_result' : 'actionable_request_requires_followup',
      doNotRepeatVerification: subject.closedAssessment === true,
      sourceEvidence: compactReferences(evidenceOf(subject)),
    });
  }
  // Supersede earlier prose requests for the same product/branch/subject when an amendment arrives.
  const amendments = requestAssessments.filter(r => r.status === 'target_amendment');
  for (const amendment of amendments) {
    for (const other of requestAssessments) {
      if (other.id === amendment.id || other.status === 'satisfied_by_closed_assessment') continue;
      if ((other.targetBranch && other.targetBranch === amendment.targetBranch) || (other.productKey && other.productKey === amendment.productKey && other.entityType === 'actionable_request')) {
        if (other.targetRevision && amendment.targetRevision && other.targetRevision !== amendment.targetRevision) {
          other.supersededEvidence = [...(other.supersededEvidence || []), {supersededBy: amendment.commentId, sourceUrl: amendment.sourceUrl, reason: 'amended target revision'}];
          other.actionable = false;
          other.status = 'superseded_by_amendment';
          other.safeConclusion = 'superseded_do_not_route_to_old_target';
        }
      }
    }
  }

  // Handoff closure assessments.
  const closureSubjects = subjects.filter(s => ['handoff_acknowledgement', 'verification_assessment'].includes(s.action) && (s.closedAssessment || arr(s.closedScopes).length || arr(s.referencedCommentIds).length));
  const handoffAssessments = [];
  for (const handoff of ctx.entities?.handoff || []) {
    const handoffCommentId = /#issuecomment-(\d+)/.exec(handoff.sourceUrl || '')?.[1] || null;
    const closure = handoffCommentId ? closureSubjects.find(s => arr(s.referencedCommentIds).includes(handoffCommentId)) || null : null;
    const classified = classifyHandoff(handoff, {closures: closure ? [{handoffId: handoff.id, id: closure.id, title: closure.whatChanged, occurredAt: closure.occurredAt, sourceUrl: closure.sourceUrl, closedScopes: closure.closedScopes || [], complianceOutcome: closure.complianceOutcome || null, commentId: closure.commentId}] : []});
    const completion = classified.completion;
    const completed = classified.completed;
    const ownershipDispatch = classified.dispatchKind === 'published_ownership_boundary_dispatch';
    const facts = [
      fact('request_subject', 'Handoff subject/revision/scope', handoff.title || handoff.requestText ? 'observed' : 'missing', {detail: handoff.title || handoff.requestText || '', evidence: handoff.sourceUrl ? [{url: handoff.sourceUrl}] : []}),
      fact('from_to_roles', 'Originating and receiving roles', handoff.fromRoleKey && handoff.toRoleKey ? 'observed' : 'missing', {detail: `${handoff.fromRoleKey || 'unknown'} -> ${handoff.toRoleKey || 'unknown'}`, evidence: handoff.sourceUrl ? [{url: handoff.sourceUrl}] : [], blocking: false}),
      fact('publication_classification', 'Published dispatch vs work handoff', 'observed', {detail: ownershipDispatch ? 'published ownership/role-boundary dispatch' : 'task handoff publication', confidence: 'strongly_inferred', blocking: false}),
      fact('receiving_agent_receipt', 'Receiving-agent acknowledgement or claim', classified.acknowledged ? 'observed' : 'missing', {detail: classified.receipt ? `${classified.receipt.kind} by ${classified.receipt.roleKey || 'unknown'}${classified.receipt.matchesRecipientRole ? ' matches recipient' : ' does not match recipient'}${classified.receipt.occurredAt ? ` at ${classified.receipt.occurredAt}` : ''}` : 'no receiving-agent acknowledgement or claim observed', evidence: classified.receipt?.sourceUrl ? [{url: classified.receipt.sourceUrl}] : [], blocking: true}),
      fact('work_completion_closure', 'Completed work / explicit handoff closure', completed ? 'observed' : (ownershipDispatch && classified.acknowledged ? 'observed' : 'missing'), {detail: completed ? `explicit handoff closure by ${completion?.id || 'observed closure'}${completion?.closedScopes?.length ? `: ${completion.closedScopes.join('; ')}` : ''}` : ownershipDispatch ? 'not established as completed work; published role-boundary dispatch and receipt do not prove work completion' : 'no explicit handoff-scoped completion/closure receipt; later role activity or unrelated verification does not establish completion', evidence: completion?.sourceUrl ? [{url: completion.sourceUrl}] : [], blocking: !(ownershipDispatch && classified.acknowledged)}),
      ...(classified.completionInferenceRejected ? [fact('completion_inference_rejected', 'Rejected completion inference', 'observed', {detail: `raw extractor inferred completion from later role activity ${classified.completionInference?.id || ''}; rejected as not handoff-scoped`, evidence: classified.completionInference?.sourceUrl ? [{url: classified.completionInference.sourceUrl}] : [], confidence: 'confirmed', blocking: false})] : []),
    ];
    const missing = facts.filter(f => f.status === 'missing');
    handoffAssessments.push({
      entityType: 'handoff', id: handoff.id, title: handoff.title, fromRoleKey: handoff.fromRoleKey || null, toRoleKey: handoff.toRoleKey || null,
      status: classified.status, completenessStatus: summaryStatus(facts), classification: classified.classification, dispatchKind: classified.dispatchKind,
      publication: classified.publication, receipt: classified.receipt, acknowledged: classified.acknowledged,
      acknowledgementMatchesRecipient: classified.acknowledgementMatchesRecipient, claimMatchesRecipient: classified.claimMatchesRecipient,
      completed, workCompletionEstablished: classified.workCompletionEstablished,
      completion, completionInference: classified.completionInference,
      completionInferenceRejected: classified.completionInferenceRejected,
      closureEvidence: closure ? {id: closure.id, commentId: closure.commentId, sourceUrl: closure.sourceUrl, closedScopes: closure.closedScopes || []} : null,
      followUpObligations: closure?.complianceOutcome === 'failed_or_blocker' ? [{sourceCommentId: closure.commentId, obligation: 'compliance/notices blocker remains open until corrected package passes exact verification', status: 'open_follow_up'}] : [],
      requiredFacts: facts.map(({key, label, status, detail, blocking}) => ({key, label, status, detail, blocking})),
      observedFacts: facts.filter(f => f.status === 'observed').map(f => ({key: f.key, detail: f.detail, evidence: compactReferences(f.evidence)})),
      missingEvidence: missing.map(f => ({key: f.key, label: f.label, detail: f.detail, blocking: f.blocking})),
      conflictingEvidence: [], applicableEvidence: [...(completion ? [{id: completion.id, sourceUrl: completion.sourceUrl}] : []), ...(classified.receipt ? [{id: classified.receipt.id, sourceUrl: classified.receipt.sourceUrl}] : [])],
      supersededEvidence: [], unresolvedDependencies: missing.filter(f => f.blocking).map(f => f.key),
      confidence: {level: handoff.confidence || 'strongly_inferred', attribution: 'observed publication/receipt/closure'},
      safeToUse: completed || missing.length === 0,
      safeConclusion: completed ? 'handoff_completed_with_explicit_closure' : ownershipDispatch ? 'published_role_boundary_dispatch_not_completed_work' : classified.acknowledged ? 'acknowledged_not_completed' : 'unacknowledged_not_completed',
      sourceEvidence: compactReferences([...(handoff.sourceUrl ? [{url: handoff.sourceUrl}] : []), ...(completion?.sourceUrl ? [{url: completion.sourceUrl}] : []), ...(classified.receipt?.sourceUrl ? [{url: classified.receipt.sourceUrl}] : [])]),
    });
  }
  // Prose closeout/acknowledgement subjects without a legacy handoff row.
  for (const subject of closureSubjects.filter(s => s.action === 'handoff_acknowledgement' && (s.closedAssessment === true || arr(s.closedScopes).length > 0))) {
    if (handoffAssessments.some(h => h.closureEvidence?.commentId === subject.commentId)) continue;
    const facts = [
      fact('request_subject', 'Identified closure subject', arr(subject.referencedCommentIds).length || arr(subject.closedScopes).length || subject.whatChanged ? 'observed' : 'missing', {detail: `${subject.whatChanged}; referenced comments: ${arr(subject.referencedCommentIds).join(', ') || 'none explicit'}`, evidence: evidenceOf(subject)}),
      fact('from_to_roles', 'Roles implicated', subject.authorRoleKey || arr(subject.affectedRoleKeys).length ? 'observed' : 'missing', {detail: `author ${subject.authorRoleKey || 'unattributed'}; affected ${arr(subject.affectedRoleKeys).join(', ') || 'none'}`, evidence: evidenceOf(subject), blocking: false}),
      fact('completion_closure', 'Closure/acknowledgement evidence', subject.closedAssessment || subject.action === 'handoff_acknowledgement' ? 'observed' : 'missing', {detail: arr(subject.closedScopes).join('; ') || subject.whatChanged, evidence: evidenceOf(subject)}),
    ];
    handoffAssessments.push({
      entityType: 'handoff_closure', id: subject.id, commentId: subject.commentId, sourceUrl: subject.sourceUrl,
      title: subject.whatChanged, authorRoleKey: subject.authorRoleKey, affectedRoleKeys: subject.affectedRoleKeys,
      status: 'acknowledged_or_closed', completenessStatus: summaryStatus(facts), completed: true, closureEvidence: {id: subject.id, commentId: subject.commentId, sourceUrl: subject.sourceUrl, closedScopes: subject.closedScopes || [], referencedCommentIds: subject.referencedCommentIds || []},
      followUpObligations: subject.complianceOutcome === 'failed_or_blocker' ? [{sourceCommentId: subject.commentId, obligation: 'known packaging/compliance blocker remains open for corrected pin', status: 'open_follow_up'}] : [],
      requiredFacts: facts.map(({key, label, status, detail, blocking}) => ({key, label, status, detail, blocking})),
      observedFacts: facts.filter(f => f.status === 'observed').map(f => ({key: f.key, detail: f.detail, evidence: compactReferences(f.evidence)})),
      missingEvidence: facts.filter(f => f.status === 'missing').map(f => ({key: f.key, label: f.label, detail: f.detail, blocking: f.blocking})),
      conflictingEvidence: [], applicableEvidence: [{id: subject.id, commentId: subject.commentId, sourceUrl: subject.sourceUrl}], supersededEvidence: [],
      unresolvedDependencies: [], confidence: {level: subject.confidence || 'strongly_inferred', attribution: 'observed acknowledgement/closure'},
      safeToUse: true, safeConclusion: 'closed_with_residual_followup_preserved', sourceEvidence: compactReferences(evidenceOf(subject)),
    });
  }

  // Decision provenance assessments (licensing/owner decisions).
  const decisionAssessments = [];
  if (notices) {
    const primary = notices.recordedOwnerApproval || null;
    const direct = notices.directlyRecordedOwnerDecisions || notices.approvalProvenance?.directlyRecordedOwnerDecisions || [];
    const relayed = notices.relayedOwnerDecisions || notices.approvalProvenance?.relayedOwnerDecisions || [];
    const recognition = notices.recognition || (notices.releaseEngineeringRecognition ? [notices.releaseEngineeringRecognition] : []);
    const sourceSubject = primary ? subjects.find(s => s.commentId === primary.commentId) : null;
    const wrongPrimary = Boolean(primary && sourceSubject && sourceSubject.action === 'verification_assessment' && !/owner_decision/.test(sourceSubject.action));
    const facts = [
      fact('originating_evidence', 'Originating decision comment bound to exact source', primary ? 'observed' : 'missing', {detail: primary ? `comment ${primary.commentId} by @${primary.authorLogin || 'unknown'} (${primary.provenance})` : 'no recorded owner decision observed', evidence: primary?.sourceUrl ? [{url: primary.sourceUrl, commentId: primary.commentId}] : [], confidence: primary?.attributionConfidence || 'strongly_inferred'}),
      fact('decision_authority_provenance', 'Direct vs relayed vs recognition vs verification separated', wrongPrimary ? 'conflicting' : (primary ? 'observed' : 'missing'), {detail: wrongPrimary ? 'primary recorded approval citation resolves to a verification/assessment report rather than an owner decision record' : primary ? `${primary.provenance}; direct records: ${direct.length}; relayed records: ${relayed.length}; recognition/verification separate: ${recognition.length}` : 'no decision provenance observed', evidence: primary?.sourceUrl ? [{url: primary.sourceUrl}] : []}),
      fact('authenticated_owner_authorization', 'Independently authenticated owner authorization', 'observed', {detail: 'NOT established; recorded GitHub comment on a shared account is not authenticated owner authority', confidence: 'confirmed', blocking: false}),
      fact('implementation_stage', 'Configuration and notices implementation', notices.configurationImplemented?.verified && notices.noticesGenerated?.verified ? 'observed' : 'missing', {detail: `configuration=${notices.configurationImplemented?.status || 'not_observed'}; notices=${notices.noticesGenerated?.status || 'not_observed'}`, evidence: notices.configurationImplemented?.sourceUrl ? [{url: notices.configurationImplemented.sourceUrl}] : [], blocking: false}),
      fact('package_verification_stage', 'Extracted packaged-notice verification', notices.packagedNoticesVerified?.verified ? 'observed' : 'missing', {detail: `packaged verification=${notices.packagedNoticesVerified?.status || 'not_observed'}`, evidence: notices.packagedNoticesVerified?.sourceUrl ? [{url: notices.packagedNoticesVerified.sourceUrl}] : [], blocking: true}),
    ];
    const missing = facts.filter(f => f.status === 'missing');
    const conflicting = facts.filter(f => f.status === 'conflicting');
    decisionAssessments.push({
      entityType: 'release_decision', id: 'decision:licensing-approval', title: 'Licensing/owner approval and implementation',
      status: summaryStatus(facts), recordedOwnerApproval: primary ? {commentId: primary.commentId, sourceUrl: primary.sourceUrl, provenance: primary.provenance, authorLogin: primary.authorLogin, roles: {directCount: direct.length, relayedCount: relayed.length, recognitionCount: recognition.length}, authenticatedOwnerAuthorization: false} : null,
      provenanceSeparation: {directlyRecorded: primary ? direct.map(d => d.commentId || d.id) : [], agentRelayed: relayed.map(d => d.commentId || d.id), recognition: recognition.map(r => r.commentId || r.id), recommendations: notices.recommendations?.map(r => r.commentId) || [], implementation: notices.licensingStages || null, verification: notices.packagedNoticesVerified || null},
      requiredFacts: facts.map(({key, label, status, detail, blocking}) => ({key, label, status, detail, blocking})),
      observedFacts: facts.filter(f => f.status === 'observed').map(f => ({key: f.key, detail: f.detail, evidence: compactReferences(f.evidence)})),
      missingEvidence: missing.map(f => ({key: f.key, label: f.label, detail: f.detail, blocking: f.blocking})),
      conflictingEvidence: conflicting.map(f => ({key: f.key, label: f.label, detail: f.detail})),
      applicableEvidence: primary ? [{commentId: primary.commentId, sourceUrl: primary.sourceUrl, provenance: primary.provenance}] : [],
      supersededEvidence: [], unresolvedDependencies: missing.filter(f => f.blocking).map(f => f.key),
      confidence: {level: 'strongly_inferred', attribution: 'recorded evidence; not authenticated authority'},
      safeToUse: !wrongPrimary && !missing.some(f => f.key === 'originating_evidence' || f.key === 'decision_authority_provenance'), safeConclusion: 'recorded_decision_not_authenticated_authorization; implementation/package verification pending',
      sourceEvidence: compactReferences([...(primary?.sourceUrl ? [{url: primary.sourceUrl}] : []), ...recognition.map(r => ({url: r.sourceUrl, commentId: r.commentId}))]),
    });
  }
  for (const decision of ctx.entities?.decision || []) {
    if (/owner_decision_request/.test(String(decision.kind || ''))) continue;
    const classified = classifyDecision(decision);
    if (!/owner/i.test(`${decision.kind || ''} ${decision.roleKey || ''}`)) continue;
    const facts = [
      fact('originating_evidence', 'Originating evidence/source link', decision.sourceUrl || decision.id ? 'observed' : 'missing', {detail: `comment ${classified.evidence.commentId || 'unknown'} / ${decision.sourceUrl || 'source URL not observed'}`, evidence: decision.sourceUrl ? [{url: decision.sourceUrl}] : []}),
      fact('authority_provenance', 'Direct/relayed/agent directive separation', 'observed', {detail: `${classified.provenance}; authenticated owner authorization NOT inferred`, evidence: decision.sourceUrl ? [{url: decision.sourceUrl}] : [], confidence: classified.confidence || 'strongly_inferred', blocking: false}),
    ];
    decisionAssessments.push({
      entityType: 'owner_decision', id: decision.id, title: decision.title || decision.text?.slice(0, 120) || decision.id, status: summaryStatus(facts),
      provenance: classified.provenance, authority: classified.authority, independentlyAuthenticatedOwnerAuthorization: false,
      requiredFacts: facts.map(({key, label, status, detail, blocking}) => ({key, label, status, detail, blocking})),
      observedFacts: facts.filter(f => f.status === 'observed').map(f => ({key: f.key, detail: f.detail, evidence: compactReferences(f.evidence)})),
      missingEvidence: facts.filter(f => f.status === 'missing').map(f => ({key: f.key, label: f.label, detail: f.detail, blocking: f.blocking})),
      conflictingEvidence: [], applicableEvidence: classified.evidence.sourceUrl ? [{url: classified.evidence.sourceUrl}] : [], supersededEvidence: decision.supersedes ? [{supersedes: decision.supersedes}] : [],
      unresolvedDependencies: [], confidence: {level: decision.confidence || 'strongly_inferred', attribution: classified.provenance},
      safeToUse: true, safeConclusion: 'recorded_evidence_not_authenticated_authorization', sourceEvidence: classified.evidence.sourceUrl ? [classified.evidence.sourceUrl] : [],
    });
  }

  // Work package assessments (all observed work packages, compact facts).
  const workAssessments = [];
  for (const item of ctx.entities?.work_item || []) {
    const classed = classifyWorkItem(item, {eligibility: null});
    const acceptance = item.acceptanceEvidence || item.documentedAcceptance || null;
    const links = arr(acceptance?.links);
    const reviewLinks = arr(acceptance?.reviewEvidencePaths);
    const reportedChecks = arr(acceptance?.reportedChecks);
    const residualOpenChecks = arr(acceptance?.residualOpenChecks);
    const refs = [item.cardId, item.taskId, item.id].filter(Boolean);
    const refRegex = refs.length ? new RegExp(`(?:^|[^A-Za-z0-9])(?:${refs.map(ref => String(ref).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?:[^A-Za-z0-9]|$)`) : null;
    const linkedOutcome = refRegex ? verificationOutcomesInput.find(v => (!v.productKey || !item.productKey || v.productKey === item.productKey) && ['title', 'summary', 'excerpt'].some(key => refRegex.test(String(v[key] || ''))) && String(v.result || '').toLowerCase() === 'passed') : null;
    const linkedPass = Boolean(linkedOutcome);
    const hasLedgerEvidence = Boolean(links.length || reviewLinks.length || reportedChecks.length || acceptance?.hasReviewOrApprovalWording);
    const classification = linkedPass ? 'explicit_card_verification_result_linked'
      : hasLedgerEvidence ? 'ledger_acceptance_evidence_recorded_not_linked_to_verification_entity'
        : 'reported_acceptance_without_linked_verification_or_review_evidence';
    const completionEvidence = {
      classification, linkedVerification: linkedPass ? {outcomeId: linkedOutcome.id, result: linkedOutcome.result, sourceUrl: linkedOutcome.source?.url || linkedOutcome.sourceUrl || null} : null,
      ledgerAcceptanceEvidence: acceptance ? {sourcePath: acceptance.sourcePath || null, sourceUrl: acceptance.sourceUrl || item.sourceUrl || null, links: links.slice(0, 8), reviewEvidencePaths: reviewLinks.slice(0, 8), commitRefs: arr(acceptance.commitRefs).slice(0, 12), reportedChecks: reportedChecks.slice(0, 8), residualOpenChecks: residualOpenChecks.slice(0, 4), hasReviewOrApprovalWording: acceptance.hasReviewOrApprovalWording === true, hasCheckWording: acceptance.hasCheckWording === true} : null,
      independentVerificationEstablished: linkedPass, residualOpenChecks,
      linkingNote: linkedPass ? 'A passed verification result explicitly references this card/task identifier.' : hasLedgerEvidence ? 'Ledger acceptance row records review/check evidence and reported results; review documents are not extracted as verification entities and verification records are not card-keyed. Primarily an extraction/linking limitation, not proof verification is absent.' : 'No linked verification record or ledger review/check evidence found; independent verification is not established from observed evidence.',
    };
    const completion = {
      ...classed.completion,
      acceptanceEvidence: completionEvidence,
      level: linkedPass ? 'reported_complete_with_verification_result' : hasLedgerEvidence ? 'reported_complete_with_ledger_acceptance_evidence' : classed.completion.level,
    };
    const missing = [];
    if (!item.title) missing.push('title');
    if (!item.productKey) missing.push('product');
    if (!item.milestone) missing.push('milestone');
    if (!item.ownerRoleKey) missing.push('responsible_role');
    const depRefs = arr(item.requires).map(String);
    const missingDeps = depRefs.filter(ref => !(ctx.entities?.work_item || []).some(w => (w.cardId || w.id) === ref));
    const completionFacts = [];
    if (classed.reconciledState === 'Completed') completionFacts.push({key: 'independent_verification', status: 'missing', detail: 'ledger/dispatch reports accepted/completed, but independent exact-scope verification is not established by this state alone'});
    if (classed.reconciledState === 'Integrated') completionFacts.push({key: 'integration_evidence', status: 'observed', detail: 'integrated state reported by source'});
    const conflicts = [];
    if (!['accepted','review','active','planned','blocked','deferred','superseded','canceled','cancelled','integrated','completed'].includes(String(item.state || '').toLowerCase())) conflicts.push({key: 'state', detail: `unrecognized observed state: ${item.state}`});
    workAssessments.push({
      entityType: 'work_package', id: item.id || item.cardId, cardId: item.cardId || null, title: item.title || null,
      documentedState: item.state || null, reconciledState: classed.reconciledState, completion, completionEvidence,
      status: conflicts.length ? 'conflicting' : missing.length || missingDeps.length ? 'incomplete' : 'complete',
      requiredFacts: ['title', 'state', 'product', 'milestone', 'responsible_role', 'dependencies', 'verification', 'review', 'integration'].map(key => ({key, status: (key === 'title' && item.title) || (key === 'state' && item.state) || (key === 'product' && item.productKey) || (key === 'milestone' && item.milestone) || (key === 'responsible_role' && item.ownerRoleKey) || (key === 'dependencies' && depRefs.length && !missingDeps.length) || (key === 'verification' && item.windowsVerification) ? 'observed' : 'missing', blocking: ['title', 'state'].includes(key)})),
      observedFacts: [{key: 'state', detail: item.state || 'unknown'}, {key: 'completion', detail: classed.completion?.basis || 'not established'}],
      missingEvidence: [...missing.map(key => ({key, label: key, detail: `${key} not observed`, blocking: ['title', 'state'].includes(key)})), ...missingDeps.map(ref => ({key: 'dependency_not_observed', label: ref, detail: `declared prerequisite ${ref} not observed in work packages`, blocking: false}))],
      conflictingEvidence: conflicts, applicableEvidence: item.sourceUrl ? [{url: item.sourceUrl}] : [],
      supersededEvidence: classed.reconciledState === 'Superseded' ? [{reason: 'state reported superseded'}] : [],
      unresolvedDependencies: missingDeps,
      confidence: {level: item.confidence || 'strongly_inferred', attribution: item.extractionMethod || 'observed artifact'},
      safeToUse: conflicts.length === 0, safeConclusion: classed.reconciledState === 'Completed' ? 'reported_complete_not_equivalent_to_verified_integrated' : classed.reconciledState,
      sourceEvidence: compactReferences([...(item.sourceUrl ? [{url: item.sourceUrl}] : []), ...(acceptance?.sourceUrl ? [{url: acceptance.sourceUrl}] : []), ...links.slice(0, 4).map(l => ({url: l.url, label: l.label}))]),
    });
  }

  const allCritical = [];
  for (const candidate of candidateAssessments) {
    for (const gap of [...candidate.missingEvidence, ...candidate.conflictingEvidence]) {
      if (gap.blocking === false) continue;
      allCritical.push({code: gap.key, subjectType: 'candidate', subjectId: candidate.id, title: candidate.candidateRevision ? `Candidate ${String(candidate.candidateRevision).slice(0, 12)}` : 'Active candidate', whatMissing: gap.detail, why: gap.label, severity: gap.status === 'conflicting' || gap.key === 'exact_candidate_verification' ? 'critical' : 'high', blocking: true, sourceUrl: candidate.sourceEvidence?.[0] || null, expandPath: `/operations/completeness?section=candidates`, roleKeys: ['human-owner', ...(ctx.config?.roles || []).filter(r => r.seesAllWork || r.kind === 'human').map(r => r.key)]});
    }
  }
  for (const pkg of packageAssessments) {
    for (const gap of [...pkg.missingEvidence, ...pkg.conflictingEvidence]) {
      if (gap.blocking === false) continue;
      allCritical.push({code: gap.key, subjectType: 'package', subjectId: pkg.id, title: pkg.name || pkg.id, whatMissing: gap.detail, why: gap.label, severity: gap.key === 'compliance_notices' || gap.key === 'transfer_receipt' || gap.key === 'verification_execution_result' ? 'critical' : 'high', blocking: true, sourceUrl: pkg.sourceEvidence?.[0] || null, expandPath: `/operations/completeness?section=packages`, roleKeys: ['human-owner', 'windows-verification', 'windows-integrator', 'release-engineering'].filter(k => !ctx.config?.roles || ctx.config.roles.some(r => r.key === k))});
    }
  }
  for (const request of requestAssessments) {
    if (request.entityType !== 'verification_request') continue;
    if (!request.actionable || !['pending_actionable', 'target_amendment', 'older_revision_request'].includes(request.status)) continue;
    const key = request.status === 'target_amendment' ? 'target_amendment' : (request.isClaim ? 'verification_claim_unmatched' : 'verification_obligation_open');
    for (const gap of request.missingEvidence.filter(g => g.blocking)) allCritical.push({code: key, subjectType: 'verification_request', subjectId: request.id, title: request.title || 'Verification request', whatMissing: gap.detail, why: gap.label, severity: 'high', blocking: true, commentId: request.commentId || null, sourceUrl: request.sourceUrl || null, expandPath: `/operations/completeness?section=verificationRequests`, roleKeys: uniq([...(request.targetRoleKeys || []), request.targetRoleKey, request.ownerRoleKey, request.responsibleRoleKey, 'human-owner']) });
  }
  for (const handoff of handoffAssessments) {
    if (handoff.completed) continue;
    for (const gap of handoff.missingEvidence.filter(g => g.blocking)) allCritical.push({code: `handoff_${gap.key}`, subjectType: 'handoff', subjectId: handoff.id, title: handoff.title || handoff.id, whatMissing: gap.detail, why: gap.label, severity: 'high', blocking: true, sourceUrl: handoff.sourceEvidence?.[0] || null, expandPath: `/operations/completeness?section=handoffs`, roleKeys: uniq([handoff.toRoleKey, handoff.fromRoleKey, 'human-owner'])});
  }
  for (const decision of decisionAssessments) {
    for (const gap of [...decision.missingEvidence, ...decision.conflictingEvidence].filter(g => g.blocking !== false)) allCritical.push({code: `decision_${gap.key}`, subjectType: 'release_decision', subjectId: decision.id, title: decision.title, whatMissing: gap.detail, why: gap.label, severity: gap.key.includes('provenance') ? 'critical' : 'high', blocking: true, sourceUrl: decision.sourceEvidence?.[0] || null, expandPath: `/operations/completeness?section=decisions`, roleKeys: ['human-owner', 'release-engineering', 'windows-integrator'].filter(k => !ctx.config?.roles || ctx.config.roles.some(r => r.key === k))});
  }
  const sourceGaps = [];
  if (freshness) {
    for (const row of freshness.sources || []) {
      if (!row.required) continue;
      if (row.missingOrInaccessible || row.status === 'error' || row.status === 'partial' || row.status === 'pending' || !row.checkedRecently) {
        sourceGaps.push({source: row.sourceName || row.sourceType, status: row.status, upstreamChangeState: row.upstreamChangeState, lastAttemptAt: row.lastAttemptAt, lastSuccessfulRetrieval: row.lastSuccessfulRetrieval, lastConditionalValidation: row.lastConditionalValidation, pendingCoverage: row.pendingCoverage});
        allCritical.push({code: 'source_unverified_or_stale', subjectType: 'source', subjectId: row.sourceName || row.sourceType, title: `Source ${row.sourceName || row.sourceType}`, whatMissing: row.note || `status=${row.status}; checkedRecently=${row.checkedRecently}`, why: 'upstream evidence coverage/freshness not established', severity: 'high', blocking: true, expandPath: '/operations/source-freshness', roleKeys: ['human-owner']});
      }
    }
  }
  const uniqueCritical = [];
  const seenCritical = new Set();
  for (const gap of allCritical) {
    const key = `${gap.code}|${gap.subjectType}|${gap.subjectId}|${gap.whatMissing}`;
    if (seenCritical.has(key)) continue;
    seenCritical.add(key); uniqueCritical.push(gap);
  }
  uniqueCritical.sort((a, b) => ({critical: 0, high: 1}[a.severity] ?? 2) - ({critical: 0, high: 1}[b.severity] ?? 2) || String(a.subjectType).localeCompare(String(b.subjectType)) || String(a.subjectId).localeCompare(String(b.subjectId)) || String(a.code).localeCompare(String(b.code)));
  const roleConfig = role ? (ctx.config?.roles || []).find(r => r.key === role) || null : null;
  const seesAll = !role || roleConfig?.seesAllWork === true || roleConfig?.kind === 'human' || roleConfig?.seesOwnerDecisions === true;
  const roleFiltered = seesAll ? uniqueCritical : uniqueCritical.filter(gap => !gap.roleKeys?.length || gap.roleKeys.includes(role));
  const sectionHasIncomplete = [candidateAssessments, packageAssessments, requestAssessments, handoffAssessments, decisionAssessments].some(list => list.some(item => (item.completenessStatus || item.status) !== 'complete'));
  const acceptedWorkAssessments = workAssessments.filter(w => w.documentedState === 'accepted');
  const completionEvidenceReconciliation = {
    acceptedWorkPackages: acceptedWorkAssessments.length,
    reportedAcceptedWithLedgerAcceptanceEvidence: acceptedWorkAssessments.filter(w => w.completionEvidence?.ledgerAcceptanceEvidence && (w.completionEvidence.ledgerAcceptanceEvidence.links?.length || w.completionEvidence.ledgerAcceptanceEvidence.reviewEvidencePaths?.length || w.completionEvidence.ledgerAcceptanceEvidence.reportedChecks?.length || w.completionEvidence.ledgerAcceptanceEvidence.hasReviewOrApprovalWording)).length,
    reportedAcceptedWithCheckMentions: acceptedWorkAssessments.filter(w => w.completionEvidence?.ledgerAcceptanceEvidence?.hasCheckWording === true).length,
    reportedAcceptedWithResidualOpenChecks: acceptedWorkAssessments.filter(w => (w.completionEvidence?.residualOpenChecks || []).length > 0).length,
    linkedToVerificationResult: acceptedWorkAssessments.filter(w => w.completionEvidence?.classification === 'explicit_card_verification_result_linked').length,
    notLinkedToVerificationEntity: acceptedWorkAssessments.filter(w => w.completionEvidence?.classification === 'ledger_acceptance_evidence_recorded_not_linked_to_verification_entity').length,
    noLinkedVerificationOrAcceptanceEvidence: acceptedWorkAssessments.filter(w => w.completionEvidence?.classification === 'reported_acceptance_without_linked_verification_or_review_evidence').length,
    interpretation: 'Accepted is a ledger-reported state, not independent verification. Missing per-card verification links are primarily an extraction/linking limitation when ledger review/check evidence exists; residual open checks remain explicit obligations.',
  };
  const counts = {
    candidates: candidateAssessments.length, packages: packageAssessments.length, verificationRequests: requestAssessments.length,
    actionableVerificationRequests: requestAssessments.filter(r => r.actionable !== false && ['pending_actionable', 'target_amendment', 'older_revision_request'].includes(r.status)).length,
    satisfiedByClosedAssessment: requestAssessments.filter(r => r.status === 'satisfied_by_closed_assessment').length,
    supersededRequests: requestAssessments.filter(r => r.status === 'superseded_by_amendment').length,
    handoffs: handoffAssessments.length, openHandoffs: handoffAssessments.filter(h => !h.completed).length,
    publishedRoleBoundaryDispatches: handoffAssessments.filter(h => h.dispatchKind === 'published_ownership_boundary_dispatch').length,
    acknowledgedRoleBoundaryDispatches: handoffAssessments.filter(h => h.classification === 'published_role_boundary_dispatch_acknowledged').length,
    completedHandoffsWithExplicitClosure: handoffAssessments.filter(h => h.completed === true).length,
    rejectedCompletionInferences: handoffAssessments.filter(h => h.completionInferenceRejected === true).length,
    decisions: decisionAssessments.length, workPackages: workAssessments.length,
    missingFacts: [...candidateAssessments, ...packageAssessments, ...requestAssessments, ...handoffAssessments, ...decisionAssessments].reduce((sum, item) => sum + arr(item.missingEvidence).length, 0),
    conflictingFacts: [...candidateAssessments, ...packageAssessments, ...requestAssessments, ...handoffAssessments, ...decisionAssessments].reduce((sum, item) => sum + arr(item.conflictingEvidence).length, 0),
    criticalOmissions: roleFiltered.length, criticalOmissionsTotal: uniqueCritical.length,
  };
  const safeToUse = roleFiltered.length === 0 && !sectionHasIncomplete && !sourceGaps.length;
  return {
    schemaVersion: 1, generatedAt: new Date(now).toISOString(), revision: ctx.revision || null, role: role || 'all',
    overall: {
      status: uniqueCritical.some(g => g.severity === 'critical') ? 'conflicting_or_incomplete' : uniqueCritical.length || sourceGaps.length || sectionHasIncomplete ? 'incomplete' : 'complete',
      safeToUse, criticalOmissionsCount: roleFiltered.length, criticalOmissionsTotal: uniqueCritical.length,
      safeConclusions: ['No false release-ready conclusion is made.', 'No inferred owner authorization is made.'],
      noFalseReleaseReady: true, noInferredOwnerAuthorization: true,
      note: safeToUse ? 'All required facts for assessed entities are observed with no recorded conflicts; conclusions remain advisory evidence only.' : 'Operational picture is incomplete or conflicting; use criticalOmissions explicitly and do not treat the state as settled.',
    },
    candidates: candidateAssessments, supersededCandidates: candidateFindings,
    packages: packageAssessments,
    verificationRequests: requestAssessments,
    handoffs: handoffAssessments,
    decisions: decisionAssessments,
    workPackages: workAssessments,
    completionEvidenceReconciliation,
    criticalOmissions: roleFiltered,
    sourceGaps,
    counts,
    policy: 'Completeness is deterministic and categorical. It never assumes LLM knowledge, never infers authenticated owner authority, and never marks release readiness from incomplete or failed evidence.',
  };
}

function certEvidence(app, candidate) {
  const rows = arr(app.verification).filter(row => candidate.revision && (row.revision === candidate.revision || row.treeSha === candidate.tree));
  return rows.slice(0, 5).map(row => ({id: row.id, url: row.sourceUrl, label: `${row.platform || 'platform'} ${row.result}`}));
}
function uniqSubjects(items) {
  const seen = new Set(), out = [];
  for (const item of items) { if (!item || seen.has(item.id)) continue; seen.add(item.id); out.push(item); }
  return out;
}
