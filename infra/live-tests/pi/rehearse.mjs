#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createRehearsal, profile, profileSha256 } from './envelope.mjs';

const args = process.argv.slice(2);
if (args.length !== 1 || args[0] !== 'offline') {
  process.stderr.write(args[0] === 'live' ? 'pi_live_dispatch_disabled\n' : 'usage: rehearse.mjs offline\n');
  process.exitCode = args[0] === 'live' ? 78 : 64;
} else {
  // Fixed tape of synthetic final usage reports, not prompt estimates, SDK
  // telemetry or provider invoices. The harness has no transport to configure.
  const tape = [
    { input: 1000, output: 20, cacheRead: 0, cacheWrite: 256 },
    { input: 500, output: 90, cacheRead: 900, cacheWrite: 0 },
  ];
  const ledger = createRehearsal();
  const first = ledger.admit();
  assert.deepEqual(first, { status: 'reserved', id: 1 });
  for (const [index, report] of tape.entries()) {
    assert.equal(ledger.handoff(first.id, index + 1), true);
    assert.equal(ledger.report(first.id, index + 1, report), 'recorded');
  }
  assert.equal(ledger.complete(first.id), 'complete');

  const second = ledger.admit();
  assert.deepEqual(second, { status: 'reserved', id: 2 });
  assert.equal(ledger.cancel(second.id), 'cancelled');
  assert.equal(ledger.handoff(second.id, 1), false);

  const third = ledger.admit();
  assert.deepEqual(third, { status: 'reserved', id: 3 });
  assert.equal(ledger.handoff(third.id, 1), true);
  assert.equal(ledger.report(third.id, 1, tape[0]), 'recorded');
  assert.equal(ledger.handoff(third.id, 2), true);
  assert.equal(ledger.cancel(third.id), 'cancelled');
  const lateResponse = ledger.report(third.id, 2, tape[1]);
  const lateSettlement = ledger.complete(third.id);
  const redispatch = ledger.handoff(third.id, 2);
  const nextAdmission = ledger.admit().status;
  assert.deepEqual({ lateResponse, lateSettlement, redispatch, nextAdmission }, {
    lateResponse: 'ignored', lateSettlement: 'ignored', redispatch: false, nextAdmission: 'reconciliation_required',
  });
  const evidence = ledger.evidence();
  assert.equal(evidence.remainingMicroUsd, '0');
  assert.deepEqual(evidence.invocations.map(({ chargedMicroUsd }) => chargedMicroUsd), ['5875', '0', '40960']);
  process.stdout.write(`${JSON.stringify({
    schema: 'pi-envelope-rehearsal-v1', mode: 'offline', usageSource: 'synthetic_final_report_tape',
    actualSpendMicroUsd: '0', profile, profileSha256, ...evidence,
    lateResponse, lateSettlement, redispatch, nextAdmission,
  }, null, 2)}\n`);
}
