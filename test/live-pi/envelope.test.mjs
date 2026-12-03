import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRehearsal, profile, reservation } from '../../infra/live-tests/pi/envelope.mjs';

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const worst = { ...zero, output: 768, cacheWrite: 4096 };

function success(ledger, report) {
  const { remainingMicroUsd: before } = ledger.evidence();
  const { id } = ledger.admit();
  assert.ok(id);
  const reserved = ledger.evidence();
  assert.equal(BigInt(reserved.remainingMicroUsd), BigInt(before) - reservation);
  assert.equal(reserved.invocations.at(-1).handoffs, 0);
  for (const turn of [1, 2]) {
    assert.equal(ledger.handoff(id, turn), true);
    assert.equal(ledger.report(id, turn, report), 'recorded');
  }
  assert.equal(ledger.complete(id), 'complete');
  return ledger.evidence().invocations.at(-1).chargedMicroUsd;
}

test('integer worst case reserves both turns before handoff, including cache writes', () => {
  const ledger = createRehearsal();
  assert.equal(reservation, 40_960n);
  assert.equal(success(ledger, worst), '40960');
  assert.equal(ledger.evidence().remainingMicroUsd, '5875');
  assert.deepEqual(ledger.admit(), { status: 'budget_exhausted' });
  assert.equal(ledger.handoff(2, 1), false);
});

test('settlement rounds per request, and explicit zero usage is not unknown', () => {
  const ledger = createRehearsal();
  // A quarter microUSD on each of two requests rounds to one each.
  assert.equal(success(ledger, { ...zero, cacheRead: 1 }), '2');
  assert.equal(success(ledger, zero), '0');
  assert.equal(ledger.evidence().remainingMicroUsd, '46833');
});

test('single slot, finite admissions, and cancelled IDs cannot be reused', () => {
  const ledger = createRehearsal();
  for (let id = 1; id <= profile.maxAdmissions; id++) {
    assert.deepEqual(ledger.admit(), { status: 'reserved', id });
    assert.deepEqual(ledger.admit(), { status: 'busy' });
    assert.equal(ledger.cancel(id), 'cancelled');
    assert.equal(ledger.handoff(id, 1), false);
    assert.equal(ledger.evidence().remainingMicroUsd, '46835');
  }
  assert.deepEqual(ledger.admit(), { status: 'admission_limit' });
});

test('turns cannot be replayed, reordered, or completed before validated usage', () => {
  const ledger = createRehearsal();
  const { id } = ledger.admit();
  assert.equal(ledger.handoff(id, 2), false);
  assert.equal(ledger.report(id, 1, zero), 'ignored');
  assert.equal(ledger.handoff(id, 1), true);
  assert.equal(ledger.handoff(id, 1), false);
  assert.equal(ledger.handoff(id, 2), false);
  assert.equal(ledger.complete(id), 'ignored');
  assert.equal(ledger.report(id, 1, zero), 'recorded');
  assert.equal(ledger.report(id, 1, worst), 'ignored');
  assert.equal(ledger.handoff(id, 2), true);
  assert.equal(ledger.report(id, 2, zero), 'recorded');
  assert.equal(ledger.handoff(id, 3), false);
  assert.equal(ledger.complete(id), 'complete');
  assert.equal(ledger.complete(id), 'ignored');
});

test('unusable usage cannot refund or authorize a further handoff', () => {
  for (const invalid of [null, {}, { input: 0, output: 0, cacheRead: 0 }, { ...zero, extra: 1 },
    { ...zero, output: '0' }, { ...zero, output: 0.5 }, { ...zero, output: 769 }, { ...zero, input: -1 },
    { ...zero, input: Infinity }, { ...zero, input: 4096, cacheRead: 1 }, { ...zero, cacheWrite: 4097 }]) {
    const ledger = createRehearsal();
    const { id } = ledger.admit();
    assert.equal(ledger.handoff(id, 1), true);
    assert.equal(ledger.report(id, 1, invalid), 'invalid_usage');
    assert.equal(ledger.handoff(id, 2), false);
    assert.equal(ledger.complete(id), 'ignored');
    const { invocations: [row], remainingMicroUsd } = ledger.evidence();
    assert.equal(row.billingUncertain, true);
    assert.deepEqual(row.reports, []);
    assert.equal(row.chargedMicroUsd, '40960');
    assert.equal(remainingMicroUsd, '5875');
    assert.deepEqual(ledger.admit(), { status: 'reconciliation_required' });
  }
});

test('cancel, timeout and lost response after handoff retain full spend and ignore late evidence', () => {
  for (const [action, status] of [['cancel', 'cancelled'], ['timeout', 'timeout'], ['lose', 'lost']]) {
    const ledger = createRehearsal();
    const { id } = ledger.admit();
    assert.equal(ledger.handoff(id, 1), true);
    assert.equal(ledger[action](id), status);
    const evidence = ledger.evidence();
    assert.equal(evidence.invocations[0].billingUncertain, true);
    assert.equal(evidence.invocations[0].chargedMicroUsd, '40960');
    assert.equal(evidence.remainingMicroUsd, '5875');
    assert.equal(ledger.report(id, 1, zero), 'ignored');
    assert.equal(ledger.complete(id), 'ignored');
    assert.equal(ledger.handoff(id, 1), false);
    assert.equal(ledger.handoff(id, 2), false);
    assert.deepEqual(ledger.admit(), { status: 'reconciliation_required' });
    assert.deepEqual(ledger.evidence(), evidence);
  }
});

const executable = fileURLToPath(new URL('../../infra/live-tests/pi/rehearse.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [executable, ...args], {
  env: { TEST_ONLY_SENTINEL: 'private-sentinel-never-emit' }, encoding: 'utf8', timeout: 3000,
});

test('CLI emits deterministic, labeled, redacted evidence with zero actual spend', () => {
  const result = run('offline');
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.equal(run('offline').stdout, result.stdout);
  assert.equal(result.stdout.includes('private-sentinel-never-emit'), false);
  const evidence = JSON.parse(result.stdout);
  assert.equal(evidence.actualSpendMicroUsd, '0');
  assert.equal(evidence.mode, 'offline');
  assert.equal(evidence.profile.liveDispatch, false);
  assert.equal(evidence.usageSource, 'synthetic_final_report_tape');
  assert.deepEqual(evidence.invocations.map(({ handoffs }) => handoffs), [2, 0, 2]);
  assert.equal(evidence.lateResponse, 'ignored');
  assert.equal(evidence.redispatch, false);
});

test('live refuses even with approval-shaped arguments, and offline rejects overrides', () => {
  for (const args of [['live'], ['live', '--approval-record', 'fixture-approval-not-a-file']]) {
    const result = run(...args);
    assert.equal(result.status, 78);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'pi_live_dispatch_disabled\n');
  }
  for (const args of [[], ['offline', '--profile', 'other']]) {
    const result = run(...args);
    assert.equal(result.status, 64);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'usage: rehearse.mjs offline\n');
  }
});
