// Deterministic reconciliation orchestration and finding lifecycle.

import {
  detectD01, detectD02, detectD03, detectD04,
} from './drift-coordination.mjs';
import {
  detectD05, detectD06, detectD07, detectD08, detectD09, detectD10, detectD11, detectD12, detectD13,
  detectD14, evaluateSources,
} from './drift-operations.mjs';

const DETECTORS = {
  D01: detectD01, D02: detectD02, D03: detectD03, D04: detectD04,
  D05: detectD05, D06: detectD06, D07: detectD07, D08: detectD08,
  D09: detectD09, D10: detectD10, D11: detectD11, D12: detectD12, D13: detectD13,
};

export function detectFindings(config, model, { now = Date.now(), sources = [] } = {}) {
  const sourceEvaluation = evaluateSources(config, sources, now);
  const findings = [];
  const errors = [];
  for (const [category, detector] of Object.entries(DETECTORS)) {
    if (!sourceEvaluation.evaluatedCategories[category]) continue;
    try {
      findings.push(...detector(config, model, now));
    } catch (error) {
      errors.push({ category, error: error.message });
    }
  }
  findings.push(...detectD14(config, model, now, sourceEvaluation));
  // Dedupe by stable id in case a rule generated the same subject twice.
  const byId = new Map();
  for (const finding of findings) byId.set(finding.id, finding);
  return {
    findings: [...byId.values()],
    sourceEvaluation,
    detectionErrors: errors,
    meta: {
      visibilityHealthy: sourceEvaluation.visibilityHealthy,
      evaluatedCategories: sourceEvaluation.evaluatedCategories,
      sourceProblems: sourceEvaluation.problems.map((problem) => ({ name: problem.name, problem: problem.problem, detail: problem.detail, required: problem.required })),
      detectionErrors: errors,
    },
  };
}

function iso(ms) {
  return new Date(ms).toISOString();
}

export function applyFindingLifecycle(previousFindings, detectedFindings, { now = Date.now(), evaluatedCategories = {} } = {}) {
  const nowIso = iso(now);
  const previousById = new Map((previousFindings || []).map((finding) => [finding.id, finding]));
  const detectedById = new Map((detectedFindings || []).map((finding) => [finding.id, finding]));
  const results = new Map();
  const events = [];
  const addEvent = (finding, kind, note, evidenceHash, evidence) => {
    events.push({
      findingId: finding.id, at: nowIso, kind, actorId: null, note: note || null,
      evidenceHash: evidenceHash || finding.evidenceHash || null, evidence: evidence || finding.evidence || [],
    });
  };
  for (const [id, detected] of detectedById.entries()) {
    const previous = previousById.get(id) || null;
    if (!previous) {
      const finding = {
        ...detected,
        firstObservedAt: nowIso, lastReconciledAt: nowIso,
        state: 'open', stateReason: null, stateActorId: null, stateAt: null,
        resolvedAt: null, reopenedAt: null, reopenedCount: 0, occurrenceCount: 1,
        raw: { ...(detected.raw || {}), deferredBecause: null },
      };
      results.set(id, finding);
      addEvent(finding, 'detected', 'finding detected by deterministic reconciliation', finding.evidenceHash, finding.evidence);
      continue;
    }
    const finding = {
      ...previous,
      ...detected,
      firstObservedAt: previous.firstObservedAt || nowIso,
      lastReconciledAt: nowIso,
      resolvedAt: previous.state === 'resolved' ? null : previous.resolvedAt || null,
      raw: { ...(previous.raw || {}), ...(detected.raw || {}), deferredBecause: null },
    };
    if (previous.state === 'resolved') {
      finding.state = 'open';
      finding.stateReason = 'reopened: condition observed again';
      finding.stateActorId = null;
      finding.stateAt = nowIso;
      finding.reopenedAt = nowIso;
      finding.reopenedCount = (previous.reopenedCount || 0) + 1;
      finding.occurrenceCount = (previous.occurrenceCount || 1) + 1;
      results.set(id, finding);
      addEvent(finding, 'reopened', finding.stateReason, finding.evidenceHash, finding.evidence);
    } else if (['acknowledged', 'dismissed'].includes(previous.state) && previous.evidenceHash !== detected.evidenceHash) {
      finding.state = 'open';
      finding.stateReason = 'reopened: underlying evidence changed';
      finding.stateActorId = null;
      finding.stateAt = nowIso;
      finding.reopenedAt = nowIso;
      finding.reopenedCount = (previous.reopenedCount || 0) + 1;
      finding.occurrenceCount = (previous.occurrenceCount || 1) + 1;
      results.set(id, finding);
      addEvent(finding, 'reopened', finding.stateReason, finding.evidenceHash, finding.evidence);
    } else if (['acknowledged', 'dismissed'].includes(previous.state)) {
      // Same evidence: preserve human acknowledgement/dismissal without generating noise.
      finding.state = previous.state;
      finding.stateReason = previous.stateReason;
      finding.stateActorId = previous.stateActorId;
      finding.stateAt = previous.stateAt;
      finding.occurrenceCount = previous.occurrenceCount || 1;
      results.set(id, finding);
    } else {
      finding.state = 'open';
      finding.stateReason = previous.stateReason ? null : previous.stateReason;
      finding.occurrenceCount = previous.occurrenceCount || 1;
      if (previous.evidenceHash !== detected.evidenceHash) {
        finding.occurrenceCount += 1;
        addEvent(finding, 'updated', 'underlying evidence changed', finding.evidenceHash, finding.evidence);
      }
      results.set(id, finding);
    }
  }
  for (const [id, previous] of previousById.entries()) {
    if (detectedById.has(id)) continue;
    if (previous.state === 'resolved') {
      results.set(id, previous);
      continue;
    }
    const evaluable = evaluatedCategories[previous.category] !== false;
    if (!evaluable) {
      // Incomplete evidence must never resolve a finding or present the project as settled.
      results.set(id, {
        ...previous,
        lastReconciledAt: previous.lastReconciledAt,
        raw: { ...(previous.raw || {}), deferredBecause: 'incomplete_or_stale_sources' },
      });
      continue;
    }
    const finding = {
      ...previous,
      state: 'resolved',
      stateReason: 'closed: condition no longer observed with complete fresh sources',
      stateActorId: null,
      stateAt: nowIso,
      resolvedAt: nowIso,
      lastReconciledAt: nowIso,
      raw: { ...(previous.raw || {}), deferredBecause: null, resolvedBy: 'reconciliation' },
    };
    results.set(id, finding);
    addEvent(finding, 'resolved', finding.stateReason, finding.evidenceHash, finding.evidence);
  }
  return {
    findings: [...results.values()].sort((a, b) => String(b.lastReconciledAt).localeCompare(String(a.lastReconciledAt)) || a.category.localeCompare(b.category) || a.id.localeCompare(b.id)),
    events,
  };
}

export function reconcile(config, model, { now = Date.now(), sources = [], previousFindings = [] } = {}) {
  const detection = detectFindings(config, model, { now, sources });
  const lifecycle = applyFindingLifecycle(previousFindings, detection.findings, {
    now, evaluatedCategories: detection.sourceEvaluation.evaluatedCategories,
  });
  return {
    findings: lifecycle.findings,
    events: lifecycle.events,
    activeFindings: detection.findings,
    sourceEvaluation: detection.sourceEvaluation,
    meta: detection.meta,
    detectionErrors: detection.detectionErrors,
  };
}

export function transitionFinding(finding, action, { actorId, reason = null, now = Date.now() } = {}) {
  const nowIso = iso(now);
  if (!['acknowledge', 'dismiss', 'reopen', 'resolve'].includes(action)) return null;
  if (action === 'acknowledge') {
    if (finding.state === 'resolved') return null;
    return { ...finding, state: 'acknowledged', stateReason: reason || 'acknowledged by owner', stateActorId: actorId || null, stateAt: nowIso };
  }
  if (action === 'dismiss') {
    if (finding.state === 'resolved') return null;
    return { ...finding, state: 'dismissed', stateReason: reason || 'dismissed with reason', stateActorId: actorId || null, stateAt: nowIso };
  }
  if (action === 'reopen') {
    if (finding.state === 'open') return null;
    return {
      ...finding, state: 'open', stateReason: reason || 'reopened for review', stateActorId: actorId || null,
      stateAt: nowIso, resolvedAt: null, reopenedAt: nowIso, reopenedCount: (finding.reopenedCount || 0) + 1,
    };
  }
  if (action === 'resolve') {
    if (finding.state === 'resolved') return null;
    return { ...finding, state: 'resolved', stateReason: reason || 'resolved by human review', stateActorId: actorId || null, stateAt: nowIso, resolvedAt: nowIso };
  }
  return null;
}
