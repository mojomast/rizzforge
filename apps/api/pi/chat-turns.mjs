import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { schemas } from '../../../packages/contracts/index.mjs';
import { exact, isId, isRevision } from '../../planner/domain.mjs';
import { CHAT_INPUT_BYTES, chatText } from '../../planner/test-worker/chat-protocol.mjs';
import { suggestCanvasRequest } from '../../planner/test-worker/chat-canvas.mjs';
import { isWorkerError } from '../../planner/test-worker/protocol.mjs';
import { fail, scope, transaction } from '../store.mjs';
import { hash, one, tokenFormat } from '../identity/common.mjs';
import { readPiGoSelection, readPiSettings } from './settings.mjs';
import { runChatWorker } from './chat-client.mjs';
import { goText, isGoError, runGoChat } from './go-client.mjs';
import { GO_MS, goGrant, permitGo, reserveGo, settleGo } from './go-allowance.mjs';
import { buildGoProposal, prepareGoPlan, verifyGoPlanSources } from './go-plan.mjs';
import { isGraphPlanBinding, isGraphPlanInput, prepareGraphPlan, verifyGraphPlanSources } from './graph-plan-context.mjs';

const DEMO_MODEL = 'local-demo';
const DEMO_REPLY = 'Local demo (no provider): Pick one question the team can answer together, then write down what would count as a good answer.';
const DEMO_CANVAS_REPLY = 'Local demo (no provider): Review this canvas suggestion before making any shared change.';
// Use the same reservation quantum and workspace pending limit as PR4.
const RESERVATION = 1024, QUEUE_MS = 30_000, RUN_MS = 8_000;
const leaderLock = 78343281, admissionLock = 78343282;
const cancellationChannel = 'rf_pi_go_cancel_v1';
const postRoles = new Set(['owner', 'director', 'contributor']);
const enabled = () => process.env.RIZZFORGE_PI_WORKER === 'socket';
const jobKey = 'w=$1 AND p=$2 AND id=$3';
const keyOf = ({ w, p, id }) => [w, p, id];
const activeInterview = interview => interview && interview.state !== 'complete';
const interviewBinding = interview => [interview?.id ?? null, interview?.revision ?? null];
const turnView = (row, state = 'queued', reason = null, proposalId = null, opIndex) => ({ id: row.id, state, reason, modelId: row.model_id,
  ...(row.plan_binding ? { kind: 'plan', proposalId } : {}), ...(opIndex === undefined ? {} : { opIndex }) });
const wallet = (c, w) => one(c, 'SELECT remaining,pending FROM rf_pi_test_wallet WHERE w=$1 FOR UPDATE', [w]);
const findTurn = (c, key) => one(c, `SELECT * FROM rf_pi_chat_turn WHERE ${jobKey}`, key);
const candidates = async c => (await c.query('SELECT * FROM rf_pi_chat_candidates()')).rows;
const installation = (c, lock) => one(c, `SELECT owner_id,owner_generation FROM identity_installation${lock ? ' FOR SHARE' : ''}`);

/** Requires initStore, initIdentity, initPiSettings and initPiJobs first. */
export async function initChatTurns(migrations) {
  await transaction(migrations, async c => {
    await c.query('SELECT pg_advisory_xact_lock(78343280)');
    const { schema } = await one(c, 'SELECT quote_ident(current_schema()) AS schema');
    if (!schema) throw Error('No chat migration schema');
    const ddl = await readFile(new URL('./chat-turns.sql', import.meta.url), 'utf8');
    await c.query(ddl.replace('public.rf_pi_chat_locator', () => `${schema}.rf_pi_chat_locator`));
    await c.query(await readFile(new URL('./go-allowance.sql', import.meta.url), 'utf8'));
    if (process.env.MIGRATION_DATABASE_URL) await c.query(`
      GRANT SELECT,INSERT,UPDATE,DELETE ON rf_pi_chat_turn,rf_pi_chat_locator TO rizzforge;
      GRANT SELECT,INSERT,DELETE ON rf_pi_go_allowance TO rizzforge;
      GRANT UPDATE (phase,busy_until,charged_input,charged_output,billing_source,used_allowance_usd) ON rf_pi_go_allowance TO rizzforge;
      GRANT EXECUTE ON FUNCTION rf_pi_chat_candidates() TO rizzforge`);
  });
}

function sessionHash(ctx) {
  const tokens = (ctx.req.headers.cookie ?? '').split(';').map(x => x.trim())
    .filter(x => x.startsWith('rizzforge_session=')).map(x => x.slice('rizzforge_session='.length));
  if (tokens.length !== 1 || !tokenFormat.test(tokens[0])) fail(401, 'authentication_required');
  return hash(tokens[0]);
}

function authority(c, [w, p, actor, device, digest], lock) {
  return one(c, `SELECT a.role,a.authority_generation AS actor_generation,d.authority_generation AS device_generation,c.expires_at
    FROM identity_credentials c
    JOIN identity_devices d ON d.workspace_id=c.workspace_id AND d.id=c.device_id
    JOIN identity_actors a ON a.workspace_id=d.workspace_id AND a.id=d.actor_id
    JOIN identity_projects p ON p.workspace_id=a.workspace_id AND p.id=a.project_id
    WHERE a.workspace_id=$1 AND a.project_id=$2 AND a.id=$3 AND d.id=$4 AND c.token_hash=$5 AND c.kind='human'
      AND a.actor_type='human' AND a.role IN ('owner','director','contributor') AND a.revoked_at IS NULL
      AND d.revoked_at IS NULL AND d.activated_at IS NOT NULL AND c.expires_at>clock_timestamp()
    ${lock ? 'FOR SHARE OF c,d,a,p' : ''}`, [w, p, actor, device, digest]);
}

function poster({ actor }) {
  if (actor?.actorType !== 'human' || !postRoles.has(actor.role)) fail(403, 'contributor_required');
  return [actor.workspaceId, actor.projectId];
}

function profileBinding(settings) {
  if (!['demo', 'test'].includes(settings.mode)) fail(409, 'pi_disabled');
  if (settings.mode === 'demo') return null;
  const p = settings.profiles.find(p => p.id === settings.activeProfileId);
  if (!p || !settings.catalog.some(({ providerId, modelIds }) => providerId === p.providerId && modelIds.includes(p.modelId))) {
    fail(422, 'pi_model_unavailable');
  }
  if (!['none', 'stored'].includes(p.credentialState)) fail(503, 'pi_credential_unavailable');
  return [p.id, p.revision, p.credentialVersion, p.providerId, p.modelId];
}

async function selectedBinding(ctx, goOnly = false) {
  const selected = await readPiGoSelection(ctx, { lock: true });
  if (selected) {
    const { profileId, profileRevision, providerId, modelId, configRevision } = selected;
    if (!isId(profileId) || !isRevision(profileRevision) || !isRevision(configRevision)) fail(422, 'pi_model_unavailable');
    return { go: true, revision: configRevision, profile: [profileId, profileRevision, null, providerId, modelId] };
  }
  if (goOnly) return { go: false };
  const settings = await readPiSettings(ctx); // workspace settings row already locked
  // A restored selection with no installation grant is unavailable, not a
  // request to run demo or the test worker instead.
  if (settings.mode === 'go' && !settings.goEnabled) fail(503, 'pi_go_grant_unavailable');
  return { go: false, revision: settings.revision, settings };
}

// Public admission runs only in an authenticated, scoped runDomain POST.
// Its caller publishes the returned projection and appends the initiating human
// message in the same commit; the queue is never visible before that commit.
export async function admitChat(ctx, input, onPlanAdmitted) {
  if (ctx.body?.kind === 'plan') {
    if (ctx.actor?.actorType !== 'human' || ctx.actor.role !== 'owner') fail(403, 'owner_required');
    if (ctx.method !== 'POST') fail(422, 'invalid_fields');
    const prepared = isGraphPlanInput(input) ? prepareGraphPlan(ctx.state, ctx.actor, input) : prepareGoPlan(ctx.state, ctx.actor, input);
    const turn = await admitTurn(ctx, prepared, true);
    onPlanAdmitted?.(prepared);
    return turn;
  }
  if (!exact(input, ['text', 'sourceIds']) || !chatText(input.text, CHAT_INPUT_BYTES) || !Array.isArray(input.sourceIds) ||
      input.sourceIds.length > 16 || !Array.from(input.sourceIds).every(isId) || new Set(input.sourceIds).size !== input.sourceIds.length) {
    fail(422, 'invalid_fields');
  }
  return admitTurn(ctx, input);
}

async function admitTurn(ctx, input, plan = false) {
  const [w, p] = poster(ctx);
  const { client, actor, state } = ctx;
  const { conversation } = state;
  if (activeInterview(conversation?.interview)) fail(409, 'interview_active');
  if (await one(client, 'SELECT 1 FROM rf_pi_chat_turn WHERE w=$1 AND p=$2', [w, p])) fail(409, 'turn_active');
  const digest = sessionHash(ctx);
  // authenticate() already pins the exact credential, device and actor. An
  // installation read here is intentionally unlocked (recovery locks it first).
  const binding = await authority(client, [w, p, actor.actorId, actor.deviceId, digest], false);
  const owner = actor.role === 'owner' ? await installation(client, false) : null;
  if (binding?.role !== actor.role || (owner && owner.owner_id !== actor.actorId) ||
      (actor.role === 'owner' && !owner)) fail(403, 'authority_changed');
  const selection = await selectedBinding(ctx, plan);
  const { go, revision } = selection;
  if (ctx.body?.expectedConfigRevision !== undefined && revision !== ctx.body.expectedConfigRevision) fail(409, 'pi_config_changed');
  if (plan && !go) fail(409, 'pi_go_required');
  const profile = go ? selection.profile : profileBinding(selection.settings);
  let grant;
  if (go) {
    const source = conversation?.messages?.at(-1);
    if (![w, p, actor.actorId].every(isId) || (!plan && (ctx.method !== 'POST' || ctx.body?.kind !== 'ask' || input.sourceIds.length !== 1 ||
        source?.id !== input.sourceIds[0] || source.kind !== 'ask' || source.authorId !== actor.actorId || source.text !== input.text))) fail(422, 'invalid_fields');
    if (!goText(input.text)) fail(422, 'pi_budget_exceeded');
    grant = goGrant();
    if (!grant) fail(503, 'pi_go_grant_unavailable');
  } else if (profile) {
    if (!enabled()) fail(503, 'pi_worker_unavailable');
    await client.query('INSERT INTO rf_pi_test_wallet(w) VALUES($1) ON CONFLICT DO NOTHING', [w]);
    const balance = await wallet(client, w);
    if (balance.pending >= 4) fail(429, 'rate_limited');
    if (balance.remaining < RESERVATION) fail(429, 'pi_budget_exceeded');
  }
  await client.query('SELECT pg_advisory_xact_lock($1)', [admissionLock]);
  if ((await candidates(client)).length >= 64) fail(429, 'rate_limited');
  const row = await one(client, `INSERT INTO rf_pi_chat_turn(w,p,id,actor,device,role,session_hash,owner_generation,
      actor_generation,device_generation,correlation_id,deadline,config_revision,model_id,profile,interview_binding,source_ids,prompt,demo_canvas_request,go_grant_id,plan_binding)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,clock_timestamp()+$12*interval '1ms',$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
  [w, p, randomUUID(), actor.actorId, actor.deviceId, actor.role, digest, owner?.owner_generation ?? null,
    binding.actor_generation, binding.device_generation, ctx.requestId, go ? GO_MS : QUEUE_MS, revision, profile?.[4] ?? DEMO_MODEL,
    profile && JSON.stringify(profile), JSON.stringify(interviewBinding(conversation?.interview)), JSON.stringify(input.sourceIds),
    profile ? input.text : null, profile ? null : suggestCanvasRequest(input.text) ?? null, grant ?? null,
    plan ? JSON.stringify(input.binding) : null]);
  await client.query('INSERT INTO rf_pi_chat_locator(w,p,id) VALUES($1,$2,$3)', keyOf(row));
  if (go) await reserveGo(client, row);
  else if (profile) await client.query('UPDATE rf_pi_test_wallet SET remaining=remaining-$2,pending=pending+1 WHERE w=$1', [w, RESERVATION]);
  return turnView(row);
}

// Caller holds project -> (if applicable) allowance/wallet. Deleting active
// work exactly once clears the session digest and prompt and cascades the locator.
async function settle(c, row, outcome) {
  if (row.go_grant_id) await settleGo(c, row, outcome);
  else if (row.profile) {
    const charged = outcome?.outputTokens ?? (row.fence ? RESERVATION : 0);
    await c.query('UPDATE rf_pi_test_wallet SET remaining=remaining+$2,pending=pending-1 WHERE w=$1', [row.w, RESERVATION - charged]);
  }
  await c.query(`DELETE FROM rf_pi_chat_turn WHERE ${jobKey}`, keyOf(row));
}

export async function cancelChat(ctx, turnId) {
  const [w, p] = poster(ctx);
  const turn = ctx.state.conversation?.turn;
  if (!turn || turn.id !== turnId) fail(404, 'not_found');
  const { client, actor } = ctx;
  const row = await findTurn(client, [w, p, turnId]);
  if (!row) return turn;
  if (actor.role === 'contributor' && actor.actorId !== row.actor) fail(403, 'turn_cancel_forbidden');
  if (row.go_grant_id) {
    // The wake-up is advisory and only delivered after commit. Durable row
    // matching at permit/publication is the actual cancellation fence.
    await client.query('SELECT pg_notify($1,$2)', [cancellationChannel, row.id]);
  } else if (row.profile) await wallet(client, w);
  await settle(client, row);
  return turnView(row, 'canceled', 'canceled');
}

const error = code => Object.assign(new Error(code), { code });
const stopped = () => error('pi_worker_unavailable');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const matches = (turn, row) => turn?.id === row.id && turn.state === 'queued' && turn.modelId === row.model_id;

async function schedulerTx(c, work) {
  await c.query('BEGIN');
  try {
    await c.query("SET LOCAL statement_timeout='4s'; SET LOCAL lock_timeout='2s'; SET LOCAL idle_in_transaction_session_timeout='5s'");
    const result = await work();
    await c.query('COMMIT');
    return result;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

// Order: installation (owners only), credential/device/actor, project,
// settings, wallet. No lock or transaction crosses worker IPC.
function withTurn(c, target, signal, work) {
  return schedulerTx(c, async () => {
    signal.throwIfAborted();
    const key = keyOf(target), [w, p] = key;
    const ctx = { client: c, actor: { workspaceId: w, projectId: p }, params: {} };
    await scope(ctx);
    const snapshot = await findTurn(c, key);
    if (!snapshot) return;
    const owner = snapshot.role === 'owner' ? await installation(c, true) : null;
    const binding = await authority(c, [w, p, snapshot.actor, snapshot.device, snapshot.session_hash], true);
    const project = await one(c, 'SELECT value,seq FROM rf_project WHERE w=$1 AND p=$2 FOR UPDATE', [w, p]);
    const row = await findTurn(c, key);
    if (!row) return;
    const selected = await selectedBinding(ctx, !!row.plan_binding);
    if (row.profile && !row.go_grant_id) await wallet(c, w);
    const now = (await one(c, 'SELECT clock_timestamp() AS now')).now;
    const convo = project.value.conversation;
    let reason;
    if (!matches(convo?.turn, row) || activeInterview(convo.interview) ||
        !same(interviewBinding(convo.interview), row.interview_binding)) reason = 'turn_superseded';
    else if (!binding || binding.expires_at <= now || binding.role !== row.role || binding.actor_generation !== row.actor_generation ||
        binding.device_generation !== row.device_generation || (row.role === 'owner' &&
          (owner?.owner_id !== row.actor || owner?.owner_generation !== row.owner_generation))) reason = 'authority_changed';
    else if (row.deadline <= now) reason = 'timeout';
    else if (selected.revision !== Number(row.config_revision) || selected.go !== !!row.go_grant_id) reason = 'pi_config_changed';
    else {
      try {
        const profile = selected.go ? selected.profile : profileBinding(selected.settings);
        if (!same(profile, row.profile)) reason = 'pi_config_changed';
        else if (selected.go && goGrant() !== row.go_grant_id) reason = 'pi_go_grant_unavailable';
        else if (!selected.go && row.profile && !enabled()) reason = 'pi_worker_unavailable';
        else if (isGraphPlanBinding(row.plan_binding)) {
          verifyGraphPlanSources(project.value, { ...ctx.actor, actorId: row.actor }, row.plan_binding);
        } else if (row.plan_binding) verifyGoPlanSources(project.value, ctx.actor, row.plan_binding);
      } catch (err) {
        if (!err.status) throw err;
        reason = err.code;
      }
    }
    signal.throwIfAborted();
    return work({ row, project, convo, reason, now, expiresAt: binding?.expires_at });
  });
}

async function publish(c, job, reason, outcome, signal) {
  const { row, project, convo, now, expiresAt } = job;
  // Superseding a turn can change the visible binding; never overwrite it.
  if (matches(convo?.turn, row)) {
    const revision = convo.revision + 1;
    const conversation = { ...convo, revision };
    const graph = isGraphPlanBinding(row.plan_binding);
    let proposal, opIndex;
    if (!reason && outcome && row.plan_binding) {
      if (graph && ['invalid_graph_plan','graph_plan_truncated','graph_plan_too_large'].includes(outcome.graphError)) {
        reason = outcome.graphError;
        opIndex = outcome.opIndex;
      } else if (graph && outcome.graphPlan) {
        const { buildGraphPlanProposal } = await import('../graph-plan.mjs');
        try { proposal = await buildGraphPlanProposal(project.value, row, outcome); }
        catch (err) {
          if (!err.status || typeof err.code !== 'string') throw err;
          reason = err.code;
          if (Number.isSafeInteger(err.opIndex) && err.opIndex >= 0 && err.opIndex < 60) opIndex = err.opIndex;
        }
      } else if (!graph && !outcome.graphPlan) {
        try { proposal = buildGoProposal(project.value, row, outcome); }
        catch (err) {
          if (err.code !== 'invalid_output' && err.code !== 'proposal_capacity') throw err;
          reason = err.code;
        }
      }
    }
    // A typed frame on Ask or the legacy Plan is a protocol error, never a
    // proposal. Graph Plan prose is a normal answer with no proposal at all.
    if (!reason && outcome && ((!graph && outcome.graphPlan) || (graph && !proposal && typeof outcome.text !== 'string'))) reason = 'invalid_output';
    let next = { ...project.value, conversation };
    if (!reason && outcome) {
      const message = { id: randomUUID(), seq: (convo.messages.at(-1)?.seq ?? 0) + 1,
        authorId: 'pi', authorName: row.go_grant_id ? 'Pi · OpenCode Go' : row.profile ? 'Pi sandbox' : 'Pi local demo', kind: 'pi',
        text: (graph ? proposal?.summary : proposal?.changes[0].value.statement) ?? outcome.text,
        at: now.toISOString(), sourceIds: row.source_ids,
        ...(!graph && outcome.canvasRequest ? { canvasRequest: outcome.canvasRequest } : {}) };
      conversation.messages = [...convo.messages, message].slice(-100);
      if (proposal) next.proposals = { ...next.proposals, [proposal.id]: proposal };
      conversation.turn = turnView(row, 'completed', null, proposal?.id);
      if (Buffer.byteLength(JSON.stringify(next)) > 8_000_000) {
        conversation.messages = convo.messages;
        reason = 'project_capacity';
        proposal = undefined;
        next = { ...project.value, conversation };
      }
    }
    conversation.turn = reason ? turnView(row, 'failed', reason, null, opIndex) : turnView(row, 'completed', null, proposal?.id);
    let seq = BigInt(project.seq);
    const updated = (subjectId, subjectRevision) => {
      const event = { schemaVersion: 1, eventId: randomUUID(), workspaceId: row.w, projectId: row.p,
        sequence: String(++seq), type: 'artifact.updated', occurredAt: now.toISOString(), actorId: row.actor,
        subjectId, subjectRevision, correlationId: row.correlation_id };
      if (!schemas.ProjectEvent(event)) throw Error('Internal event violates contract');
      return event;
    };
    const events = [updated('conversation', revision)];
    if (proposal) events.push(updated(proposal.id, proposal.revision));
    await c.query('UPDATE rf_project SET value=$3,seq=$4 WHERE w=$1 AND p=$2', [row.w, row.p, next, String(seq)]);
    for (const event of events) await c.query('INSERT INTO rf_event VALUES($1,$2,$3,$4)', [row.w, row.p, event.sequence, event]);
    await c.query('DELETE FROM rf_event WHERE w=$1 AND p=$2 AND seq<=$3', [row.w, row.p, String(seq - 1000n)]);
  }
  await settle(c, row, outcome);
  if (!reason && outcome) {
    const { live } = await one(c, 'SELECT LEAST($1::timestamptz,$2::timestamptz)>clock_timestamp() AS live', [row.deadline, expiresAt]);
    if (!live) throw error('publication_expired'); // atomic rollback of message, proposal and settlement
  }
  signal.throwIfAborted();
}

function claim(c, address, signal) {
  return withTurn(c, address, signal, async job => {
    const { row, reason, expiresAt } = job;
    if (row.fence || reason) return publish(c, job, row.fence ? 'worker_restarted' : reason, null, signal);
    if (!row.profile) {
      const canvasRequest = suggestCanvasRequest(row.demo_canvas_request);
      return publish(c, job, null, canvasRequest ? { text: DEMO_CANVAS_REPLY, canvasRequest } : { text: DEMO_REPLY }, signal);
    }
    const key = keyOf(row);
    const claimed = await one(c, `UPDATE rf_pi_chat_turn SET prompt=NULL,fence=$4,
      deadline=CASE WHEN go_grant_id IS NULL THEN clock_timestamp()+$5*interval '1ms' ELSE deadline END
      WHERE ${jobKey} AND LEAST(deadline,$6::timestamptz)>clock_timestamp() RETURNING *, clock_timestamp() AS claimed_at`,
    [...key, randomUUID(), RUN_MS, expiresAt]);
    if (!claimed) return publish(c, job, 'timeout', null, signal);
    await c.query(`UPDATE rf_pi_chat_locator SET running=true WHERE ${jobKey}`, key);
    return { claimed, text: row.prompt };
  });
}

async function dispatch(c, { claimed, text }, ownerSignal, remaining) {
  const cancellation = new AbortController();
  const signal = AbortSignal.any([ownerSignal, cancellation.signal, AbortSignal.timeout(Math.max(1, Math.floor(remaining)))]);
  const notified = msg => {
    if (msg.channel === cancellationChannel && msg.payload === claimed.id) cancellation.abort(error('canceled'));
  };
  if (claimed.go_grant_id) c.on('notification', notified);
  let gate;
  const beforeTurn = () => gate = withTurn(c, claimed, signal, async ({ row, reason, expiresAt }) => {
    if (row.fence !== claimed.fence || row.permitted) throw stopped();
    if (reason) throw error(reason);
    const { rowCount } = await c.query(`UPDATE rf_pi_chat_turn SET permitted=true WHERE ${jobKey}
      AND LEAST(deadline,$4::timestamptz)>clock_timestamp()`, [...keyOf(row), expiresAt]);
    if (!rowCount) throw error('timeout');
    if (row.go_grant_id && !await permitGo(c, row)) throw stopped();
    return true;
  }).then(ok => { if (!ok) throw error('canceled'); signal.throwIfAborted(); });
  let outcome, failure;
  try {
    if (remaining <= 0) throw error('timeout');
    outcome = claimed.go_grant_id ? await runGoChat({ row: claimed, text, signal, beforeTurn }) :
      await runChatWorker({ providerId: claimed.profile[3], modelId: claimed.model_id, text, signal, beforeTurn });
  } catch (err) {
    failure = err.name === 'TimeoutError' ? 'timeout' : (isWorkerError(err.code) || (claimed.go_grant_id && isGoError(err.code))) ? err.code :
      claimed.go_grant_id ? 'go_unavailable' : 'pi_worker_unavailable';
  } finally {
    await gate?.catch(() => {});
    c.off('notification', notified);
  }
  if (ownerSignal.aborted) return;
  const finish = fallback => withTurn(c, claimed, ownerSignal, job => {
    if (job.row.fence !== claimed.fence) return;
    const reason = job.reason ?? fallback ?? failure ?? (!job.row.permitted || !outcome ? 'invalid_output' : null);
    // A revoked/expired turn cannot settle from a late reply. An authorized
    // turn may still settle verified usage if publish rejects the batch.
    return publish(c, job, reason, reason ? undefined : outcome, ownerSignal);
  });
  try { await finish(); }
  catch (err) { if (err.code !== 'publication_expired') throw err; await finish('timeout'); }
}

export function startChatScheduler(pool) {
  // Demo work and stale reservations must be drained even without a sidecar.
  const shutdown = new AbortController();
  const rawDelay = process.env.RIZZFORGE_PI_TEST_CLAIM_DELAY_MS ?? '';
  const claimDelay = /^\d{1,4}$/.test(rawDelay) ? Math.min(Number(rawDelay), 3000) : 0;
  async function lead() {
    const client = await pool.connect();
    const ownership = new AbortController();
    const signal = AbortSignal.any([shutdown.signal, ownership.signal]);
    const disconnected = () => ownership.abort(stopped());
    client.on('error', disconnected);
    try {
      signal.throwIfAborted();
      if (!(await one(client, 'SELECT pg_try_advisory_lock($1) AS acquired', [leaderLock])).acquired) return;
      await client.query(`LISTEN ${cancellationChannel}`);
      while (!signal.aborted) {
        const [address] = await candidates(client);
        if (!address) { await sleep(100, undefined, { signal }); continue; }
        if (claimDelay && !address.running) await sleep(claimDelay, undefined, { signal });
        const start = performance.now();
        const job = await claim(client, address, signal);
        if (job) {
          const remaining = job.claimed.go_grant_id ? job.claimed.deadline - job.claimed.claimed_at : RUN_MS;
          await dispatch(client, job, signal, remaining - (performance.now() - start));
        }
      }
    } finally {
      client.off('error', disconnected);
      client.release(true); // drop the session-owned leadership lock
    }
  }
  void (async () => {
    while (!shutdown.signal.aborted) {
      try { await lead(); }
      catch { if (!shutdown.signal.aborted) console.error('Pi chat coordinator stopped; will reacquire leadership'); }
      await sleep(250, undefined, { signal: shutdown.signal }).catch(() => {});
    }
  })();
  return () => shutdown.abort(stopped());
}
