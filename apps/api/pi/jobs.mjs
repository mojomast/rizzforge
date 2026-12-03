import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { schemas } from '../../../packages/contracts/index.mjs';
import { exact, isId, isRevision, makeProposal, PlannerError } from '../../planner/domain.mjs';
import { fail, scope, transaction } from '../store.mjs';
import { hash, one, tokenFormat } from '../identity/common.mjs';
import { readPiSettings } from './settings.mjs';
import { runTestWorker } from './test-client.mjs';

const RESERVATION = 1024, TURN_LIMIT = 2, TURN_TOKENS = 512;
const WORKSPACE_QUEUE = 4, GLOBAL_QUEUE = 64, QUEUE_MS = 30_000, RUN_MS = 8_000;
const leaderLock = 78343277, admissionLock = 78343278;
const enabled = () => process.env.RIZZFORGE_PI_WORKER === 'socket';
const open = row => row && (row.state === 'queued' || row.state === 'running');
const keyOf = ({ w, p, id }) => [w, p, id];
const jobKey = 'w=$1 AND p=$2 AND id=$3';
const jobColumns = 'id,revision,state,reason,config_revision,profile_id,profile_revision,credential_version,provider_id,model_id,selected,proposal_id,accounting';
const whereLive = 'deadline>clock_timestamp()';
const findJob = (client, key, lock = false) => one(client,
  `SELECT *,${whereLive} AS live FROM rf_pi_test_job WHERE ${jobKey}${lock ? ' FOR UPDATE' : ''}`, key);
const candidates = async (client) => (await client.query('SELECT * FROM rf_pi_test_candidates()')).rows;

export async function initPiJobs(migrations) {
  await transaction(migrations, async c => {
    await c.query('SELECT pg_advisory_xact_lock(78343276)');
    // Resolve the installation schema from the migration connection, not an
    // HTTP input. Pin the privileged locator read even for schema-isolated DBs.
    const {rows:[{schema}]}=await c.query('SELECT quote_ident(current_schema()) AS schema');
    if (!schema) throw Error('No Pi migration schema');
    const ddl=await readFile(new URL('./jobs.sql', import.meta.url), 'utf8');
    await c.query(ddl.replace('public.rf_pi_test_locator',()=>`${schema}.rf_pi_test_locator`));
    if (process.env.MIGRATION_DATABASE_URL) await c.query(`
      GRANT SELECT,INSERT,UPDATE ON rf_pi_test_wallet,rf_pi_test_job TO rizzforge;
      GRANT SELECT,INSERT,UPDATE,DELETE ON rf_pi_test_locator TO rizzforge;
      GRANT EXECUTE ON FUNCTION rf_pi_test_candidates() TO rizzforge`);
  });
}

function profileOf(settings, expected, bound) {
  const profile = settings.profiles.find(p => p.id === settings.activeProfileId);
  if (settings.revision !== expected || (bound && (settings.mode !== 'test' || !profile ||
      bound.profile_id !== profile.id || Number(bound.profile_revision) !== profile.revision ||
      Number(bound.credential_version) !== profile.credentialVersion || bound.provider_id !== profile.providerId ||
      bound.model_id !== profile.modelId))) fail(409, 'pi_config_changed');
  if (settings.mode !== 'test' || !profile) fail(409, 'pi_live_not_approved');
  if (!settings.catalog.some(p => p.providerId === profile.providerId && p.modelIds.includes(profile.modelId))) {
    fail(422, 'pi_model_unavailable');
  }
  if (profile.credentialState === 'missing' || profile.checkState === 'missing') fail(503, 'pi_credential_unavailable');
  if (!['none', 'stored'].includes(profile.credentialState)) {
    fail(409, 'pi_live_not_approved');
  }
  return profile;
}

function selectionOf(state, selected, w, p) {
  const counts = { requirement: 0, acceptance: 0, note: 0 };
  const artifacts = state.artifacts ?? {};
  const clip = (value, size) => typeof value === 'string' ? value.slice(0, size).toWellFormed() : '';
  const projection = selected.map(({ id, revision }) => {
    const artifact = Object.hasOwn(artifacts, id) && artifacts[id];
    if (!artifact || artifact.id !== id || artifact.deleted || !Object.hasOwn(counts, artifact.type)) fail(422, 'invalid_selection');
    if ((artifact.workspaceId!==undefined && artifact.workspaceId!==w) || (artifact.projectId!==undefined && artifact.projectId!==p)) fail(422,'invalid_selection');
    if (artifact.revision !== revision) fail(409, 'stale_revision');
    counts[artifact.type]++;
    return { id, revision, type: artifact.type === 'acceptance' ? 'acceptance_criterion' : artifact.type,
      title: clip(artifact.title, 120), text: clip(artifact.content?.text, 700) };
  });
  if (counts.requirement !== 1 || counts.acceptance < 1 || counts.acceptance > 8) fail(422, 'invalid_selection');
  return projection;
}

function parseCreate(body) {
  if (!exact(body, ['expectedRevision', 'selected', 'prompt']) || !isRevision(body.expectedRevision) ||
      typeof body.prompt !== 'string' || !body.prompt.trim() || !body.prompt.isWellFormed() || body.prompt.includes('\0') ||
      Buffer.byteLength(body.prompt) > 2048) fail(422, 'invalid_fields');
  const { selected } = body;
  if (!Array.isArray(selected) || selected.length < 2 || selected.length > 16 || !selected.every(x =>
    exact(x, ['id', 'revision']) && isId(x.id) && isRevision(x.revision)) || new Set(selected.map(x => x.id)).size !== selected.length) {
    fail(422, 'invalid_selection');
  }
  return body;
}

function jobView(r) {
  return { id: r.id, revision: r.revision, state: r.state, reason: r.reason,
    configRevision: Number(r.config_revision), profileId: r.profile_id, profileRevision: Number(r.profile_revision),
    credentialVersion: Number(r.credential_version), providerId: r.provider_id, modelId: r.model_id, mode: 'test',
    selected: r.selected, proposalId: r.proposal_id, accounting: r.accounting };
}

const wallet = (c, w) => one(c, 'SELECT remaining,pending FROM rf_pi_test_wallet WHERE w=$1 FOR UPDATE', [w]);

// authenticate() has already validated this request, including a unique cookie,
// and holds shares on the credential/device/actor/project in this transaction.
// Persist only the identity lookup digest; it is not a session bearer token.
function credentialHash(ctx) {
  const tokens = (ctx.req.headers.cookie ?? '').split(';').map(x => x.trim())
    .filter(x => x.startsWith('rizzforge_session=')).map(x => x.slice('rizzforge_session='.length));
  if (tokens.length !== 1 || !tokenFormat.test(tokens[0])) fail(401, 'authentication_required');
  return hash(tokens[0]);
}

const installation = (client, lock) => one(client, `SELECT owner_id,owner_generation FROM identity_installation${lock ? ' FOR SHARE' : ''}`);
function ownerDevice(client, [w, p, actor, device, sessionHash], lock) {
  return one(client, `SELECT a.authority_generation AS actor_generation,d.authority_generation AS device_generation,c.expires_at
    FROM identity_credentials c
    JOIN identity_devices d ON d.workspace_id=c.workspace_id AND d.id=c.device_id
    JOIN identity_actors a ON a.workspace_id=d.workspace_id AND a.id=d.actor_id
    JOIN identity_projects p ON p.workspace_id=a.workspace_id AND p.id=a.project_id
    WHERE a.workspace_id=$1 AND a.project_id=$2 AND a.id=$3 AND d.id=$4 AND c.token_hash=$5 AND c.kind='human'
      AND a.actor_type='human' AND a.role='owner' AND a.revoked_at IS NULL AND d.revoked_at IS NULL AND d.activated_at IS NOT NULL
      AND c.expires_at>clock_timestamp()${lock ? ' FOR SHARE OF c,d,a,p' : ''}`, [w, p, actor, device, sessionHash]);
}

async function createJob(ctx, w, p) {
  const { client, actor, state } = ctx;
  const { expectedRevision, selected, prompt } = parseCreate(ctx.body);
  const sessionHash = credentialHash(ctx);
  // Don't lock the installation here: recovery pins it *before* authenticating.
  // An installation change racing admission invalidates this generation at claim.
  const owner = await installation(client, false);
  const binding = await ownerDevice(client, [w, p, actor.actorId, actor.deviceId, sessionHash], false);
  if (!binding || owner?.owner_id !== actor.actorId) fail(403, 'owner_required');
  const profile = profileOf(await readPiSettings(ctx, { lock: true }), expectedRevision);
  selectionOf(state, selected, w, p);
  if (!enabled()) fail(503, 'pi_worker_unavailable');
  await client.query('INSERT INTO rf_pi_test_wallet(w) VALUES($1) ON CONFLICT DO NOTHING', [w]);
  const balance = await wallet(client, w);
  if (balance.pending >= WORKSPACE_QUEUE) fail(429, 'rate_limited');
  if (balance.remaining < RESERVATION) fail(429, 'pi_budget_exceeded');
  await client.query('SELECT pg_advisory_xact_lock($1)', [admissionLock]);
  if ((await candidates(client)).length === GLOBAL_QUEUE) fail(429, 'rate_limited');
  const id = randomUUID();
  const row = await one(client, `INSERT INTO rf_pi_test_job(w,p,id,actor,device,session_hash,owner_generation,actor_generation,
      device_generation,correlation_id,deadline,config_revision,profile_id,profile_revision,credential_version,provider_id,model_id,selected,prompt)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,clock_timestamp()+$11*interval '1ms',$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
  [w, p, id, actor.actorId, actor.deviceId, sessionHash, owner.owner_generation, binding.actor_generation, binding.device_generation,
    ctx.requestId, QUEUE_MS, expectedRevision, profile.id, profile.revision, profile.credentialVersion, profile.providerId, profile.modelId,
    JSON.stringify(selected), prompt]);
  await client.query('INSERT INTO rf_pi_test_locator(w,p,id) VALUES($1,$2,$3)', [w, p, id]);
  await client.query('UPDATE rf_pi_test_wallet SET remaining=remaining-$2,pending=pending+1 WHERE w=$1', [w, RESERVATION]);
  return jobView(row);
}

// Caller already owns the wallet and job locks. No progress or failure path may
// replenish a reservation after the fence has been invalidated by another writer.
async function terminal(client, row, state, reason, { proposalId = null, outputTokens } = {}) {
  const known = Number.isInteger(outputTokens);
  const accounting = known ? 'settled_test' : row.state === 'queued' ? 'released_test' : 'uncertain_test';
  const charged = known ? outputTokens : row.state === 'queued' ? 0 : RESERVATION;
  const key = keyOf(row);
  const updated = await one(client, `UPDATE rf_pi_test_job SET revision=revision+1,state=$4,reason=$5,accounting=$6,charged=$7,
      proposal_id=$8,session_hash=NULL,prompt=NULL,fence=NULL WHERE ${jobKey} RETURNING *`,
  [...key, state, reason, accounting, charged, proposalId]);
  await client.query('UPDATE rf_pi_test_wallet SET remaining=remaining+$2,pending=pending-1 WHERE w=$1', [row.w, RESERVATION - charged]);
  await client.query(`DELETE FROM rf_pi_test_locator WHERE ${jobKey}`, key);
  return updated;
}

export async function piJobs(ctx) {
  if (!['piListJobs', 'piCreateJob', 'piGetJob', 'piCancelJob'].includes(ctx.op)) return undefined;
  const { client, actor } = ctx;
  if (actor.actorType !== 'human' || actor.role !== 'owner') fail(403, 'owner_required');
  const { workspaceId: w, projectId: p } = actor;
  if (ctx.op === 'piListJobs') {
    const rows = (await client.query(`SELECT ${jobColumns} FROM rf_pi_test_job WHERE w=$1 AND p=$2 ORDER BY created_at DESC,id DESC LIMIT 20`, [w, p])).rows;
    return { items: rows.map(jobView) };
  }
  if (ctx.op === 'piCreateJob') return createJob(ctx, w, p);
  const id = ctx.params.invocationId;
  if (!isId(id)) fail(404, 'not_found');
  const key = [w, p, id];
  if (ctx.op === 'piGetJob') return jobView(await one(client, `SELECT ${jobColumns} FROM rf_pi_test_job WHERE ${jobKey}`, key) ?? fail(404, 'not_found'));
  if (!exact(ctx.body, ['expectedRevision']) || !isRevision(ctx.body.expectedRevision)) fail(422, 'invalid_fields');
  // Cancellation is deliberately independent of the current config: disabling
  // or deleting a profile must never keep an owner from fencing a running job.
  await wallet(client, w);
  const row = await findJob(client, key, true);
  if (!row) fail(404, 'not_found');
  if (row.revision !== ctx.body.expectedRevision) fail(409, 'stale_revision');
  return jobView(open(row) ? await terminal(client, row, 'canceled', 'canceled') : row);
}

const stateError = code => Object.assign(new Error(code), { code });
const stopped = () => stateError('pi_worker_unavailable');
const configErrors = new Set(['pi_config_changed', 'pi_live_not_approved', 'pi_model_unavailable',
  'pi_credential_unavailable', 'invalid_selection', 'stale_revision']);

// Read the binding without a lock only to identify the authority rows we must
// pin first. Then acquire installation/authority -> project -> config -> wallet
// -> job, reload the job, and check its fence. No lock crosses the worker IPC.
async function withJob(client, target, action, ownerSignal) {
  ownerSignal.throwIfAborted();
  const key = keyOf(target);
  const [w, p] = key;
  const ctx = { client, actor: { workspaceId: w, projectId: p }, params: { projectId: p } };
  await scope(ctx);
  const snapshot = await findJob(client, key);
  if (!open(snapshot)) return null;
  const owner = await installation(client, true);
  const binding = owner?.owner_id === snapshot.actor && owner.owner_generation === snapshot.owner_generation ?
    await ownerDevice(client, [w, p, snapshot.actor, snapshot.device, snapshot.session_hash], true) : null;
  const project = await one(client, 'SELECT value,seq FROM rf_project WHERE w=$1 AND p=$2 FOR UPDATE', [w, p]);
  ctx.state = project.value;
  ctx.actor.actorId = snapshot.actor;
  const settings = await readPiSettings(ctx, { lock: true });
  await wallet(client, w);
  const row = await findJob(client, key, true);
  if (!open(row)) return null;
  const { now } = await one(client, 'SELECT clock_timestamp() AS now');
  ownerSignal.throwIfAborted();
  let reason, selection;
  if (row.deadline <= now) reason = 'timeout';
  else if (!binding || binding.expires_at <= now || binding.actor_generation !== row.actor_generation ||
      binding.device_generation !== row.device_generation) reason = 'authority_changed';
  else {
    try {
      profileOf(settings, Number(row.config_revision), row);
      selection = selectionOf(project.value, row.selected, w, p);
    } catch (err) {
      if (!configErrors.has(err.code)) throw err;
      reason = err.code;
    }
  }
  return action({ row, selection, reason, project, now, key, expiresAt: binding?.expires_at });
}

async function stage(client, row, project, selection, candidate, now) {
  const proposalId = randomUUID();
  const { proposal } = makeProposal(proposalId, selection, candidate);
  if (proposal.changes.length !== 1 || proposal.changes[0].kind !== 'set_requirement') throw stateError('invalid_output');
  const { mode, providerId, modelId, configRevision, profileId, profileRevision, credentialVersion } = jobView(row);
  const provenance = { mode, providerId, modelId, invocationId: row.id, configRevision, profileId, profileRevision, credentialVersion };
  const [{ id, value }] = proposal.changes;
  proposal.changes = [{ type: 'set_requirement', id, value, provenance }];
  const proposals = { ...project.value.proposals, [proposalId]: proposal };
  const valueAfter = { ...project.value, proposals };
  if (Buffer.byteLength(JSON.stringify(valueAfter)) > 8_000_000) throw stateError('project_capacity');

  const sequence = BigInt(project.seq) + 1n;
  const event = { schemaVersion: 1, eventId: randomUUID(), workspaceId: row.w, projectId: row.p, sequence: String(sequence),
    type: 'artifact.updated', occurredAt: now.toISOString(), actorId: row.actor, subjectId: proposalId, subjectRevision: 1,
    correlationId: row.correlation_id };
  if (!schemas.ProjectEvent(event)) throw Error('Internal event violates contract');
  await client.query('UPDATE rf_project SET value=$3,seq=$4 WHERE w=$1 AND p=$2', [row.w, row.p, valueAfter, event.sequence]);
  await client.query('INSERT INTO rf_event VALUES($1,$2,$3,$4)', [row.w, row.p, event.sequence, event]);
  await client.query('DELETE FROM rf_event WHERE w=$1 AND p=$2 AND seq<=$3', [row.w, row.p, String(sequence - 1000n)]);
  return proposalId;
}

async function schedulerTx(client, callback) {
  await client.query('BEGIN');
  try {
    await client.query("SET LOCAL statement_timeout='4s'; SET LOCAL lock_timeout='2s'; SET LOCAL idle_in_transaction_session_timeout='5s'");
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

function claim(client, address, signal) {
  return schedulerTx(client, () => withJob(client, address, async ({ row, selection, reason, key, expiresAt }) => {
    // A running row here was persisted by a previous coordinator (or an
    // ambiguous transaction). Fence and charge it; never redispatch it.
    if (row.state === 'running' || reason) {
      await terminal(client, row, 'failed', row.state === 'running' ? 'worker_restarted' : reason);
      return null;
    }
    const claimed = await one(client, `UPDATE rf_pi_test_job SET state='running',revision=revision+1,prompt=NULL,
      fence=$4,deadline=clock_timestamp()+$5*interval '1ms'
      WHERE ${jobKey} AND ${whereLive} AND $6::timestamptz>clock_timestamp() RETURNING *`,
    [...key, randomUUID(), RUN_MS, expiresAt]);
    if (!claimed) {
      const { live } = await findJob(client, key);
      await terminal(client, row, 'failed', live ? 'authority_changed' : 'timeout');
      return null;
    }
    await client.query(`UPDATE rf_pi_test_locator SET running=true WHERE ${jobKey}`, key);
    return { claimed, selection, prompt: row.prompt };
  }, signal));
}

const currentFence = (row, claimed) => row?.state === 'running' && row.fence === claimed.fence;

async function authorizeTurn(client, claimed, signal) {
  const allowed = await schedulerTx(client, () => withJob(client, claimed, async ({ row, reason, key, expiresAt }) => {
    if (!currentFence(row, claimed)) throw stopped();
    if (reason) throw stateError(reason);
    if (row.turns >= TURN_LIMIT) throw stateError('invalid_output');
    const updated = await client.query(`UPDATE rf_pi_test_job SET turns=turns+1
      WHERE ${jobKey} AND ${whereLive} AND $4::timestamptz>clock_timestamp()`, [...key, expiresAt]);
    if (!updated.rowCount) throw stateError('timeout');
    return true;
  }, signal));
  signal.throwIfAborted();
  if (!allowed) throw stopped();
}

async function finish(client, claimed, signal, outcome, failure) {
  try {
    await schedulerTx(client, () => withJob(client, claimed, async ({ row, selection, reason, project, now, expiresAt }) => {
      if (!currentFence(row, claimed)) return;
      const outputTokens = outcome?.outputTokens;
      if (reason || failure || row.turns === 0 || !Number.isSafeInteger(outputTokens) || outputTokens < 0 || outputTokens > row.turns * TURN_TOKENS) {
        await terminal(client, row, 'failed', reason ?? failure ?? 'invalid_output');
        return;
      }
      let proposalId;
      try { proposalId = await stage(client, row, project, selection, outcome.candidate, now); }
      catch (err) {
        const code = err instanceof PlannerError ? 'invalid_output' : err.code;
        if (!['invalid_output', 'project_capacity'].includes(code)) throw err;
        await terminal(client, row, 'failed', code, { outputTokens });
        return;
      }
      // Roll back the proposal and event as well if expiration crossed while
      // staging. Concurrent revocations/cancel/config writes are already fenced
      // by the transaction locks; passage of time is not.
      const { now: finalNow } = await one(client, 'SELECT clock_timestamp() AS now');
      if (row.deadline <= finalNow || expiresAt <= finalNow) throw stateError('publication_expired');
      signal.throwIfAborted();
      await terminal(client, row, 'proposed', null, { proposalId, outputTokens });
    }, signal));
  } catch (err) {
    if (err.code !== 'publication_expired') throw err;
    await schedulerTx(client, () => withJob(client, claimed, ({ row, reason }) => {
      if (currentFence(row, claimed)) return terminal(client, row, 'failed', reason ?? 'timeout');
    }, signal));
  }
}

// Only watches the already-known internal identifier, never runs work. A
// committed cancellation stops the in-flight socket even between turn gates.
async function watchFence(pool, claimed, controller, signal) {
  try {
    while (!signal.aborted) {
      await sleep(100, undefined, { signal });
      const row = await transaction(pool, async client => {
        await scope({ client, actor: { workspaceId: claimed.w, projectId: claimed.p }, params: {} });
        return one(client, `SELECT state,fence,${whereLive} AS live FROM rf_pi_test_job WHERE ${jobKey}`, keyOf(claimed));
      });
      if (!currentFence(row, claimed) || !row.live) {
        controller.abort(stateError(row?.state === 'canceled' ? 'canceled' : 'timeout'));
        return;
      }
    }
  } catch {
    if (!signal.aborted) controller.abort(stopped());
  }
}

const knownWorkerCodes = new Set([...configErrors, 'invalid_output', 'authority_changed', 'timeout', 'canceled']);
async function dispatch(client, pool, job, ownerSignal, remaining) {
  const { claimed, selection, prompt } = job;
  const controller = new AbortController();
  const signal = AbortSignal.any([ownerSignal, controller.signal]);
  const timeout = setTimeout(() => controller.abort(stateError('timeout')), Math.max(0, remaining));
  const watcher = watchFence(pool, claimed, controller, signal);
  let gate;
  const beforeTurn = async () => {
    signal.throwIfAborted();
    if (gate) {
      controller.abort(stateError('invalid_output'));
      signal.throwIfAborted();
    }
    gate = authorizeTurn(client, claimed, signal);
    try { await gate; }
    catch (err) { controller.abort(err); throw err; }
    finally { gate = undefined; }
  };
  let outcome, failure;
  try {
    if (remaining <= 0) controller.abort(stateError('timeout'));
    signal.throwIfAborted();
    outcome = await runTestWorker({ providerId: claimed.provider_id, modelId: claimed.model_id, selection,
      request: { prompt, locale: 'en' }, signal, beforeTurn, maxOutputTokens: TURN_TOKENS });
    signal.throwIfAborted();
  } catch (err) {
    failure = knownWorkerCodes.has(err?.code) ? err.code : 'pi_worker_unavailable';
  } finally {
    clearTimeout(timeout);
    controller.abort(stopped());
    await gate?.catch(() => {});
    await watcher;
  }
  if (!ownerSignal.aborted) await finish(client, claimed, ownerSignal, outcome, failure);
}

function testClaimDelay() {
  // Local synthetic tests can expose the queued window; no change to auth,
  // budgets, fencing, or deadlines even when the environment opts in.
  const raw = process.env.RIZZFORGE_PI_TEST_CLAIM_DELAY_MS ?? '';
  return /^[0-9]{1,4}$/.test(raw) ? Math.min(Number(raw), 3_000) : 0;
}

export function startPiScheduler(pool) {
  if (!enabled()) return () => {};
  const shutdown = new AbortController();
  const claimDelay = testClaimDelay();
  // The session advisory lock lives on the same dedicated connection as all
  // claims/turn authorizations/publications. A lost connection cannot publish
  // via another one. The next leader reaps inherited running rows first.
  async function runLeader() {
    const client = await pool.connect();
    const ownership = new AbortController();
    const signal = AbortSignal.any([shutdown.signal, ownership.signal]);
    const disconnected = () => ownership.abort(stopped());
    client.on('error', disconnected);
    try {
      signal.throwIfAborted();
      const { acquired } = await one(client, 'SELECT pg_try_advisory_lock($1) AS acquired', [leaderLock]);
      if (!acquired) return;
      while (!signal.aborted) {
        const [address] = await candidates(client);
        if (!address) { await sleep(100, undefined, { signal }); continue; }
        if (claimDelay && !address.running) await sleep(claimDelay, undefined, { signal });
        const started = performance.now();
        const job = await claim(client, address, signal);
        if (job) await dispatch(client, pool, job, signal, RUN_MS - (performance.now() - started));
      }
    } finally {
      client.off('error', disconnected);
      // Destroy rather than returning a session that may still own the lock.
      client.release(true);
    }
  }
  void (async () => {
    while (!shutdown.signal.aborted) {
      try { await runLeader(); }
      catch { if (!shutdown.signal.aborted) console.error('Pi test coordinator stopped; will reacquire leadership'); }
      await sleep(250, undefined, { signal: shutdown.signal }).catch(() => {});
    }
  })();
  return () => shutdown.abort(stopped());
}
