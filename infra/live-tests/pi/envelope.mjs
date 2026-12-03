import { createHash } from 'node:crypto';

// This is the only profile the executable understands. No resolution of IDs,
// credentials or endpoints and no environment/configuration override.
const rates = Object.freeze({ input: 2_500_000, output: 10_000_000, cacheRead: 250_000, cacheWrite: 3_125_000 });
export const profile = Object.freeze({
  id: 'pi-offline-envelope-v1',
  approvalId: 'fixture-approval-no-egress', ownerId: 'fixture-owner',
  workspaceId: 'fixture-workspace', projectId: 'fixture-project', actorId: 'fixture-actor',
  deploymentId: 'fixture-in-memory', providerId: 'fixture-tape', modelId: 'fixture-two-turns-v1',
  liveDispatch: false,
  maxInputTokensPerTurn: 4096, maxOutputTokensPerTurn: 768,
  turns: 2, maxInFlight: 1, maxAdmissions: 4, retries: 0,
  walletMicroUsd: 46_835, ratesMicroUsdPerMillionTokens: rates,
});
export const profileSha256 = createHash('sha256').update(JSON.stringify(profile)).digest('hex');

const fields = Object.keys(rates);
const denominator = 1_000_000n;
const ceilMicroUsd = (numerator) => (numerator + denominator - 1n) / denominator;
const maxInputRate = BigInt(Math.max(rates.input, rates.cacheRead, rates.cacheWrite));
export const reservation = BigInt(profile.turns) * ceilMicroUsd(
  BigInt(profile.maxInputTokensPerTurn) * maxInputRate + BigInt(profile.maxOutputTokensPerTurn) * BigInt(rates.output));

function normalize(raw) {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length !== fields.length) return null;
  const report = {};
  for (const key of fields) {
    const value = raw[key];
    if (!Object.hasOwn(raw, key) || !Number.isSafeInteger(value) || value < 0 || value > (
      key === 'output' ? profile.maxOutputTokensPerTurn : profile.maxInputTokensPerTurn)) return null;
    report[key] = value;
  }
  // Input, cache read and cache write are disjoint *lots*, not counters that
  // overlap with an inclusive prompt-token total. Require all fields, even zeros.
  return report.input + report.cacheRead + report.cacheWrite <= profile.maxInputTokensPerTurn ? report : null;
}

const priceTurn = (report) => ceilMicroUsd(fields.reduce((sum, key) => sum + BigInt(report[key]) * BigInt(rates[key]), 0n));

// Single-process state model, not a production wallet. One reservation covers
// the entire invocation, including every possible turn, before any handoff.
export function createRehearsal() {
  let remaining = BigInt(profile.walletMicroUsd);
  let halted = false;
  let active = null;
  const rows = [];
  const lookup = (id) => active?.id === id ? active : null;
  const finish = (row, status, charge, uncertain = false) => {
    row.status = status;
    row.chargedMicroUsd = String(charge);
    row.billingUncertain = uncertain;
    remaining += reservation - charge;
    halted ||= uncertain;
    active = null;
    return status;
  };
  const interrupted = (row, reason) => finish(row, reason, row.handoffs ? reservation : 0n, row.handoffs !== 0);
  return Object.freeze({
    admit() {
      if (halted) return { status: 'reconciliation_required' };
      if (active) return { status: 'busy' };
      if (rows.length >= profile.maxAdmissions) return { status: 'admission_limit' };
      if (remaining < reservation) return { status: 'budget_exhausted' };
      remaining -= reservation;
      active = { id: rows.length + 1, status: 'reserved', handoffs: 0, reports: [],
        reservedMicroUsd: String(reservation), chargedMicroUsd: null, billingUncertain: false };
      rows.push(active);
      return { status: 'reserved', id: active.id };
    },
    // Record the irreversible boundary BEFORE transport, not after an ACK.
    handoff(id, turn) {
      const row = lookup(id);
      if (!row || turn !== row.handoffs + 1 || turn > profile.turns || row.reports.length !== row.handoffs) return false;
      row.handoffs++;
      row.status = 'in_flight';
      return true;
    },
    report(id, turn, raw) {
      const row = lookup(id);
      if (!row || turn !== row.handoffs || turn !== row.reports.length + 1) return 'ignored';
      const report = normalize(raw);
      if (!report) return interrupted(row, 'invalid_usage');
      row.reports.push(report);
      return 'recorded';
    },
    complete(id) {
      const row = lookup(id);
      if (!row || row.reports.length !== profile.turns) return 'ignored';
      return finish(row, 'complete', row.reports.reduce((sum, report) => sum + priceTurn(report), 0n));
    },
    cancel(id) {
      const row = lookup(id);
      return row ? interrupted(row, 'cancelled') : 'ignored';
    },
    timeout(id) {
      const row = lookup(id);
      return row ? interrupted(row, 'timeout') : 'ignored';
    },
    lose(id) {
      const row = lookup(id);
      return row ? interrupted(row, 'lost') : 'ignored';
    },
    evidence() {
      return { remainingMicroUsd: String(remaining), halted, invocations: structuredClone(rows) };
    },
  });
}
