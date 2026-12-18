#!/usr/bin/env node
// Independent factual-correctness assertions. Expectations are sourced from
// raw evidence (comments/ledger) separately from production surface outputs, so
// all API surfaces agreeing on a wrong value still fails this verifier.
import {readFileSync, writeFileSync} from 'node:fs';

const origin = process.env.RIZZFORGE_ORIGIN || 'http://127.0.0.1:18080';
const projectId = process.env.RIZZFORGE_PROJECT_ID || '0b3182d2-7da8-4f96-aaaf-34f6b01a91a7';
const tokenFile = process.env.RIZZFORGE_TOKEN_FILE || '/home/mojo/.config/rizzforge-private/token';
const role = process.env.RIZZFORGE_ROLE || 'linux-coordinator';
const expectationsFile = process.env.FACTUAL_EXPECTATIONS || 'test/fixtures/operations-intelligence/live-factual-expectations-v2.json';
const token = readFileSync(tokenFile, 'utf8').trim();
const expectations = JSON.parse(readFileSync(expectationsFile, 'utf8'));
const base = `${origin}/internal/projects/${projectId}/operations`;
async function get(path) {
  const response = await fetch(`${base}${path}`, {headers: {Authorization: `Bearer ${token}`, Accept: 'application/json'}, redirect: 'error'});
  const text = await response.text();
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return JSON.parse(text);
}
const data = {
  coordinate: await get(`/coordinate?role=${encodeURIComponent(role)}`),
  completeness: await get(`/completeness?role=${encodeURIComponent(role)}`),
  investigate: await get(`/investigate?role=${encodeURIComponent(role)}`),
  board: await get('/hydration/board'),
  releaseReadiness: await get('/release-readiness'),
  releases: await get('/releases'),
};
const states = {
  coordinate: data.coordinate.operationalState,
  completeness: data.completeness.operationalState,
  investigate: data.investigate.operationalState,
  board: data.board.operationalState,
  releaseReadiness: data.releaseReadiness.operationalState,
  releases: data.releases.operationalState,
};
const checks = [];
const check = (name, condition, detail = null) => checks.push({name, ok: Boolean(condition), detail});
const stable = value => JSON.stringify(value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
function matchesExpectation(actual, expectedValue) {
  if (expectedValue && typeof expectedValue === 'object' && !Array.isArray(expectedValue)) {
    const descriptorKeys = ['regex', 'includes', 'includesAny', 'everyIncludes', 'lengthAtLeast', 'not', 'equals', 'arrayContains', 'startsWith'];
    if (descriptorKeys.some(key => Object.hasOwn(expectedValue, key))) {
      let ok = true;
      if (Object.hasOwn(expectedValue, 'regex')) ok = ok && new RegExp(expectedValue.regex).test(String(actual));
      if (Object.hasOwn(expectedValue, 'includes')) ok = ok && Array.isArray(actual) && actual.includes(expectedValue.includes);
      if (Object.hasOwn(expectedValue, 'includesAny')) ok = ok && Array.isArray(actual) && expectedValue.includesAny.some(item => actual.includes(item));
      if (Object.hasOwn(expectedValue, 'everyIncludes')) ok = ok && Array.isArray(actual) && expectedValue.everyIncludes.every(item => actual.includes(item));
      if (Object.hasOwn(expectedValue, 'lengthAtLeast')) ok = ok && Boolean(actual && actual.length >= expectedValue.lengthAtLeast);
      if (Object.hasOwn(expectedValue, 'not')) ok = ok && actual !== expectedValue.not;
      if (Object.hasOwn(expectedValue, 'equals')) ok = ok && JSON.stringify(actual) === JSON.stringify(expectedValue.equals);
      if (Object.hasOwn(expectedValue, 'arrayContains')) ok = ok && Array.isArray(actual) && expectedValue.arrayContains.every(item => actual.some(entry => matchesExpectation(entry, item)));
      if (Object.hasOwn(expectedValue, 'startsWith')) ok = ok && String(actual || '').startsWith(expectedValue.startsWith);
      return ok;
    }
    return Object.entries(expectedValue).every(([key, value]) => matchesExpectation(actual?.[key], value));
  }
  return actual === expectedValue;
}
for (const [surfaceName, state] of Object.entries(states)) {
  for (const expected of expectations.packages || []) {
    const pkg = (state.packages || []).find(item => (expected.sha256 && item.sha256 === expected.sha256) || (expected.name && item.name === expected.name));
    check(`${surfaceName}: package ${expected.name} exists`, Boolean(pkg), {expected, available: (state.packages || []).map(p => [p.name, p.sha256])});
    if (!pkg) continue;
    for (const [field, expectedValue] of Object.entries(expected.expect || {})) {
      const actual = pkg[field];
      check(`${surfaceName}: package ${expected.name}.${field} expected ${stable(expectedValue)} got ${stable(actual)}`, matchesExpectation(actual, expectedValue), {expected: expectedValue, actual});
    }
  }
  for (const expected of expectations.workCounts || []) {
    const entry = (state.workCountReconciliation?.milestones || []).find(item => item.milestone === expected.milestone);
    check(`${surfaceName}: milestone ${expected.milestone} reconciliation exists`, Boolean(entry), {available: state.workCountReconciliation?.milestones?.map(m => m.milestone)});
    if (!entry) continue;
    check(`${surfaceName}: milestone ${expected.milestone} documented ledger count matches raw ledger expectation`, entry.documented?.accepted === expected.documentedAccepted && entry.documented?.total === expected.documentedTotal, {expected: [expected.documentedAccepted, expected.documentedTotal], actual: [entry.documented?.accepted, entry.documented?.total]});
    if (expected.sourceRefSha) check(`${surfaceName}: milestone ${expected.milestone} documented source revision matches`, String(entry.documented?.sourceRefSha || '').startsWith(expected.sourceRefSha), {expected: expected.sourceRefSha, actual: entry.documented?.sourceRefSha});
    if (expected.latestReportedAccepted !== undefined) check(`${surfaceName}: milestone ${expected.milestone} latest reported count matches raw report expectation`, entry.latestReported?.accepted === expected.latestReportedAccepted && entry.latestReported?.total === expected.latestReportedTotal, {expected: [expected.latestReportedAccepted, expected.latestReportedTotal], actual: entry.latestReported && [entry.latestReported.accepted, entry.latestReported.total]});
    if (expected.agreement !== undefined) check(`${surfaceName}: milestone ${expected.milestone} agreement matches raw expectation`, entry.agreement === expected.agreement, {expected: expected.agreement, actual: entry.agreement, differences: entry.differences});
    if (expected.latestReportedSourceRefSha) check(`${surfaceName}: milestone ${expected.milestone} latest reported source revision matches`, String(entry.latestReported?.sourceRefSha || '').startsWith(expected.latestReportedSourceRefSha), {expected: expected.latestReportedSourceRefSha, actual: entry.latestReported?.sourceRefSha});
    if (expected.latestReportedSourcePath) check(`${surfaceName}: milestone ${expected.milestone} latest reported document path matches`, entry.latestReported?.sourcePath === expected.latestReportedSourcePath, {expected: expected.latestReportedSourcePath, actual: entry.latestReported?.sourcePath});
    if (expected.workingLedgerRevision) check(`${surfaceName}: milestone ${expected.milestone} preserves referenced working ledger revision`, entry.underlyingWorkingRevision?.revision === expected.workingLedgerRevision, {expected: expected.workingLedgerRevision, actual: entry.underlyingWorkingRevision?.revision});
    if (expected.workingLedgerAvailable !== undefined) check(`${surfaceName}: milestone ${expected.milestone} working ledger availability`, entry.underlyingWorkingRevision?.available === expected.workingLedgerAvailable, {expected: expected.workingLedgerAvailable, actual: entry.underlyingWorkingRevision?.available});
    if (expected.workingLedgerTreeSha) check(`${surfaceName}: milestone ${expected.milestone} preserves referenced working ledger tree`, entry.underlyingWorkingRevision?.treeSha === expected.workingLedgerTreeSha, {expected: expected.workingLedgerTreeSha, actual: entry.underlyingWorkingRevision?.treeSha});
    if (expected.reportedAdditionalAcceptance !== undefined) check(`${surfaceName}: milestone ${expected.milestone} reported additional acceptance delta`, entry.reportedAdditionalAcceptance === expected.reportedAdditionalAcceptance, {expected: expected.reportedAdditionalAcceptance, actual: entry.reportedAdditionalAcceptance});
    if (expected.additionalCandidateIdentifiers) check(`${surfaceName}: milestone ${expected.milestone} reported additional acceptance candidates`, expected.additionalCandidateIdentifiers.every(id => (entry.candidateAdditionalAcceptanceItems || []).some(item => item.cardId === id || item.taskId === id)), {expected: expected.additionalCandidateIdentifiers, actual: entry.candidateAdditionalAcceptanceItems});
    if (expected.differenceKinds) check(`${surfaceName}: milestone ${expected.milestone} discrepancy kinds explicit`, expected.differenceKinds.every(kind => (entry.differences || []).some(item => item.kind === kind)), {expected: expected.differenceKinds, actual: entry.differences?.map(item => item.kind)});
  }
}
for (const expected of expectations.handoffs || []) {
  const handoff = (data.completeness.handoffs || []).find(item => item.id === expected.id || (expected.sourceCommentId && String(item.sourceUrl || '').includes(`#issuecomment-${expected.sourceCommentId}`)));
  check(`completeness: handoff ${expected.id || expected.sourceCommentId} exists`, Boolean(handoff), {available: (data.completeness.handoffs || []).map(h => [h.id, h.status])});
  if (!handoff) continue;
  for (const [field, expectedValue] of Object.entries(expected.expect || {})) {
    const actual = handoff[field];
    check(`completeness: handoff ${expected.id || expected.sourceCommentId}.${field} expected ${stable(expectedValue)} got ${stable(actual)}`, matchesExpectation(actual, expectedValue), {expected: expectedValue, actual});
  }
  if (expected.mustNotBeCompleted) check(`completeness: handoff ${expected.id || expected.sourceCommentId} is not classified completed work`, handoff.completed === false, {status: handoff.status, completion: handoff.completion, completionInference: handoff.completionInference});
}
if (expectations.ownerApproval) {
  const expected = expectations.ownerApproval;
  for (const [surfaceName, state] of Object.entries(states)) {
    const primary = state.recordedOwnerApproval?.recordedOwnerApproval || null;
    check(`${surfaceName}: recorded owner approval cites exact raw decision evidence ${expected.commentId}`, primary?.commentId === expected.commentId, {actual: primary?.commentId});
    check(`${surfaceName}: owner approval provenance ${expected.provenance}`, primary?.provenance === expected.provenance, {actual: primary?.provenance});
    check(`${surfaceName}: owner authorization remains independently unauthenticated`, primary?.authenticatedOwnerAuthorization === false, {actual: primary?.authenticatedOwnerAuthorization});
  }
}
const report = {
  generatedAt: new Date().toISOString(), origin, projectId, role, expectationsFile,
  ok: checks.every(check => check.ok), checks,
  passed: checks.filter(check => check.ok).length, failed: checks.filter(check => !check.ok).length,
  sourceNote: 'Expected facts are independently recorded from raw source comments/ledger before comparing surface outputs; surface-to-surface agreement alone is not sufficient.',
};
const output = process.env.FACTUAL_CORRECTNESS_OUTPUT || '/home/mojo/rizz-operations/factual-correctness.json';
writeFileSync(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ok: report.ok, passed: report.passed, failed: report.failed, failedChecks: checks.filter(c => !c.ok), output}));
process.exitCode = report.ok ? 0 : 1;
