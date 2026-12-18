// Operational interpretation: separate documented, latest-observed and
// reconciled state; derive owner decisions and graph payloads without I/O.

import { groupIncidents, frontendConflict, compactFinding } from './dashboard-model.mjs';

const OPEN_EXCLUDED = new Set(['passed', 'closed', 'done', 'resolved', 'explicitly_deferred']);

export function isOpenGate(gate) {
  return !OPEN_EXCLUDED.has(String(gate?.status || '').toLowerCase());
}

function gateSummary(gate) {
  return {
    id: gate.id, key: gate.key || gate.id, title: gate.title, gateType: gate.gateType || null,
    status: gate.status || 'unknown', productKey: gate.productKey || null, ownerRoleKey: gate.ownerRoleKey || null,
    requiredVerification: gate.requiredVerification || null, impact: gate.impact || null,
    evidence: (gate.evidence || []).slice(0, 4),
  };
}

function annotatePackaging(candidate, findings) {
  return candidate.packagingReviews.map((review) => {
    const reviewed = String(review.reviewedRevision || '');
    const reviewId = review.id;
    const short = reviewed.slice(0, 8);
    const drift = findings.filter((finding) => finding.category === 'D12' && finding.raw && (
      finding.raw.reviewId === reviewId || finding.raw.reviewedRevision === reviewed ||
      (short && String(finding.raw.reviewedRevision || '').startsWith(short))
    ));
    return { ...review, driftFindingIds: drift.map((finding) => finding.id) };
  });
}

function packagingHighlights(packaging, findings) {
  const studio = packaging.map((review) => review.validation?.studioClaim).filter(Boolean)[0] || null;
  const notices = packaging.map((review) => review.validation?.noticesClaim).filter(Boolean)[0] || null;
  const review = packaging[0] || null;
  if (!review) return null;
  const studioFinding = findings.find((finding) => finding.category === 'D12' && String(finding.raw?.subtype || '') === 'packaging_studio_target') || null;
  const noticesFinding = findings.find((finding) => finding.category === 'D12' && String(finding.raw?.subtype || '') === 'packaging_rune_notices') || null;
  const policyDecision = notices?.policyDecision || null;
  const policyAccepted = notices?.policyAccepted === true;
  const noticesVerified = notices?.noticesVerified === true;
  const ownerDecisionPending = notices?.ownerDecisionPending !== undefined ? notices.ownerDecisionPending === true : Boolean(notices && (notices.policyDecisionRequired || (notices.gapConfirmed && !policyAccepted)));
  const implementationPending = notices?.implementationPending !== undefined ? notices.implementationPending === true : Boolean(notices && notices.gapConfirmed && !notices.resolvedByPolicy);
  const policyPending = ownerDecisionPending;
  return {
    reviewId: review.id, reviewedRevision: review.reviewedRevision, reviewedAt: review.reviewedAt,
    reviewedByRoleKey: review.reviewedByRoleKey || null, sourceUrl: review.sourceUrl || null,
    validationStatus: review.validation?.validationStatus || 'unvalidated',
    studio: studio ? {
      status: studio.status, validated: studio.validated, confirmed: studio.confirmed,
      analysis: studio.analysis || null, evidenceUrl: studio.evidenceUrl || null, copyEvidenceUrl: studio.copyEvidenceUrl || null,
      fixReportedAt: studio.fixReportedAt || null, fixReportedSourceUrl: studio.fixReportedSourceUrl || null,
      fixedInSourceRevision: studio.fixedInSourceRevision || null, fixedInSourceRef: studio.fixedInSourceRef || null,
      fixedInSourceEvidenceUrl: studio.fixedInSourceEvidenceUrl || null,
      fixRequiresDeclaredCandidatePackageVerification: studio.status === 'source_fixed_pending_declared_candidate',
      findingId: studioFinding?.id || null, findingState: studioFinding?.state || null,
    } : null,
    notices: notices ? {
      status: notices.status, validated: notices.validated, gapConfirmed: notices.gapConfirmed,
      independentRuneWorkspace: notices.independentRuneWorkspace, rootIncludesRune: notices.rootIncludesRune,
      runePinnedGit: notices.runePinnedGit, runeAboutPresent: notices.runeAboutPresent, runeAboutAcceptsBsl: notices.runeAboutAcceptsBsl,
      acceptedLicenses: notices.acceptedLicenses || [], licensing: notices.licensing || null, workspaceAbout: notices.workspaceAbout || null,
      policyDecision, policyAccepted, noticesVerified, policyDecisionRequired: notices.policyDecisionRequired,
      ownerDecisionPending, implementationPending, resolvedByPolicy: notices.resolvedByPolicy,
      recordedOwnerApproval: notices.recordedOwnerApproval || null,
      recordedApprovals: notices.recordedApprovals || [],
      directlyRecordedOwnerDecisions: notices.directlyRecordedOwnerDecisions || [],
      relayedOwnerDecisions: notices.relayedOwnerDecisions || [],
      approvalRecognition: notices.approvalRecognition || [],
      approvalRecommendations: notices.approvalRecommendations || [],
      decisionEvidenceSeparation: notices.decisionEvidenceSeparation || null,
      releaseEngineeringRecognition: notices.releaseEngineeringRecognition || null,
      authenticatedOwnerAuthorization: notices.authenticatedOwnerAuthorization || null,
      configurationImplemented: notices.configurationImplemented || null, noticesGenerated: notices.noticesGenerated || null,
      packagedNoticesVerified: notices.packagedNoticesVerified || null, licensingStages: notices.licensingStages || null,
      findingId: noticesFinding?.id || null, findingState: noticesFinding?.state || null,
    } : null,
    policyPending, ownerDecisionPending, implementationPending,
    evidence: review.validation?.evidence || [],
    licensingReviews: review.validation?.licensingReviews || [],
  };
}

function buildDiscrepancy(key, title, detail, tone, extra = {}) {
  return { key, title, detail, tone, ...extra };
}

function currentCandidateVerificationDetail(verification) {
  const ccv = verification.currentCandidateVerification;
  if (!ccv.declared) return { status: 'no_candidate', label: 'No declared candidate', detail: 'No candidate declaration is observed yet.' };
  const win = ccv.windows;
  if (!win || win.status === 'not_verified_current_candidate') {
    return {
      status: 'not_verified', label: 'Not verified for current candidate',
      detail: `No passed Windows verification matches candidate ${String(ccv.candidateRevision || '').slice(0, 12)} / tree ${String(ccv.candidateTree || '').slice(0, 12)}.` +
        (win?.historicalLatestPass ? ` Historical pass ${String(win.historicalLatestPass.revision || win.historicalLatestPass.id || '').slice(0, 12)} is at an earlier revision and does not apply.` : ''),
      historicalPass: win?.historicalLatestPass || null,
    };
  }
  if (win.status === 'verified_current_candidate') {
    return { status: 'verified', label: 'Verified for current candidate', detail: `Windows verification ${win.latestVerificationId} matches the current candidate.`, verificationId: win.latestVerificationId, occurredAt: win.occurredAt, sourceUrl: win.sourceUrl };
  }
  if (win.status === 'failed_current_candidate') {
    return { status: 'failed', label: 'Failed for current candidate', detail: `Windows verification ${win.latestVerificationId} failed for the current candidate.`, verificationId: win.latestVerificationId, occurredAt: win.occurredAt, sourceUrl: win.sourceUrl };
  }
  return { status: 'partial', label: 'Partial for current candidate', detail: `Windows verification ${win.latestVerificationId} is ${win.latestVerificationResult}.`, verificationId: win.latestVerificationId, occurredAt: win.occurredAt, sourceUrl: win.sourceUrl };
}

export function buildProductStates({ entities, findings, candidate, verification, branchHeads = {}, now }) {
  const products = candidate.products || [];
  const gateItems = entities.release_blocker || [];
  const packaging = annotatePackaging(candidate, findings);
  const packagingInfo = packagingHighlights(packaging, findings);
  const ccv = currentCandidateVerificationDetail(verification);
  const roleNames = new Map((entities.role || []).map((role) => [role.key, role.name]));
  const releaseArtifacts = entities.release_artifact || [];
  const productDefects = entities.product_defect || [];
  const versionDiscrepancies = entities.version_discrepancy || [];
  const forgeCombinations = entities.forge_verification_combination || [];

  return products.map((product) => {
    const isDesktop = product.independent !== true;
    const blockers = gateItems.filter((gate) => gate.productKey === product.key && gate.gateType === 'release_blocker');
    const knownDefects = gateItems.filter((gate) => gate.productKey === product.key && gate.gateType === 'known_defect');
    const requirements = gateItems.filter((gate) => gate.productKey === product.key && gate.gateType === 'forge_requirement');
    const allGates = [...blockers, ...knownDefects, ...requirements];
    const openGates = allGates.filter(isOpenGate);
    const annotate = (gate) => ({
      ...gateSummary(gate),
      driftFindingIds: findings.filter((finding) => (finding.raw?.gateIds || []).includes(gate.id) || finding.raw?.gateId === gate.id).map((finding) => finding.id),
      matchedVerificationId: verification.requests.find((request) => request.id === `readiness:verification:${gate.id}` || request.requirementId === gate.id)?.matchedVerificationId || null,
    });
    const annotatedBlockers = blockers.map(annotate);
    const annotatedDefects = knownDefects.map(annotate);
    const annotatedRequirements = requirements.map(annotate);
    const productFindings = findings.filter((finding) => finding.productKey === product.key);
    const unresolvedProductFindings = productFindings.filter((finding) => finding.state !== 'resolved');
    const relatedVerifications = verification.matrix.filter((row) => row.productKey === product.key);
    const productCoverage = verification.coverage.filter((row) => row.productKey === product.key);
    const openGateCount = openGates.length;
    const passedCount = allGates.filter((gate) => ['passed', 'closed', 'done', 'resolved'].includes(String(gate.status || '').toLowerCase())).length;
    const manualWork = allGates.filter((gate) => isOpenGate(gate) && /(?:interactive|physical|hardware|manual|desktop|wasapi|listening|display scaling|gpu|notes traversal)/i.test(`${gate.title} ${gate.requiredVerification || ''} ${gate.impact || ''}`));

    if (!isDesktop) {
      const openRequirements = annotatedRequirements.filter(isOpenGate);
      const openDefects = annotatedDefects.filter(isOpenGate);
      const openBlockers = annotatedBlockers.filter(isOpenGate);
      const windows = productCoverage.find((row) => row.platform === 'windows') || null;
      const linux = productCoverage.find((row) => row.platform === 'linux') || null;
      const documented = {
        concept: 'Documented state', source: `${product.name || product.key} readiness documentation`, sourceUrl: product.docUrl || null,
        status: product.readinessStatus || 'unknown', version: product.version || null,
        intendedFrontend: null, candidateRevision: null, candidateTree: null, generatedAt: product.generatedAt || null,
        candidateSelected: false, openGateCount, openGates: openGates.map(gateSummary),
      };
      const latestObserved = {
        concept: 'Latest observed state', source: `independent ${product.name || product.key} evidence`,
        candidateRevision: null, candidateTree: null, intendedFrontend: null,
        verification: { windows, linux }, independent: true, releaseDependency: false,
      };
      const notes = [];
      if (packagingInfo) notes.push(`Packaging review findings apply to release materials; ${product.name || product.key} remains an independent product track.`);
      const discrepancies = unresolvedProductFindings.filter((finding) => ['D02', 'D08', 'D09', 'D10'].includes(finding.category)).map((finding) => buildDiscrepancy(
        finding.id, finding.title, finding.summary, finding.severity === 'high' || finding.severity === 'critical' ? 'danger' : 'warn',
        { findingId: finding.id, category: finding.category, evidenceUrl: finding.evidence?.[0]?.url || null },
      ));
      const verifiedBoth = windows?.status === 'verified' && linux?.status === 'verified';
      const releaseReady = openGates.length === 0 && verifiedBoth && unresolvedProductFindings.filter((finding) => ['D10'].includes(finding.category)).length === 0;
      const headline = `Independent ${product.name || product.key} track (v${product.version || '?'}): ${openRequirements.length} open requirement(s), ${openDefects.length} open known defect(s), ${openBlockers.length} blocker(s). Not a primary-release dependency unless explicitly selected.`;
      return {
        key: product.key, name: product.name, kind: product.kind, independent: true, releaseDependency: false,
        version: product.version || null, docUrl: product.docUrl || null,
        generatedAt: product.generatedAt || null,
        readinessStatus: product.readinessStatus || 'unknown',
        intendedFrontend: null,
        candidateRevision: null, candidateTree: null, manifestCandidateRevision: null, manifestCandidateTree: null,
        candidateSelected: false, candidateDeclarations: [], declaredCandidate: null,
        baselineVersion: product.baselineVersion || null, baselineRevision: product.baselineRevision || null,
        independenceNote: product.summary || `${product.name || product.key} is an independent product track.`,
        documented, latestObserved,
        reconciled: {
          concept: 'Reconciled operational state', headline, releaseReady,
          candidateRevision: null, candidateTree: null, intendedFrontend: null,
          openGateCount, openGateCounts: { requirements: openRequirements.length, defects: openDefects.length, blockers: openBlockers.length },
          currentCandidateVerification: { status: 'not_applicable', label: 'Independent product track', detail: 'No desktop candidate applies to this product.' },
          discrepancies, notes, nextStep: openGates[0] ? `Resolve ${openGates[0].title} (${openGates[0].status}) and publish applicable verification.` : 'No open documented gates; keep independent evidence current.',
          findingIds: unresolvedProductFindings.map((finding) => finding.id),
        },
        blockers: annotatedBlockers, knownDefects: annotatedDefects, requirements: annotatedRequirements,
        manualWork: manualWork.map(annotate), artifacts: product.artifacts || [], deferredFeatures: product.deferredFeatures || [],
        sourceInputs: product.sourceInputs || [],
        counts: { blockers: blockers.length, knownDefects: knownDefects.length, requirements: requirements.length, openGates: openGateCount, passedGates: passedCount },
        latestVerification: {
          windows, linux,
          windowsLabel: windows?.status === 'verified' ? 'verified (independent product)' : windows?.historicalLatestPass ? 'historical' : windows?.status || 'unverified',
          linuxLabel: linux?.status === 'verified' ? 'verified (independent product)' : linux?.historicalLatestPass ? 'historical' : linux?.status || 'unverified',
        },
        verificationCoverage: productCoverage,
        driftFindingIds: unresolvedProductFindings.map((finding) => finding.id),
        packagingReviews: [], releaseArtifacts: [], productDefects: [], versionDiscrepancies: [], forgeCombinations,
      };
    }

    // Desktop / release candidate interpretation.
    const manifest = candidate.manifest;
    const observed = candidate.observed;
    const documented = {
      concept: 'Documented state', source: `${product.docUrl || 'readiness manifest'}`, sourceUrl: manifest.docUrl || product.docUrl || null,
      status: manifest.status || 'unknown', version: manifest.version || null,
      candidateRevision: manifest.candidateRevision || null, candidateTree: manifest.candidateTree || null,
      intendedFrontend: manifest.frontend || null, generatedAt: manifest.generatedAt || null,
      candidateSelected: Boolean(manifest.candidateRevision) && !manifest.noRcSelected,
      noRcSelected: manifest.noRcSelected === true,
      openGateCount, openGates: openGates.map(gateSummary),
      versionBumped: null,
    };
    const candidateBranch = observed?.branch || null;
    const branchHead = candidateBranch ? (branchHeads[candidateBranch] || null) : null;
    const latestObserved = {
      concept: 'Latest observed state', source: 'candidate declaration, verification claims and packaging evidence',
      candidateRevision: observed?.revision || null, candidateTree: observed?.tree || null,
      intendedFrontend: observed?.frontend || null, declaredAt: observed?.declaredAt || null,
      declaredByRoleKey: observed?.declaredByRoleKey || null, declaredByRoleName: roleNames.get(observed?.declaredByRoleKey) || null,
      versionBumped: observed?.versionBumped === true, confidence: observed?.confidence || null,
      sourceUrl: observed?.sourceUrl || null, title: observed?.title || null,
      candidateSelected: Boolean(observed?.revision), branch: candidateBranch,
      branchHead, branchHeadBeyondCandidate: Boolean(branchHead && observed?.revision && branchHead !== observed.revision),
      latestRespin: candidate.latestRespin ? {
        id: candidate.latestRespin.id, title: candidate.latestRespin.title, branch: candidate.latestRespin.branch,
        head: candidate.latestRespin.head, reportedAt: candidate.latestRespin.reportedAt, sourceUrl: candidate.latestRespin.sourceUrl,
        lockfileFixed: candidate.latestRespin.lockfileFixed, packagingFixed: candidate.latestRespin.packagingFixed,
        exactPinPending: candidate.latestRespin.exactPinPending,
      } : null,
      verification: ccv, packaging: packagingInfo,
    };

    const differences = [];
    const docRev = documented.candidateRevision;
    const obsRev = latestObserved.candidateRevision;
    if (obsRev && !docRev) {
      differences.push(buildDiscrepancy('candidate-selection',
        `Candidate ${obsRev.slice(0, 12)} selected, but documentation reports no candidate selected`,
        `Latest observed declaration ${obsRev.slice(0, 12)} (${latestObserved.declaredAt || 'time unknown'}) conflicts with the readiness manifest, which does not pin a selected candidate.`,
        'danger', { findingCategory: 'D02', evidenceUrl: latestObserved.sourceUrl, revision: obsRev }));
    } else if (docRev && obsRev && docRev !== obsRev) {
      differences.push(buildDiscrepancy('candidate-selection',
        `Documented candidate ${docRev.slice(0, 12)} differs from latest declared candidate ${obsRev.slice(0, 12)}`,
        `Readiness manifest pins ${docRev.slice(0, 12)} while the latest observed declaration selects ${obsRev.slice(0, 12)} on ${latestObserved.branch || 'an unrecorded branch'}${latestObserved.declaredAt ? ` at ${latestObserved.declaredAt}` : ''}.`,
        'danger', { documentedRevision: docRev, observedRevision: obsRev, evidenceUrl: latestObserved.sourceUrl, findingCategory: 'D02' }));
    } else if (!obsRev && docRev) {
      differences.push(buildDiscrepancy('candidate-selection',
        `Documented candidate ${docRev.slice(0, 12)} has no matching observed declaration`,
        'Readiness manifest pins a candidate that is not confirmed by an observed candidate declaration.',
        'warn', { documentedRevision: docRev, evidenceUrl: documented.sourceUrl }));
    }
    if (docRev && manifest.noRcSelected === true) {
      differences.push(buildDiscrepancy('documented-internal-conflict',
        `Readiness manifest is internally contradictory: it records candidate ${docRev.slice(0, 12)} and also says no RC is selected`,
        'Documented state cannot be treated as a selected candidate until the manifest records a single consistent candidate decision.',
        'danger', { documentedRevision: docRev, evidenceUrl: documented.sourceUrl }));
    }
    const front = frontendConflict(documented.intendedFrontend, latestObserved.intendedFrontend);
    if (front) {
      differences.push(buildDiscrepancy('frontend-selection',
        `Frontend state conflicts: documented ${front.documented || 'not recorded'} vs latest observed ${latestObserved.intendedFrontend}`,
        front.reason === 'missing'
          ? `Latest candidate declaration selects ${latestObserved.intendedFrontend}, but the readiness documentation does not state that frontend selection.`
          : front.reason === 'pending'
            ? `Readiness documentation still reports the frontend as pending/undecided ("${documented.intendedFrontend}") while the latest candidate declaration selects ${latestObserved.intendedFrontend}.`
            : `Readiness documentation says "${front.documented}" while the latest candidate declaration selects ${latestObserved.intendedFrontend}.`,
        'danger', { observedFrontend: latestObserved.intendedFrontend, documentedFrontend: front.documented, evidenceUrl: latestObserved.sourceUrl }));
    }
    if (documented.generatedAt && latestObserved.declaredAt && Date.parse(documented.generatedAt) < Date.parse(latestObserved.declaredAt)) {
      differences.push(buildDiscrepancy('manifest-predates-candidate',
        'Readiness manifest predates the latest candidate and respin',
        `Manifest generated at ${documented.generatedAt}; candidate ${String(obsRev || docRev || '').slice(0, 12)} was declared at ${latestObserved.declaredAt}${latestObserved.latestRespin?.reportedAt ? ` and respin work reported at ${latestObserved.latestRespin.reportedAt}` : ''}. Documented gates may describe the earlier pin.`,
        'warn', { findingCategory: 'D12', evidenceUrl: latestObserved.sourceUrl }));
    }
    const candidateRelatedOpen = unresolvedProductFindings.filter((finding) => ['D02', 'D12'].includes(finding.category));
    for (const finding of candidateRelatedOpen) {
      const subtype = String(finding.raw?.subtype || '');
      if (subtype.startsWith('packaging_')) continue; // shown in packaging notes and incident grouping
      if (differences.some((difference) => difference.findingId === finding.id)) continue;
      differences.push(buildDiscrepancy(
        finding.id, finding.summary && finding.category === 'D02' ? finding.title : finding.title,
        finding.summary || '', finding.severity === 'high' || finding.severity === 'critical' ? 'danger' : 'warn',
        { findingId: finding.id, category: finding.category, evidenceUrl: finding.evidence?.[0]?.url || null },
      ));
    }
    if (latestObserved.candidateSelected && ccv.status !== 'verified') {
      differences.push(buildDiscrepancy('current-candidate-verification',
        ccv.label,
        ccv.detail,
        ccv.status === 'failed' ? 'danger' : 'warn',
        { verificationStatus: ccv.status, evidenceUrl: ccv.historicalPass?.sourceUrl || latestObserved.sourceUrl }));
    }
    const notes = [];
    if (packagingInfo) {
      if (packagingInfo.studio) {
        const s = packagingInfo.studio;
        if (s.status === 'source_fixed_pending_declared_candidate') {
          notes.push(`Packaging Studio defect confirmed at ${String(packagingInfo.reviewedRevision || '').slice(0, 8)} (build line ${s.analysis?.buildLineNumber ?? '?'} lacks locked/offline flags and dedicated target dir; copy line ${s.analysis?.copyLineNumber ?? '?'} reads a hard-coded path). Fix is present in source at ${String(s.fixedInSourceRevision || s.fixedInSourceRef || '').slice(0, 12)}; package verification on the declared candidate is still pending.`);
        } else if (s.status === 'respin_fix_reported_source_unverified') {
          notes.push(`Packaging Studio defect confirmed at ${String(packagingInfo.reviewedRevision || '').slice(0, 8)}; respin reports a fix, but source verification is still pending.`);
        } else if (s.status === 'confirmed_defect') {
          notes.push(`Packaging Studio defect confirmed at ${String(packagingInfo.reviewedRevision || '').slice(0, 8)}; no fix observed yet.`);
        }
      }
      if (packagingInfo.notices) {
        const n = packagingInfo.notices;
        const licensing = n.licensing || {};
        const licenses = (licensing.licenses || []).join(' / ') || 'license policy';
        const crates = (licensing.crates || []).join(', ') || 'affected dependencies';
        const workspaceLabel = n.workspaceAbout?.label || n.workspaceAbout?.workspacePath || 'independent workspace';
        if (n.recordedOwnerApproval) {
          const approval = n.recordedOwnerApproval;
          const stages = n.licensingStages || {};
          const approvalLicenses = (approval.licenses || licensing.licenses || []).join(' / ') || licenses;
          notes.push(`Recorded owner approval for ${approvalLicenses} exists in comment ${approval.commentId} (@${approval.authorLogin || 'unknown'} shared GitHub account; ${approval.provenance === 'relayed_third_person_record' ? 'third-person relay wording; ' : ''}role attribution ${approval.roleKey || 'unknown'}/${approval.attributionConfidence || 'unknown'}); RizzForge has not independently authenticated that the human owner authored it. Approval recognition: ${n.releaseEngineeringRecognition?.commentId ? `comment ${n.releaseEngineeringRecognition.commentId}` : 'not observed'}. Owner decision is no longer pending; remaining stages — configuration implementation: ${stages.configurationImplemented?.status || 'not_observed'}, notice generation: ${stages.noticesGenerated?.status || 'not_observed'}, packaged notice verification: ${stages.packagedNoticesVerified?.status || 'not_observed'}${n.resolvedByPolicy ? ' (all observed/verified)' : ''}.`);
        } else if (n.status === 'confirmed_notice_gap_policy_decision_required' || packagingInfo.policyPending) {
          notes.push(`Dependency notice coverage is incomplete for ${workspaceLabel}: the independent workspace/pinned dependency graph is not covered by the root notice policy; ${crates} are ${licenses} and require an owner policy decision before notices can be finalized.`);
        } else if (n.status === 'policy_accepted_notices_verification_pending') {
          notes.push(`Owner accepted the licensing policy, but ${workspaceLabel} dependency notice generation/verification is still pending.`);
        } else if (n.status === 'policy_resolved_notices_verified') {
          notes.push(`${workspaceLabel} notice coverage policy and verification are recorded as resolved.`);
        }
      }
    }
    const currentOpenBlockers = (allGates.filter(isOpenGate)).length;
    const currentRevision = obsRev || docRev || null;
    const shortMatch = (left, right) => Boolean(left && right && (String(left).startsWith(String(right)) || String(right).startsWith(String(left))));
    const artifact = releaseArtifacts.find((item) => shortMatch(item.revision, currentRevision)) || releaseArtifacts[releaseArtifacts.length - 1] || null;
    const blockingDefect = productDefects.find((item) => item.confirmed && (shortMatch(item.revision, currentRevision) || !currentRevision));
    if (artifact) {
      notes.push(`Private artifact ${artifact.name || 'package'} exists (SHA-256 ${artifact.sha256 || 'unknown'}, distribution ${artifact.distribution || 'private'}, source pin ${String(artifact.revision || '').slice(0, 12) || 'unknown'}) with package manifest internal consistency ${artifact.packageChecks?.manifestInternalConsistency ? `checked (${artifact.packageChecks.manifestEntries ?? 'all'} entries hash-match)` : 'not confirmed'}. Private packaging is not public-release evidence.`);
    }
    if (blockingDefect) {
      notes.push(`Confirmed product defect on ${String(blockingDefect.revision || currentRevision || '').slice(0, 12)}: ${blockingDefect.title || blockingDefect.summary}. Full verification is incomplete, a replacement candidate is required, and public release remains blocked.`);
    }
    for (const versionIssue of versionDiscrepancies) {
      notes.push(`Package-version discrepancy: ${versionIssue.packageName || 'independent package'} reports ${versionIssue.packageVersion || 'unknown'} while the root workspace reports ${versionIssue.workspaceVersion || 'unknown'}; tracked separately from root workspace version checks.`);
    }
    const candidateAligned = Boolean(obsRev && docRev && obsRev === docRev);
    const releaseReady = Boolean(candidateAligned && openGateCount === 0 && ccv.status === 'verified' &&
      !blockingDefect && !(packagingInfo?.policyPending === true) && !(packagingInfo?.notices?.gapConfirmed && !packagingInfo?.notices?.resolvedByPolicy) &&
      !(packagingInfo?.studio && !packagingInfo.studio.fixedInSourceRevision && packagingInfo.studio.confirmed));
    const parts = [];
    if (obsRev) parts.push(`Candidate ${obsRev.slice(0, 12)} declared${latestObserved.branch ? ` on ${latestObserved.branch}` : ''}${latestObserved.intendedFrontend ? ` for ${latestObserved.intendedFrontend}` : ''}.`);
    else parts.push('No candidate declared in observed evidence.');
    if (differences.length) parts.push(`${differences.length} documented/observed conflict(s) remain.`);
    if (openGateCount) parts.push(`${openGateCount} documented gate(s) still open.`);
    parts.push(ccv.status === 'verified' ? 'Current-candidate Windows verification observed.' : 'No applicable current-candidate Windows verification.');
    if (packagingInfo?.policyPending) parts.push('Owner licensing-policy decision pending.');
    parts.push(releaseReady ? 'Reconciled state supports release readiness.' : 'Not release-ready.');
    const nextSteps = [];
    if (!candidateAligned || differences.some((item) => ['candidate-selection', 'frontend-selection', 'manifest-predates-candidate'].includes(item.key))) {
      nextSteps.push(`Update the readiness manifest to the declared candidate ${String(obsRev || '').slice(0, 12)} and frontend so documented state matches observed state.`);
    }
    if (ccv.status !== 'verified') nextSteps.push(`Complete and publish exact-candidate Windows verification for ${String(obsRev || docRev || '').slice(0, 12)} (tree ${String(latestObserved.candidateTree || '').slice(0, 12) || 'unknown'}); earlier passes do not count as current evidence.`);
    if (openGateCount) nextSteps.push(`Reconcile or close ${openGateCount} open readiness gate(s) against matching verification evidence.`);
    if (packagingInfo?.policyPending) { const lic = (packagingInfo.notices?.licensing?.licenses || []).join('/') || 'licensing policy'; const crates = (packagingInfo.notices?.licensing?.crates || []).join(' / ') || 'affected dependencies'; nextSteps.push(`Owner decision required on ${lic} policy for ${crates}, then produce and verify complete dependency notices.`); }
    if (packagingInfo?.studio?.fixRequiresDeclaredCandidatePackageVerification) nextSteps.push('Verify the packaging script fix from the declared candidate by producing/inspecting the package; record package evidence.');
    if (!nextSteps.length) nextSteps.push('Keep verification and manifest evidence synchronized with the declared candidate.');

    const reconciled = {
      concept: 'Reconciled operational state', headline: parts.join(' '), releaseReady,
      candidateRevision: obsRev || docRev || null, candidateTree: latestObserved.candidateTree || documented.candidateTree || null,
      intendedFrontend: latestObserved.intendedFrontend || documented.intendedFrontend || null,
      candidateAligned, openGateCount, openGateCounts: { releaseBlockers: annotatedBlockers.filter(isOpenGate).length, defects: annotatedDefects.filter(isOpenGate).length, requirements: annotatedRequirements.filter(isOpenGate).length },
      currentCandidateVerification: ccv, discrepancies: differences, notes, nextStep: nextSteps[0], nextSteps,
      packaging: packagingInfo, findingIds: unresolvedProductFindings.map((finding) => finding.id),
      branchHead: branchHead || null,
    };
    return {
      key: product.key, name: product.name, kind: product.kind, independent: false, releaseDependency: true,
      version: product.version || manifest.version || null, baselineVersion: product.baselineVersion || null,
      baselineRevision: product.baselineRevision || null, docUrl: product.docUrl || manifest.docUrl || null,
      generatedAt: manifested(candidate) || product.generatedAt || null,
      readinessStatus: manifest.status || 'unknown',
      candidateRevision: reconciled.candidateRevision, candidateTree: reconciled.candidateTree,
      manifestCandidateRevision: docRev, manifestCandidateTree: documented.candidateTree,
      intendedFrontend: reconciled.intendedFrontend,
      candidateSelected: Boolean(observed?.revision) || Boolean(docRev),
      candidateDeclarations: candidate.candidates, declaredCandidate: candidate.observed ? {
        revision: observed.revision, tree: observed.tree, branch: observed.branch, version: observed.version,
        frontend: observed.frontend, versionBumped: observed.versionBumped, declaredAt: observed.declaredAt,
        declaredByRoleKey: observed.declaredByRoleKey, sourceUrl: observed.sourceUrl,
        includedRevisions: observed.includedRevisions || [], deferred: observed.deferred || [],
      } : null,
      documented, latestObserved, reconciled,
      blockers: annotatedBlockers, knownDefects: annotatedDefects, requirements: annotatedRequirements,
      manualWork: manualWork.map(annotate), artifacts: product.artifacts || [], deferredFeatures: product.deferredFeatures || [],
      sourceInputs: product.sourceInputs || [],
      counts: { blockers: blockers.length, knownDefects: knownDefects.length, requirements: requirements.length, openGates: openGateCount, passedGates: passedCount },
      latestVerification: {
        windows: ccv.windows, linux: ccv.linux,
        windowsLabel: ccv.windows?.status === 'verified_current_candidate' ? 'verified for current candidate'
          : ccv.windows?.historicalLatestPass ? 'historical pass — not current candidate' : ccv.windows?.status || 'unverified',
        linuxLabel: ccv.linux?.status === 'verified_current_candidate' ? 'verified for current candidate'
          : ccv.linux?.historicalLatestPass ? 'historical pass — not current candidate' : ccv.linux?.status || 'unverified',
      },
      verificationCoverage: productCoverage,
      driftFindingIds: unresolvedProductFindings.map((finding) => finding.id),
      packagingReviews: packaging, candidateGateFindings: candidate.candidateGateFindings, integrationGaps: candidate.integrationGaps,
      respinUpdates: candidate.respinUpdates, releaseArtifacts, productDefects, versionDiscrepancies, forgeCombinations,
    };
  });
}

function manifested(candidate) {
  return candidate?.manifest?.generatedAt || null;
}

export function buildOwnerDecisions({ entities, findings, productStates }) {
  const decisions = entities.decision || [];
  const existing = decisions.filter((decision) => decision.status === 'requested' || decision.kind === 'owner_decision_request').map((decision) => ({
    id: decision.id, kind: decision.kind, status: decision.status, title: decision.title, text: decision.text,
    roleKey: decision.roleKey || null, requestedAt: decision.requestedAt || decision.decidedAt || null,
    sourceUrl: decision.sourceUrl || null, topics: decision.topics || [], derived: false,
    humanIntervention: true, blocking: null,
  }));
  const derived = [];
  const desktop = productStates.find((product) => product.independent !== true) || productStates[0] || null;
  const notices = desktop?.reconciled?.packaging?.notices || null;
  if (notices && notices.ownerDecisionPending === true) {
    const info = notices.licensing || {};
    const crates = (info.crates || []).length ? info.crates : ['affected dependencies'];
    const licenses = (info.licenses || []).length ? info.licenses : ['the restricted license policy'];
    const workspacePath = notices.workspaceAbout?.workspacePath || info.component || 'independent workspace';
    const workspaceLeaf = String(workspacePath).split('/').filter(Boolean).at(-1) || 'workspace';
    const workspaceName = workspaceLeaf.charAt(0).toUpperCase() + workspaceLeaf.slice(1);
    const releaseVersion = desktop.version || '';
    const evidence = [];
    const reviews = desktop.reconciled.packaging.licensingReviews || [];
    for (const review of reviews) if (review.sourceUrl) evidence.push({ label: `Licensing review comment ${review.commentId || ''}`.trim(), url: review.sourceUrl });
    if (desktop.reconciled.packaging.sourceUrl) evidence.push({ label: 'Packaging review', url: desktop.reconciled.packaging.sourceUrl });
    derived.push({
      id: 'derived:owner:licensing-policy', kind: 'licensing_policy', status: 'pending', derived: true, humanIntervention: true,
      title: `Licensing policy decision: ${licenses.join(' / ')} for ${crates.join(', ')}`,
      text: `The independent ${workspacePath} workspace resolves ${crates.join(' and ')} under ${licenses.join(' / ')}. Root accepted-license policy does not cover this workspace, and notice generation fails for those dependencies. Decide whether to accept ${licenses.join('/')} for these crates and include full terms/notices, require an upstream optional dependency path, or choose another compliant approach. Notice coverage is incomplete until the owner decides and notices are verified.`,
      options: [
        `Accept ${licenses.join('/')} for the named crates; generate and verify separate dependency notices including full terms.`,
        `Require an upstream optional dependency path and ship without the ${licenses.join('/')} crates.`,
        'Choose another compliant licensing solution (do not ship incomplete notices).',
      ],
      blocking: `${workspaceName} notice coverage and ${releaseVersion ? `${releaseVersion} ` : ''}release packaging`,
      requestedAt: reviews.at(-1)?.occurredAt || desktop.latestObserved?.latestRespin?.reportedAt || null,
      sourceUrl: evidence[0]?.url || desktop.reconciled.packaging.sourceUrl || null,
      evidence: evidence.slice(0, 5), topics: ['licensing', 'release-packaging'], productKey: desktop?.key || null,
    });
  }
  const allPending = [...existing, ...derived];
  const conflicts = (findings || []).filter((finding) => finding.state !== 'resolved' && (finding.category === 'D11' || /conflict/i.test(finding.title))).map((finding) => compactFinding(finding));
  const desktopNotices = desktop?.reconciled?.packaging?.notices || null;
  return {
    pending: allPending, explicitPending: existing, derivedPending: derived,
    licensing: desktopNotices ? {
      recordedOwnerApproval: desktopNotices.recordedOwnerApproval || null,
      releaseEngineeringRecognition: desktopNotices.releaseEngineeringRecognition || null,
      authenticatedOwnerAuthorization: desktopNotices.authenticatedOwnerAuthorization || null,
      configurationImplemented: desktopNotices.configurationImplemented || null,
      noticesGenerated: desktopNotices.noticesGenerated || null,
      packagedNoticesVerified: desktopNotices.packagedNoticesVerified || null,
      status: desktopNotices.status, ownerDecisionPending: desktopNotices.ownerDecisionPending === true,
      implementationPending: desktopNotices.implementationPending === true, resolvedByPolicy: desktopNotices.resolvedByPolicy === true,
    } : null,
    conflicts, all: decisions.map((decision) => ({
      id: decision.id, kind: decision.kind, status: decision.status, title: decision.title,
      text: decision.text ? String(decision.text).slice(0, 1600) : '', roleKey: decision.roleKey || null,
      decidedAt: decision.decidedAt || null, requestedAt: decision.requestedAt || null, sourceUrl: decision.sourceUrl || null,
      topics: decision.topics || [], supersedes: decision.supersedes === true, confidence: decision.confidence || null,
    })),
    counts: { pending: allPending.length, explicit: existing.length, derived: derived.length, conflicts: conflicts.length, total: decisions.length },
  };
}
