#!/usr/bin/env node
// Isolated synthetic transport/compact projection benchmark. Does not touch the
// frozen evaluation deployment, database, credentials or live managed state.
import {gzipSync} from 'node:zlib';
import {writeFileSync} from 'node:fs';
import {compactCompleteness, compactSources, compactInvestigation, compactBriefing} from '../../apps/api/operations/http.mjs';

const bytes = value => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value));
const timed = fn => { const start = process.hrtime.bigint(); const value = fn(); return {value, ms: Number(process.hrtime.bigint() - start) / 1e6}; };
const encoded = (value) => { const json = JSON.stringify(value); const gz = gzipSync(Buffer.from(json)); return {decodedBytes: Buffer.byteLength(json), gzipBytes: gz.length, encodeMs: null}; };

function synthetic(scale) {
  const n = scale;
  const packages = Array.from({length: 40 * n}, (_, i) => ({id: `pkg-${i}`, name: `artifact-${i}.tar.gz`, sha256: (i.toString(16).padStart(64, 'a')).slice(-64), identityResolution: 'exact_digest_and_filename', failedScopes: i % 3 === 0 ? ['archive-integrity'] : [], requiredFacts: Array.from({length: 8}, (_, k) => ({key: `fact-${k}`, detail: `evidence detail ${i}-${k} `.repeat(8), evidence: [{url: `https://example.invalid/evidence/${i}/${k}`, excerpt: 'x'.repeat(80)}]})), sourceEvidence: Array.from({length: 8}, (_, k) => ({url: `https://example.invalid/src/${i}/${k}`, excerpt: 'y'.repeat(100)})), testOutcomes: [{passed: 13, failed: 1, skipped: 0}]}));
  const workPackages = Array.from({length: 100 * n}, (_, i) => ({id: `work-${i}`, title: `Work package ${i}`, state: 'accepted', requiredFacts: Array.from({length: 4}, (_, k) => ({key: `w-${k}`, detail: 'z'.repeat(120)})), completionEvidence: {links: [{url: `https://example.invalid/work/${i}`}]}}));
  const critical = Array.from({length: 5 * n}, (_, i) => ({code: 'missing_evidence', severity: i === 0 ? 'critical' : 'high', subjectType: 'package', subjectId: `pkg-${i}`, title: `Critical gap ${i}`, whatMissing: 'exact receiver hash verification receipt missing', sourceUrl: `https://example.invalid/comment/${i}`}));
  const completeness = {configured: true, revision: 'rev-' + scale, generatedAt: '2026-12-18T14:00:00Z', role: 'coordinator', overall: {status: 'incomplete', safeToUse: false, criticalOmissionsCount: critical.length, criticalOmissionsTotal: critical.length}, counts: {packages: packages.length, workPackages: workPackages.length, criticalOmissions: critical.length}, criticalOmissions: critical, sourceGaps: [{source: 'issue_comments', status: 'ok'}], completionEvidenceReconciliation: {acceptedWorkPackages: workPackages.length}, packages, workPackages, candidates: [], verificationRequests: Array.from({length: 10 * n}, (_, i) => ({id: `req-${i}`, title: `Verify ${i}`, detail: 'd'.repeat(200)})), handoffs: [], decisions: [], operationalState: {packages: packages.map(p => ({id: p.id, detail: 's'.repeat(300)})), work: {items: workPackages}}};
  const sources = {status: 'fresh_verified', localSnapshotRevision: 'rev', unprocessedEvidenceCount: 0, pendingReconciliation: false, distinctions: {upstreamCheckedRecently: true}, sources: Array.from({length: 12}, (_, i) => ({sourceName: `source-${i}`, sourceType: `source-${i}`, required: i < 8, status: 'ok', checkedRecently: true, lastAttemptAt: '2026-12-18T14:00:00Z', pendingCoverage: 0, upstreamChangeState: 'checked_recently_changed', detail: 'r'.repeat(500)}))};
  const plan = {schemaVersion: 1, generatedAt: '2026-12-18T14:00:00Z', revision: 'rev', role: 'coordinator', status: 'targeted_inspection_planned', localEvidenceFirst: true, recursion: false, depth: 1, budgets: {maxTargets: 4, maxRequests: 8, maxSeconds: 15}, steps: [], localEvidence: Array.from({length: 200 * n}, (_, i) => ({kind: 'actionable_subject', id: `ev-${i}`, title: `Evidence ${i}`, summary: 'e'.repeat(300), sourceUrl: `https://example.invalid/ev/${i}`})), localEvidenceTotal: 200 * n, targets: Array.from({length: 4}, (_, i) => ({kind: 'targeted_evidence_inspection', sourceKey: 'issue_comments', commentId: String(700000 + i), reason: 'missing receipt or verification evidence', expectedInformation: 'exact digest, scope, result and provenance', requestBudget: 1, readOnly: true})), targetCount: 4, limitations: [], uncertainties: ['bounded read-only'], overflow: {}};
  const briefingOmissions = Array.from({length: Math.min(80, 5 * n)}, (_, i) => ({code: 'missing_evidence', severity: i === 0 ? 'critical' : 'high', subjectType: 'package', subjectId: `pkg-${i}`, title: `Critical obligation ${i} for artifact-${i}.tar.gz`, whatMissing: 'exact receiver hash verification receipt missing', sourceUrl: `https://example.invalid/comment/${i}`}));
  const briefingLines = ['# Coordinator briefing', '', ...(briefingOmissions.map(g => `- [${g.severity}] ${g.title}: ${g.whatMissing} (${g.sourceUrl})`)), '', ...(critical.length > briefingOmissions.length ? [`- … ${critical.length - briefingOmissions.length} more critical obligations; continuation required`] : [])];
  const briefingMarkdown = briefingLines.join('\n').slice(0, 10000);
  const brief = {schemaVersion: 1, generatedAt: '2026-12-18T14:00:00Z', revision: 'rev', role: 'coordinator', roleName: 'Coordinator', markdown: briefingMarkdown, budget: {estimatedTokens: 2000, maxChars: 10000}, changes: {cursor: 'c1'}, criticalOmissions: briefingOmissions, criticalOmissionsTotal: critical.length, overflow: {criticalOmissions: {truncated: briefingOmissions.length < critical.length, returned: briefingOmissions.length, total: critical.length, continuation: briefingOmissions.length < critical.length ? '/operations/completeness?role=coordinator&section=criticalOmissions&offset=80&limit=40' : null}}, completeness, packages, coordination: {huge: 'b'.repeat(50000)}};
  return {completeness, sources, investigation: {queued: false, plan}, brief};
}

const rows = [];
for (const scale of [1, 5, 10]) {
  const data = synthetic(scale);
  const measure = (name, full, compact) => {
    const fullJson = timed(() => JSON.stringify(full));
    const fullGzip = gzipSync(Buffer.from(fullJson.value));
    const compactJson = timed(() => JSON.stringify(compact));
    const compactGzip = gzipSync(Buffer.from(compactJson.value));
    const parseFull = timed(() => JSON.parse(fullJson.value));
    const parseCompact = timed(() => JSON.parse(compactJson.value));
    // Unchanged conditional response (304) carries only representative headers; no body.
    const unchanged304Bytes = 300;
    rows.push({scale: `${scale}x`, projection: name, fullDecodedBytes: Buffer.byteLength(fullJson.value), fullGzipBytes: fullGzip.length, compactDecodedBytes: Buffer.byteLength(compactJson.value), compactGzipBytes: compactGzip.length, decodedReductionPct: Number((100 * (1 - Buffer.byteLength(compactJson.value) / Buffer.byteLength(fullJson.value))).toFixed(2)), unchanged304Bytes, changedCompactGzipBytes: compactGzip.length, coldSerializeMs: Number(fullJson.ms.toFixed(2)), compactSerializeMs: Number(compactJson.ms.toFixed(2)), warmParseMs: Number(parseCompact.ms.toFixed(2)), fullParseMs: Number(parseFull.ms.toFixed(2))});
  };
  measure('completeness', data.completeness, compactCompleteness(data.completeness));
  measure('sources', data.sources, compactSources(data.sources));
  measure('investigation', data.investigation, compactInvestigation(data.investigation));
  measure('briefing', data.brief, compactBriefing(data.brief));
}
const out = {generatedAt: new Date().toISOString(), isolated: true, note: 'Synthetic transport/serialization benchmark; evaluation deployment and database untouched. Full payload simulates v2.4 responses; compact projections are v2.5 development candidates. 304 bytes represent headers only; actual network/gzip proxy overhead varies.', rows};
writeFileSync(process.env.V25_TRANSFER_BENCHMARK_OUTPUT || '/tmp/v25-transfer-benchmark.json', JSON.stringify(out, null, 2) + '\n');
for (const r of rows.filter(r => r.scale === '1x')) console.log(`${r.projection}: decoded ${r.fullDecodedBytes}→${r.compactDecodedBytes} bytes (${r.decodedReductionPct}% reduction), gzip ${r.fullGzipBytes}→${r.compactGzipBytes}, serialize ${r.coldSerializeMs}→${r.compactSerializeMs}ms`);
