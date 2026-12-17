import assert from 'node:assert/strict';
import test from 'node:test';
import { applyFindingLifecycle, transitionFinding } from '../../apps/api/operations/drift.mjs';
import { makeFinding } from '../../apps/api/operations/drift-coordination.mjs';

const model = { repository: { id: 'mojomast/rizzdaw' } };
const now = Date.parse('2026-12-17T19:40:00Z');

function finding(overrides = {}) {
  return makeFinding(model, now, {
    category: 'D01', severity: 'high', productKey: 'rizzdaw-desktop', subjectKey: 'd01:test:subject',
    title: 'Test finding', summary: 'Test summary', confidence: 'strongly_inferred',
    suggestedResolution: 'Fix it', closureCondition: 'Condition cleared',
    evidence: [{ label: 'Evidence A', url: 'https://github.com/mojomast/rizzdaw/pull/2#issuecomment-1' }],
    revisions: [{ sha: 'a'.repeat(40), role: 'verified' }],
    ...overrides,
  });
}

test('findings dedupe by stable id, preserve first observation and resolve only when evaluated', () => {
  const first = applyFindingLifecycle([], [finding()], { now, evaluatedCategories: { D01: true } });
  assert.equal(first.findings.length, 1);
  assert.equal(first.findings[0].state, 'open');
  assert.equal(first.findings[0].occurrenceCount, 1);
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].kind, 'detected');
  const firstSeen = first.findings[0].firstObservedAt;

  // Repeated identical detection is idempotent: no new event, same first timestamp.
  const repeat = applyFindingLifecycle(first.findings, [finding()], { now: now + 60_000, evaluatedCategories: { D01: true } });
  assert.equal(repeat.events.length, 0);
  assert.equal(repeat.findings[0].firstObservedAt, firstSeen);
  assert.equal(repeat.findings[0].occurrenceCount, 1);

  // Incomplete evidence must never resolve an existing finding.
  const deferred = applyFindingLifecycle(repeat.findings, [], { now: now + 120_000, evaluatedCategories: { D01: false } });
  assert.equal(deferred.findings[0].state, 'open');
  assert.equal(deferred.events.length, 0);
  assert.equal(deferred.findings[0].raw.deferredBecause, 'incomplete_or_stale_sources');

  // With complete fresh evidence and no detection, the finding resolves once.
  const resolved = applyFindingLifecycle(deferred.findings, [], { now: now + 180_000, evaluatedCategories: { D01: true } });
  assert.equal(resolved.findings[0].state, 'resolved');
  assert.equal(resolved.events[0].kind, 'resolved');
  assert.equal(resolved.findings[0].reopenedCount, 0);
  const resolvedAgain = applyFindingLifecycle(resolved.findings, [], { now: now + 240_000, evaluatedCategories: { D01: true } });
  assert.equal(resolvedAgain.events.length, 0, 'a resolved finding stays resolved without noise');

  // Re-detection reopens with history and preserved first timestamp.
  const reopened = applyFindingLifecycle(resolvedAgain.findings, [finding()], { now: now + 300_000, evaluatedCategories: { D01: true } });
  assert.equal(reopened.findings[0].state, 'open');
  assert.equal(reopened.findings[0].firstObservedAt, firstSeen);
  assert.equal(reopened.findings[0].reopenedCount, 1);
  assert.equal(reopened.events[0].kind, 'reopened');
});

test('acknowledged or dismissed findings stay quiet on unchanged evidence and reopen when evidence changes', () => {
  const initial = applyFindingLifecycle([], [finding()], { now, evaluatedCategories: { D01: true } }).findings;
  const acked = { ...initial[0], state: 'acknowledged', stateReason: 'reviewed', stateActorId: 'owner', stateAt: new Date(now).toISOString() };
  const same = applyFindingLifecycle([acked], [finding()], { now: now + 60_000, evaluatedCategories: { D01: true } });
  assert.equal(same.findings[0].state, 'acknowledged');
  assert.equal(same.events.length, 0);

  const dismissed = transitionFinding(acked, 'dismiss', { actorId: 'owner', reason: 'known duplicate', now: now + 1000 });
  assert.equal(dismissed.state, 'dismissed');
  const dismissedStable = applyFindingLifecycle([dismissed], [finding()], { now: now + 60_000, evaluatedCategories: { D01: true } });
  assert.equal(dismissedStable.findings[0].state, 'dismissed');
  assert.equal(dismissedStable.findings[0].stateReason, 'known duplicate');

  const changed = finding({ summary: 'Test summary with materially different evidence', evidence: [{ label: 'Evidence B', url: 'https://github.com/mojomast/rizzdaw/pull/2#issuecomment-2' }] });
  const reopened = applyFindingLifecycle([dismissed], [changed], { now: now + 120_000, evaluatedCategories: { D01: true } });
  assert.equal(reopened.findings[0].state, 'open');
  assert.equal(reopened.findings[0].reopenedCount, 1);
  assert.match(reopened.findings[0].stateReason, /underlying evidence changed/);
  assert.equal(reopened.events[0].kind, 'reopened');
  assert.equal(reopened.findings[0].evidenceHash, changed.evidenceHash);
});

test('human lifecycle transitions validate state and preserve audit fields', () => {
  const base = { ...finding(), firstObservedAt: new Date(now).toISOString(), lastReconciledAt: new Date(now).toISOString(), state: 'open', reopenedCount: 0 };
  assert.equal(transitionFinding(base, 'invalid', { actorId: 'owner' }), null);
  const ack = transitionFinding(base, 'acknowledge', { actorId: 'owner', reason: 'triage' , now });
  assert.equal(ack.state, 'acknowledged');
  assert.equal(ack.stateActorId, 'owner');
  const dismiss = transitionFinding(ack, 'dismiss', { actorId: 'owner', reason: 'false positive', now: now + 1 });
  assert.equal(dismiss.state, 'dismissed');
  const reopen = transitionFinding(dismiss, 'reopen', { actorId: 'owner', reason: 'new evidence', now: now + 2 });
  assert.equal(reopen.state, 'open');
  assert.equal(reopen.reopenedCount, 1);
  assert.equal(reopen.resolvedAt, null);
  const resolve = transitionFinding(reopen, 'resolve', { actorId: 'owner', reason: 'manually verified', now: now + 3 });
  assert.equal(resolve.state, 'resolved');
  assert.equal(transitionFinding(resolve, 'acknowledge', { actorId: 'owner' }), null);
  assert.equal(transitionFinding(resolve, 'reopen', { actorId: 'owner', now: now + 4 }).state, 'open');
});
