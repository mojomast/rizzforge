#!/usr/bin/env node
// Development-only prioritization benchmark/audit on the frozen v2.2 baseline
// fixture. This is disclosed development coverage, not independent evaluation.
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join, resolve} from 'node:path';
import {loadConfig} from './replay.mjs';
import {buildOperationalPrioritization, evaluatePrioritization} from '../../apps/api/operations/prioritization.mjs';
import {planInvestigation} from '../../apps/api/operations/investigation.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = process.env.PRIORITIZATION_FIXTURE || join(here, '../fixtures/operations-intelligence/prioritization-development-v2.2.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
const config = loadConfig();
const completeness = {
  verificationRequests: fixture.requests,
  packages: fixture.packages,
  decisions: fixture.decisions,
  candidates: fixture.candidatesAssessed,
  handoffs: fixture.handoffs,
  criticalOmissions: fixture.criticalOmissions,
  counts: {},
};
const now = Date.parse(fixture.generatedAt);
const applicability = {activeCandidate: fixture.activeCandidate, candidates: fixture.candidates, productDefects: [], artifacts: []};
const output = buildOperationalPrioritization({
  config, now, role: fixture.role, revision: fixture.revision, subjects: fixture.subjects,
  completeness, freshness: fixture.freshness, applicability, canonicalPackages: fixture.canonicalPackages,
});
const gold = fixture.developmentGold;
const metrics = evaluatePrioritization(output, {
  validObligationIds: gold.validObligationSourceIds,
  topActions: gold.topActions,
  recipientExpectations: gold.recipientExpectations,
});

function recipientAccuracy(predictions, expectations) {
  if (!expectations.length) return null;
  let hits = 0;
  for (const expected of expectations) {
    const prediction = predictions.find(item => String(item.commentId) === String(expected.commentId));
    if (prediction && prediction.evidenceAuthorRoleKey === expected.evidenceAuthorRoleKey && prediction.receiverRoleKey === expected.receiverRoleKey) hits += 1;
  }
  return Number((hits / expectations.length).toFixed(4));
}
const legacyGoldTop1 = gold.legacy.topActions[0];
const goldIds = new Set(gold.topActions.map(item => item.obligationId || item.commentId));
const legacyTop1Correct = Boolean(goldIds.has(legacyGoldTop1.commentId) && gold.topActions[0]?.commentId === legacyGoldTop1.commentId);
const legacyTop3 = gold.legacy.topActions.slice(0, 3);
const legacyTop3Hits = gold.topActions.filter(expected => legacyTop3.some(action => (expected.commentId && action.commentId === expected.commentId) || (expected.obligationId && action.obligationId === expected.obligationId))).length;
const legacy = {
  top1Correct: legacyTop1Correct,
  top3Correct: legacyTop3Hits === Math.min(3, gold.topActions.length),
  top3HitRate: Number((legacyTop3Hits / Math.min(3, gold.topActions.length)).toFixed(4)),
  actionableObligationPrecision: Number((gold.legacy.validObligationCount / gold.legacy.surfacedObligationCount).toFixed(4)),
  staleObligationRate: Number((gold.legacy.staleObligationCount / gold.legacy.surfacedObligationCount).toFixed(4)),
  recipientAccuracy: recipientAccuracy(gold.legacy.recipientPredictions, gold.recipientExpectations),
  surfacedObligations: gold.legacy.surfacedObligationCount,
  validObligations: gold.legacy.validObligationCount,
  staleObligations: gold.legacy.staleObligationCount,
};

const ctx = {
  config, now, revision: fixture.revision,
  entities: {actionable_subject: fixture.subjects, verification: [], verification_request: [], document_acceptance_claim: []},
  findings: [],
};
const legacyPlan = planInvestigation(ctx, {role: fixture.role, freshness: fixture.freshness, completeness});
const prioritizedPlan = planInvestigation(ctx, {role: fixture.role, freshness: fixture.freshness, completeness, prioritization: output});
const investigation = {
  legacy: {
    status: legacyPlan.status, targets: legacyPlan.targetCount, gaps: legacyPlan.relevantGapsTotal,
    limitations: legacyPlan.limitationsTotal, localEvidenceReturned: legacyPlan.localEvidence.length,
    localEvidenceTotal: legacyPlan.localEvidenceTotal, payloadBytes: Buffer.byteLength(JSON.stringify(legacyPlan)),
  },
  prioritized: {
    status: prioritizedPlan.status, targets: prioritizedPlan.targetCount, gaps: prioritizedPlan.relevantGapsTotal,
    limitations: prioritizedPlan.limitationsTotal, localEvidenceReturned: prioritizedPlan.localEvidence.length,
    localEvidenceTotal: prioritizedPlan.localEvidenceTotal, payloadBytes: Buffer.byteLength(JSON.stringify(prioritizedPlan)),
    awaitingProcessing: prioritizedPlan.prioritization?.awaitingProcessing || null,
    unnecessaryInvestigationTargets: prioritizedPlan.unnecessaryInvestigationTargets?.length || 0,
  },
};
investigation.nonActionableOrDuplicateGapEntriesSuppressed = Math.max(0, investigation.legacy.gaps - investigation.prioritized.gaps);
investigation.nonPrioritizedLocalEvidenceEntriesOmitted = Math.max(0, investigation.legacy.localEvidenceReturned - investigation.prioritized.localEvidenceReturned);
investigation.remoteTargetsAvoided = Math.max(0, investigation.legacy.targets - investigation.prioritized.targets);
investigation.payloadBytesReduced = Math.max(0, investigation.legacy.payloadBytes - investigation.prioritized.payloadBytes);

const report = {
  schemaVersion: 1, generatedAt: new Date().toISOString(), fixture: fixturePath,
  note: 'Development-only audit/benchmark on frozen v2.2 baseline inputs. Not hidden holdout or independent evaluation; production logic contains no repository-specific answers.',
  nextPin: output.nextPin,
  evidenceAvailability: output.evidenceAvailability,
  counts: output.counts,
  recommendedActions: output.recommendedActions.map(action => ({rank: action.rank, category: action.category, classification: action.classification, receiverRoleKey: action.receiverRoleKey, receiverConfidence: action.receiverConfidence, primaryScope: action.primaryScope, independentProduct: action.independentProduct, sourceUrl: action.sourceUrl, commentId: action.commentId, action: action.action})),
  metrics: {legacyV22: legacy, prioritizedV2_3Development: metrics},
  investigation,
  omissionsAudit: output.omissionsAudit,
  obligationAudit: [...output.actionableObligations, ...output.unresolvedObligations, ...output.excludedObligations].map(item => ({
    id: item.id, rawId: item.rawId || null, kind: item.kind, title: item.title,
    classification: item.classification, category: item.category, reason: item.reason,
    evidenceAuthorRoleKey: item.evidenceAuthorRoleKey || null, receiverRoleKey: item.receiverRoleKey || null,
    receiverCandidates: item.receiverCandidates || [], sourceUrl: item.sourceUrl || null, commentId: item.commentId || null,
    stale: item.stale === true, primaryScope: item.primaryScope === true, independentProduct: item.independentProduct === true,
  })),
  informationalSummary: {
    completedVerifications: output.informationalFindings.filter(item => item.kind === 'completed_verification').length,
    independentCompletedVerifications: output.informationalFindings.filter(item => item.kind === 'completed_verification' && item.independentProduct).length,
    acknowledgedRoleBoundaryDispatches: output.informationalFindings.filter(item => item.kind === 'acknowledged_role_boundary_dispatch').length,
  },
};
const outPath = process.env.PRIORITIZATION_BENCHMARK_OUTPUT || '/tmp/prioritization-development-benchmark.json';
writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify({output: outPath, nextPin: report.nextPin.kind, metrics: report.metrics, counts: report.counts, recommended: report.recommendedActions.slice(0, 4), investigation}, null, 2));
