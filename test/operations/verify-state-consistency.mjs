#!/usr/bin/env node
// Cross-surface consistency verifier. Compares the shared canonical operational
// state returned by coordinate, completeness, source freshness, investigation,
// the Observed Board, release readiness and the Releases dashboard. Read-only.
import {readFileSync, writeFileSync} from 'node:fs';

const origin = process.env.RIZZFORGE_ORIGIN || 'http://127.0.0.1:18080';
const projectId = process.env.RIZZFORGE_PROJECT_ID || '0b3182d2-7da8-4f96-aaaf-34f6b01a91a7';
const tokenFile = process.env.RIZZFORGE_TOKEN_FILE || '/home/mojo/.config/rizzforge-private/token';
const role = process.env.RIZZFORGE_ROLE || 'linux-coordinator';
const token = readFileSync(tokenFile, 'utf8').trim();
const base = `${origin}/internal/projects/${projectId}/operations`;
const stable = value => {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
};
const eq = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
async function get(path) {
  const response = await fetch(`${base}${path}`, {headers: {Authorization: `Bearer ${token}`, Accept: 'application/json'}, redirect: 'error'});
  const text = await response.text();
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${text.slice(0, 200)}`);
  return {data: JSON.parse(text), bytes: Buffer.byteLength(text)};
}
const responses = {
  coordinate: await get(`/coordinate?role=${encodeURIComponent(role)}`),
  completeness: await get(`/completeness?role=${encodeURIComponent(role)}`),
  sources: await get(`/source-freshness?role=${encodeURIComponent(role)}`),
  investigate: await get(`/investigate?role=${encodeURIComponent(role)}`),
  board: await get('/hydration/board'),
  releaseReadiness: await get('/release-readiness'),
  releases: await get('/releases'),
};
const surfaces = {
  coordinate: responses.coordinate.data.operationalState,
  completeness: responses.completeness.data.operationalState,
  investigate: responses.investigate.data.operationalState,
  board: responses.board.data.operationalState,
  releaseReadiness: responses.releaseReadiness.data.operationalState,
  releases: responses.releases.data.operationalState,
};
const checks = [];
function check(name, condition, detail = null) { checks.push({name, ok: Boolean(condition), detail}); }
const fields = ['activeCandidate', 'work', 'release', 'packages', 'recordedOwnerApproval', 'verification', 'completionEvidenceReconciliation', 'workCountReconciliation'];
for (const [surface, state] of Object.entries(surfaces)) {
  check(`${surface}: canonical operationalState present`, Boolean(state), state ? null : 'missing');
  if (!state) continue;
  check(`${surface}: revision matches`, state.revision === responses.sources.data.localSnapshotRevision || state.revision === surfaces.coordinate.revision, {surface: state.revision, sources: responses.sources.data.localSnapshotRevision});
  for (const field of fields) {
    check(`${surface}: ${field} agrees with coordinate`, eq(state[field], surfaces.coordinate[field]), eq(state[field], surfaces.coordinate[field]) ? null : {surface: state[field], coordinate: surfaces.coordinate[field]});
  }
}
const sourceState = responses.sources.data.operationalState?.sources;
check('sources: canonical freshness state agrees with coordinate', eq(sourceState, surfaces.coordinate.sources), {sources: sourceState, coordinate: surfaces.coordinate.sources});
check('coordinate baseline equals canonical active candidate', eq({
  revision: responses.coordinate.data.baseline?.currentCandidate?.revision,
  tree: responses.coordinate.data.baseline?.currentCandidate?.tree,
  branch: responses.coordinate.data.baseline?.currentCandidate?.branch,
  exactCandidateVerification: responses.coordinate.data.baseline?.currentCandidate?.verification,
  publicReleaseReady: responses.coordinate.data.baseline?.currentCandidate?.publicReleaseReady,
  publicReleaseBlockedReason: responses.coordinate.data.baseline?.currentCandidate?.publicReleaseBlockedReason,
  confirmedBlockingDefect: responses.coordinate.data.baseline?.currentCandidate?.confirmedBlockingDefect,
  packagedPrivately: responses.coordinate.data.baseline?.currentCandidate?.packagedPrivately,
  sourceUrl: responses.coordinate.data.baseline?.currentCandidate?.sourceUrl,
}, surfaces.coordinate.activeCandidate));
check('Observed Board counts agree with canonical work/release state',
  responses.board.data.counts?.unfinishedWorkPackages === surfaces.coordinate.work?.unfinished
  && responses.board.data.counts?.inProgressWorkPackages === surfaces.coordinate.work?.inProgress
  && responses.board.data.counts?.completedWorkPackages === surfaces.coordinate.work?.completed
  && responses.board.data.counts?.primaryOpenReleaseBlockers === surfaces.coordinate.release?.primaryOpenBlockers
  && responses.board.data.counts?.independentProductBlockers === surfaces.coordinate.release?.independentProductBlockers,
  {boardCounts: responses.board.data.counts, canonicalWork: surfaces.coordinate.work, canonicalRelease: surfaces.coordinate.release});
check('release dashboard publicReleaseReady false and candidate matches',
  responses.releaseReadiness.data.rizzdawDesktop?.publicReleaseReady === false
  && responses.releaseReadiness.data.rizzdawDesktop?.candidate?.revision === surfaces.coordinate.activeCandidate?.revision
  && responses.releaseReadiness.data.rizzdawDesktop?.candidate?.tree === surfaces.coordinate.activeCandidate?.tree,
  {desktopCandidate: responses.releaseReadiness.data.rizzdawDesktop?.candidate, canonical: surfaces.coordinate.activeCandidate});
check('no surface claims public release ready', !responses.coordinate.data.baseline?.currentCandidate?.publicReleaseReady
  && responses.board.data.operationalState?.release?.publicReleaseReady === false
  && responses.releaseReadiness.data.rizzdawDesktop?.publicReleaseReady === false
  && responses.releases.data.operationalState?.release?.publicReleaseReady === false);
const report = {
  generatedAt: new Date().toISOString(), origin, projectId, role,
  ok: checks.every(item => item.ok), checks,
  payloadBytes: Object.fromEntries(Object.entries(responses).map(([key, value]) => [key, value.bytes])),
  totalPayloadBytes: Object.values(responses).reduce((sum, value) => sum + value.bytes, 0),
  canonical: surfaces.coordinate,
  sourceFreshness: {status: responses.sources.data.status, revision: responses.sources.data.localSnapshotRevision, requiredUnprocessed: responses.sources.data.requiredUnprocessedEvidenceCount, optionalUnprocessed: responses.sources.data.optionalUnprocessedEvidenceCount},
};
const output = process.env.RIZZFORGE_CONSISTENCY_OUTPUT || '/tmp/rizzforge-state-consistency.json';
writeFileSync(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ok: report.ok, checks: checks.length, failed: checks.filter(c => !c.ok), totalPayloadBytes: report.totalPayloadBytes, output}));
process.exitCode = report.ok ? 0 : 1;
