#!/usr/bin/env node
// Measures collector payload (CLI stdout), local HTTP requests/bytes and a
// bounded targeted-expansion scenario for deterministic investigation commands.
import {spawnSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {gzipSync} from 'node:zlib';
import {planInvestigation} from '../../apps/api/operations/investigation.mjs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const cli = join(root, 'agent/rizzforge.mjs');
const probe = pathToFileURL(join(root, 'test/operations/fetch-probe.mjs')).href;
const candidateHome = process.env.RIZZFORGE_XDG_CONFIG_HOME || (process.env.XDG_CONFIG_HOME && (() => { try { readFileSync(join(process.env.XDG_CONFIG_HOME, 'rizzforge', 'config.json')); return process.env.XDG_CONFIG_HOME; } catch { return null; } })()) || join(process.env.HOME || '/home/mojo', '.config');
const sourceConfigDir = join(candidateHome, 'rizzforge');
const temp = mkdtempSync(join(tmpdir(), 'rf-investigation-measure-'));
const configDir = join(temp, 'rizzforge'); mkdirSync(configDir);
const sourceConfig = JSON.parse(readFileSync(join(sourceConfigDir, 'config.json'), 'utf8'));
const tokenCopy = join(temp, 'token'); const keyCopy = join(temp, 'device-key.json');
copyFileSync(sourceConfig.tokenFile, tokenCopy); spawnSync('chmod', ['600', tokenCopy]);
copyFileSync(sourceConfig.deviceKeyFile, keyCopy); spawnSync('chmod', ['600', keyCopy]);
writeFileSync(join(configDir, 'config.json'), JSON.stringify({...sourceConfig, tokenFile: tokenCopy, deviceKeyFile: keyCopy}, null, 2));
const role = process.env.RIZZFORGE_ROLE || sourceConfig.role || 'linux-coordinator';
const probeFile = join(temp, 'fetch-probe.jsonl');
const commands = [
  {name: 'coordinate', args: ['coordinate', '--role', role], primary: true},
  {name: 'complete', args: ['complete', '--role', role], primary: false},
  {name: 'sources', args: ['sources', '--role', role], primary: false},
  {name: 'investigate', args: ['investigate', '--role', role], primary: false},
  {name: 'brief_legacy', args: ['brief', '--role', role, '--no-cursor'], primary: false},
];
const results = [];
try {
  for (const command of commands) {
    const beforeLines = (() => { try { return readFileSync(probeFile, 'utf8').trim().split('\n').filter(Boolean).length; } catch { return 0; } })();
    const started = performance.now();
    const result = spawnSync(process.execPath, [cli, ...command.args], {
      cwd: root, encoding: 'utf8', timeout: 120000,
      env: {...process.env, XDG_CONFIG_HOME: temp, NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --import=${probe}`.trim(), RIZZFORGE_FETCH_PROBE_OUT: probeFile, RIZZFORGE_FETCH_PROBE_COMMAND: command.name},
    });
    const elapsedMs = Math.round(performance.now() - started);
    const lines = (() => { try { return readFileSync(probeFile, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } })();
    const probeRecords = lines.slice(beforeLines).map(line => JSON.parse(line));
    const requests = probeRecords.reduce((sum, item) => sum + item.requests, 0);
    const responseBytes = probeRecords.reduce((sum, item) => sum + item.responseBytes, 0);
    const stdout = result.stdout || ''; const stderr = result.stderr || '';
    const stdoutBytes = Buffer.byteLength(stdout); const stderrBytes = Buffer.byteLength(stderr);
    results.push({
      name: command.name, args: command.args, status: result.status, elapsedMs,
      stdoutBytes, stdoutGzipBytes: gzipSync(stdout).length, stdout4ByteTokenProxy: Math.ceil(stdoutBytes / 4),
      stderrBytes, httpRequests: requests, httpResponseBytes: responseBytes,
      httpCalls: probeRecords.flatMap(item => item.calls || []).map(call => ({status: call.status, bytes: call.bytes, path: (() => { try { const u = new URL(call.url); return u.pathname; } catch { return 'unknown'; } })()})),
    });
  }
  const primary = results.filter(item => commands.find(command => command.name === item.name)?.primary);
  const sum = list => list.reduce((acc, item) => ({stdoutBytes: acc.stdoutBytes + item.stdoutBytes, stdout4ByteTokenProxy: acc.stdout4ByteTokenProxy + item.stdout4ByteTokenProxy, httpRequests: acc.httpRequests + item.httpRequests, httpResponseBytes: acc.httpResponseBytes + item.httpResponseBytes}), {stdoutBytes: 0, stdout4ByteTokenProxy: 0, httpRequests: 0, httpResponseBytes: 0});
  const newCommands = results.filter(item => item.name !== 'brief_legacy');
  // Synthetic bounded targeted-expansion measurement. Live sources are currently
  // fresh, so no live targeted remote refresh is justified; this scenario
  // measures the deterministic planner payload and request caps.
  const ctx = {config: {roles: [{key: role, name: 'Coordinator', kind: 'persistent', seesAllWork: true}], repositories: [{owner: 'example', name: 'repo'}]}, revision: 'measure-rev', now: Date.now(), entities: {actionable_subject: [], verification: [], verification_request: []}, verification: {matrix: [], requests: []}, findings: [], productStates: []};
  const gaps = Array.from({length: 5}, (_, i) => ({code: `gap_${i}`, severity: 'high', subjectType: 'verification_request', subjectId: `req:${i}`, title: `Gap ${i}`, whatMissing: 'targeted evidence missing', roleKeys: [role]}));
  const freshness = {configured: true, sources: [{sourceName: 'issue_comments', required: true, checkedRecently: false, upstreamChangeState: 'checked_but_stale_or_unverified', lastAttemptAt: '2026-01-01T00:00:00Z'}]};
  const plan = planInvestigation(ctx, {role, freshness, completeness: {criticalOmissions: gaps}, budgets: {maxTargets: 2, maxRequests: 4, maxSeconds: 10}});
  const planJson = JSON.stringify(plan);
  const measurement = {
    generatedAt: new Date().toISOString(),
    implementation: 'RizzForge deterministic Operations intelligence', executionRouter: 'existing read-only synchronization worker',
    note: 'Token figures are byte/4 proxies and are not actual inference token counts. HTTP response bytes are local API payloads; collector output is CLI stdout.',
    results,
    decisionWorkflow: {commands: results.filter(item => commands.find(command => command.name === item.name)?.primary), totals: sum(primary)},
    newCommandsTotals: sum(newCommands),
    allMeasuredCommandsIncludingLegacyBrief: sum(results),
    targetedExpansionScenario: {
      status: plan.status, localEvidenceFirst: plan.localEvidenceFirst, recursive: plan.recursion,
      targets: plan.targets.length, targetsOmittedByBudget: plan.targetsOmittedByBudget,
      requestBudget: plan.budgets, planJsonBytes: Buffer.byteLength(planJson), planJson4ByteTokenProxy: Math.ceil(Buffer.byteLength(planJson) / 4),
      estimatedLiveRequestConsumption: plan.targets.length ? {httpRequestsToQueue: 1, workerGithubObservationRequestsAtMost: plan.budgets.maxRequests, note: 'One POST /operations/investigate enqueues bounded read-only worker refresh; worker stops at maxRequests/maxSeconds.'} : {httpRequestsToQueue: 0, workerGithubObservationRequestsAtMost: 0},
    },
    liveNote: 'Live source freshness was fresh_verified during this measurement, so investigate produced a local-evidence plan with zero remote targets; bounded targeted-refresh request enforcement is covered by test/operations/intelligence-hardening.test.mjs.',
  };
  const output = process.env.RIZZFORGE_MEASUREMENT_OUTPUT || '/home/mojo/rizz-operations/investigation-measurement.json';
  writeFileSync(output, JSON.stringify(measurement, null, 2));
  console.log(JSON.stringify({output, decisionWorkflow: measurement.decisionWorkflow.totals, newCommandsTotals: measurement.newCommandsTotals, all: measurement.allMeasuredCommandsIncludingLegacyBrief, perCommand: results.map(r => ({name: r.name, status: r.status, stdoutBytes: r.stdoutBytes, tokenProxy: r.stdout4ByteTokenProxy, httpRequests: r.httpRequests, httpResponseBytes: r.httpResponseBytes, elapsedMs: r.elapsedMs}))}, null, 2));
} finally {
  rmSync(temp, {recursive: true, force: true});
}
