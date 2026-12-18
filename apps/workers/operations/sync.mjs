#!/usr/bin/env node
// Read-only GitHub operations synchronization worker.
// This process receives only the GET-only observation client. It cannot merge,
// comment, push branches, dispatch work or alter RizzDAW repository state.

import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { createGitHubReadClient } from '../../api/operations/github-read.mjs';
import { validateConfig, repositoryList } from '../../api/operations/config.mjs';
import {
  finishSyncRun, getSyncStates, listSyncRequests, loadConfig, loadEvidence, markSyncRequestProcessed,
  resolveProject, saveProjectConfig, setSyncState, startSyncRun, updateRepositoryStatus, withOpsScope,
} from '../../api/operations/store.mjs';
import { syncRepository } from '../../api/operations/sync.mjs';
import { extractModel } from '../../api/operations/extract.mjs';
import { reconcile } from '../../api/operations/drift.mjs';
import { listIdentityCorrections, loadFindings, persistModel } from '../../api/operations/persist.mjs';
import { materializeHydration } from '../../api/operations/hydration-store.mjs';

function log(event, fields = {}) {
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), component: 'operations-sync', event, ...fields })}\n`);
}

export async function ensureConfig(pool, project, config) {
  const validated = validateConfig(config);
  await withOpsScope(pool, { workspaceId: project.workspaceId, projectId: project.projectId }, async (client) => {
    await saveProjectConfig(client, { workspaceId: project.workspaceId, projectId: project.projectId }, validated);
  });
  return validated;
}

export async function reconcileRepository(client, w, p, config, repoId, { now = Date.now() } = {}) {
  const evidence = await loadEvidence(client, w, p, repoId, config);
  if (!evidence) return { status: 'not_configured' };
  const corrections = await listIdentityCorrections(client, w, p);
  const model = extractModel(config, evidence, { corrections, now });
  const previous = await loadFindings(client, w, p);
  const result = reconcile(config, model, { now, sources: evidence.sources, previousFindings: previous });
  const persisted = await persistModel(client, w, p, repoId, model, result.findings, result.events);
  let hydration = null;
  try {
    if (persisted.changed || !persisted.unchanged) hydration = await materializeHydration(client, w, p, {now});
  } catch (error) {
    hydration = {error: error.code || 'hydration_failed'};
  }
  return {
    status: 'reconciled', entities: persisted.entities, events: persisted.events,
    findings: result.findings.length, openFindings: result.findings.filter((finding) => finding.state === 'open').length,
    visibilityHealthy: result.sourceEvaluation.visibilityHealthy,
    detectionErrors: result.detectionErrors, hydration,
  };
}

export function boundedGitHub(base, {maxRequests = 8, maxSeconds = 15} = {}) {
  const startRequests = base.requestCount();
  const deadline = Date.now() + Math.max(1, Number(maxSeconds) || 15) * 1000;
  const guard = () => {
    if (base.requestCount() - startRequests >= Math.max(1, Number(maxRequests) || 8)) {
      const error = new Error('targeted request budget exhausted'); error.code = 'targeted_budget_exhausted'; throw error;
    }
    if (Date.now() >= deadline) {
      const error = new Error('targeted time budget exhausted'); error.code = 'targeted_time_budget_exhausted'; throw error;
    }
  };
  return {
    ...base,
    getJson: (...args) => { guard(); return base.getJson(...args); },
    getPaginated: (...args) => { guard(); return base.getPaginated(...args); },
    requestCount: () => base.requestCount(),
    stats: () => base.stats(),
  };
}

export async function runOperationsCycle({ pool, project, config, github, mode = null, trigger = 'worker', now = Date.now() }) {
  const client = await pool.connect();
  let locked = false;
  try {
    await client.query("SELECT set_config('rf.workspace',$1,false), set_config('rf.project',$2,false)", [project.workspaceId, project.projectId]);
    const lock = await client.query('SELECT pg_try_advisory_lock(1938483827, hashtext($1)) AS locked', [project.projectId]);
    locked = lock.rows[0]?.locked === true;
    if (!locked) return { status: 'skipped', reason: 'another_sync_worker_active' };
    const pendingRequests = await listSyncRequests(client, project.workspaceId, project.projectId, 20);
    const results = [];
    for (const repo of repositoryList(config)) {
      const repoRow = (await client.query('SELECT id, last_full_sync_at, metadata FROM ops_repositories WHERE w=$1 AND p=$2 AND id=$3',
        [project.workspaceId, project.projectId, repo.id])).rows[0] || null;
      if (!repoRow) {
        await withOpsScope(pool, { workspaceId: project.workspaceId, projectId: project.projectId }, async (c) => saveProjectConfig(c, { workspaceId: project.workspaceId, projectId: project.projectId }, config));
      }
      const lastFull = repoRow?.last_full_sync_at ? Date.parse(repoRow.last_full_sync_at) : null;
      const fullDue = !lastFull || (now - lastFull) > (config.fullReconcileHours || 6) * 3600_000;
      const request = pendingRequests.find(row => (!row.repo_id || row.repo_id === repo.id)) || null;
      const targetedSourceKeys = request && Array.isArray(request.source_keys) ? request.source_keys.slice(0, 4) : [];
      const targeted = targetedSourceKeys.length > 0;
      const repoMode = (request?.mode === 'full' ? 'full' : null) || mode || (fullDue ? 'full' : 'incremental');
      const repoConfig = (config.repositories || []).find((item) => `${item.owner}/${item.name}` === repo.id) || config.repositories[0];
      const requestBudget = request?.budget && typeof request.budget === 'object' ? request.budget : {};
      const cycleGithub = targeted ? boundedGitHub(github, {maxRequests: requestBudget.maxRequests, maxSeconds: requestBudget.maxSeconds}) : github;
      const syncResult = await syncRepository({
        client, workspaceId: project.workspaceId, projectId: project.projectId,
        repo: { ...repo, owner: repo.owner, name: repo.name, htmlUrl: repo.htmlUrl, defaultBranch: repo.defaultBranch },
        repoConfig, config, github: cycleGithub, mode: repoMode, trigger, now, targetedSourceKeys,
      });
      let reconcileResult = null;
      try {
        if (syncResult.status === 'ok' && syncResult.rawChanged === false && repoMode !== 'full' && !targeted) {
          reconcileResult = { status: 'unchanged', skippedReconstruction: true };
        } else {
          await client.query('BEGIN');
          reconcileResult = await reconcileRepository(client, project.workspaceId, project.projectId, config, repo.id, { now });
          await client.query('COMMIT');
        }
      } catch (error) {
        await client.query('ROLLBACK');
        reconcileResult = { status: 'error', error: error.code || 'reconcile_error' };
      }
      results.push({ repoId: repo.id, sync: syncResult, reconcile: reconcileResult });
    }
    for (const request of pendingRequests) await markSyncRequestProcessed(client, project.workspaceId, project.projectId, request.id);
    return { status: 'ok', results, processedSyncRequests: pendingRequests.length };
  } finally {
    if (locked) { try { await client.query('SELECT pg_advisory_unlock(1938483827, hashtext($1))', [project.projectId]); } catch { /* ignore */ } }
    try { await client.query("SELECT set_config('rf.workspace','',false), set_config('rf.project','',false)"); } catch { /* ignore */ }
    client.release();
  }
}

function parseArgs(argv) {
  const args = { intervalMs: null, once: false, full: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--once') args.once = true;
    else if (flag === '--full') args.full = true;
    else if (flag === '--help' || flag === '-h') args.help = true;
    else if (['--config', '--project', '--token-file', '--database-url', '--interval-ms'].includes(flag)) {
      const value = argv[++i];
      if (!value) throw new Error(`missing value for ${flag}`);
      args[flag.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value;
    } else throw new Error(`unknown argument ${flag}`);
  }
  return args;
}

export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log('Usage: node apps/workers/operations/sync.mjs [--config FILE] [--project ID] [--once] [--full] [--interval-ms MS] [--token-file FILE] [--database-url URL]');
    return 0;
  }
  const databaseUrl = args.databaseUrl || process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL or --database-url is required');
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 6, connectionTimeoutMillis: 5000 });
  pool.on('error', () => log('database_connection_lost'));
  let project;
  for (;;) {
    try {
      project = await resolveProject(pool, { projectId: args.project || process.env.RIZZFORGE_PROJECT_ID || undefined, projectName: process.env.RIZZFORGE_PROJECT_NAME || undefined });
      break;
    } catch (error) {
      if (args.once || error.code !== 'no_project_configured') throw error;
      log('waiting_for_owner_setup');
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  }
  let config = null;
  const configPath = args.config || process.env.RIZZFORGE_OPERATIONS_CONFIG;
  if (configPath) {
    const raw = JSON.parse(await readFile(configPath, 'utf8'));
    config = await ensureConfig(pool, project, raw);
  } else {
    const loaded = await withOpsScope(pool, { workspaceId: project.workspaceId, projectId: project.projectId }, async (client) => loadConfig(client, project.workspaceId, project.projectId));
    if (!loaded) throw new Error('no operations config in database; pass --config FILE');
    config = validateConfig(loaded);
  }
  const tokenFile = args.tokenFile || process.env.GITHUB_READ_TOKEN_FILE || undefined;
  let github;
  try {
    github = await createGitHubReadClient({ tokenFile, env: process.env });
  } catch (error) {
    log('github_read_client_unavailable', { code: error.code || 'config_error' });
    throw error;
  }
  log('worker_started', {
    projectId: project.projectId, repositories: config.repositories.map((repo) => `${repo.owner}/${repo.name}`),
    readOnly: true, authenticated: github.hasToken, mode: args.once ? 'once' : 'loop',
  });
  const intervalMs = Number(args.intervalMs || process.env.RIZZFORGE_OPERATIONS_INTERVAL_MS || (config.pollIntervalSeconds || 120) * 1000);
  let stopping = false;
  const stop = () => { stopping = true; };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  let nextPoll = 0;
  try {
    while (!stopping) {
      const now = Date.now();
      let pending = 0;
      try {
        pending = await withOpsScope(pool, { workspaceId: project.workspaceId, projectId: project.projectId }, async (client) => {
          const rows = await listSyncRequests(client, project.workspaceId, project.projectId, 5);
          return rows.length;
        });
      } catch { pending = 0; }
      if (now >= nextPoll || pending > 0 || args.once) {
        try {
          const result = await runOperationsCycle({
            pool, project, config, github, mode: args.full ? 'full' : null, trigger: pending > 0 ? 'manual_request' : 'poll', now,
          });
          log('cycle_finished', {
            status: result.status, processedSyncRequests: result.processedSyncRequests || 0,
            repos: (result.results || []).map((item) => ({
              repoId: item.repoId, syncStatus: item.sync.status, sources: item.sync.sources,
              requestCount: item.sync.requestCount, reconcile: item.reconcile,
            })),
          });
          nextPoll = Date.now() + intervalMs;
        } catch (error) {
          log('cycle_failed', { code: error.code || 'cycle_error' });
          nextPoll = Date.now() + Math.max(5000, intervalMs);
        }
        if (args.once) break;
      }
      if (stopping) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(5000, Math.max(250, nextPoll - Date.now()))));
    }
    log('worker_stopped');
    return 0;
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(JSON.stringify({ at: new Date().toISOString(), component: 'operations-sync', event: 'fatal', code: error.code || 'worker_error' }));
    process.exitCode = 1;
  });
}
