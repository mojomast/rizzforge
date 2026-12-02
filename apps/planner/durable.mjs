import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPiAdapter } from './adapters.mjs';
import { exact, fail, isId, isRevision, makeProposal, PlannerError } from './domain.mjs';
import { createRestrictedPiAdapter } from './restricted-process/index.mjs';

const ctxKeys = ['workspaceId', 'projectId', 'actorId'];
const requestKeys = ['id', 'traceId', 'roomId', 'selectedIds', 'prompt'];
const inRange = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
const validIds = (ids) => Array.isArray(ids) && ids.length > 0 && ids.length <= 16 &&
  [...ids].every(isId) && new Set(ids).size === ids.length;
const scopeOf = (ctx) => [ctx?.workspaceId, ctx?.projectId];
const principalOf = ({ w, p, actor }) => ({ workspaceId: w, projectId: p, actorId: actor });
const view = (r) => ({ ...principalOf(r), id: r.id, traceId: r.trace, roomId: r.room, locale: r.locale,
  baseRevisions: r.bases, status: r.status, outputTokens: r.charged, ...(r.code && { code: r.code }), ...r.result });
const knownCodes = new Set(['not_found', 'stale', 'invalid_link', 'invalid_output', 'prerequisite_conflict',
  'blocked_tool', 'budget_exceeded', 'provider_error', 'timeout', 'cancelled']);
const errorCode = (error) => error instanceof PlannerError && knownCodes.has(error.code) ? error.code : 'provider_error';
const basesOf = (rows) => rows.map(({ id, revision }) => ({ id, revision }));

/** Server/worker boot API. No ambient discovery, transport, scheduler, or fallback. */
export function createDurablePi({ enabled, pool, model, streamFn, restrictedRuntime, deploymentId, authorize, prepare, checkProposal,
  maxOutputTokens = 768, timeoutMs = 15_000, queueTtlMs = 60_000, maxPending = 3 } = {}) {
  if (enabled !== true) {
    const disabled = async () => fail('pi_disabled');
    return Object.freeze({ enabled: false, enqueue: disabled, status: disabled, cancel: disabled, runNext: disabled });
  }
  if (!pool?.connect || ![authorize, prepare, checkProposal].every((fn) => typeof fn === 'function') ||
      !isId(deploymentId) || !inRange(timeoutMs, 20, 120_000) || !inRange(queueTtlMs, timeoutMs, 600_000) ||
      !inRange(maxPending, 1, 16)) fail('invalid_policy');
  const restricted = restrictedRuntime !== undefined;
  let adapter;
  if (restricted) {
    // Synthetic-only boot path: no injection of a model, stream, launcher, or fallback.
    if (!exact(restrictedRuntime, ['bundleDir']) || model !== undefined || streamFn !== undefined) fail('invalid_policy');
    adapter = createRestrictedPiAdapter({ bundleDir: restrictedRuntime.bundleDir, maxOutputTokens, timeoutMs });
    model = adapter.model;
  } else {
    if (![model?.provider, model?.id, model?.api, model?.baseUrl].every((s) =>
      typeof s === 'string' && s.length > 0 && s.length <= 512)) fail('invalid_policy');
    adapter = createPiAdapter({ model, streamFn, maxOutputTokens });
  }
  const profile = restricted ? 'pi-restricted-synthetic-v1' : 'pi-controls-v1';
  const policyKey = createHash('sha256').update(JSON.stringify([profile, deploymentId, model.provider, model.id,
    model.api, model.baseUrl, adapter.reservation, timeoutMs, queueTtlMs, maxPending])).digest('hex');

  async function inScope(scope, work) {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='4s'; SET LOCAL idle_in_transaction_session_timeout='5s'");
      await c.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)", scope);
      const result = await work(c);
      await c.query('COMMIT');
      return result;
    } catch (error) {
      await c.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { c.release(); }
  }

  async function withBudget(scope, work) {
    return inScope(scope, async (c) => {
      const budget = (await c.query('SELECT * FROM rf_pi_budget WHERE w=$1 FOR UPDATE', [scope[0]])).rows[0];
      if (!budget || budget.policy_key !== policyKey) fail('pi_disabled');
      // Dead workers are never retried: reap with full running charge and invalidate their fences.
      await c.query(`UPDATE rf_pi_invocation SET status='failed',code='timeout',prompt=NULL,fence=NULL
        WHERE w=$1 AND p=$2 AND status IN ('queued','running') AND deadline<=clock_timestamp()`, scope);
      return work(c, budget);
    });
  }

  async function permission(c, ctx, action, roomId) {
    if (await authorize(c, { ...ctx }, action, roomId) !== true) fail('not_found');
  }

  async function selection(c, ctx, roomId, ids, bases) {
    await permission(c, ctx, 'invoke', roomId);
    const rows = await prepare(c, { ...ctx }, roomId, [...ids]);
    if (!Array.isArray(rows) || rows.length !== ids.length) fail('not_found');
    return ids.map((id, i) => {
      const r = rows[i];
      if (r?.id !== id || !isRevision(r.revision) || !isId(r.type)) fail('not_found');
      if (bases && r.revision !== bases[i].revision) fail('stale');
      return { id, revision: r.revision, type: r.type,
        title: typeof r.title === 'string' ? r.title.slice(0, 120) : '',
        text: typeof r.text === 'string' ? r.text.slice(0, 700) : '' };
    });
  }

  function actorContext(ctx) {
    const clean = Object.fromEntries(ctxKeys.map((k) => [k, ctx?.[k]]));
    if (!Object.values(clean).every(isId)) fail('not_found');
    return clean;
  }

  async function enqueue(principal, request) {
    const ctx = actorContext(principal);
    if (!(exact(request, requestKeys) || exact(request, [...requestKeys, 'locale']))) fail('invalid_invocation');
    const { id, traceId, roomId, selectedIds, prompt, locale = 'en' } = request;
    if (![id, traceId, roomId].every(isId) || !validIds(selectedIds) || typeof locale !== 'string' ||
        !/^[a-zA-Z0-9-]{1,24}$/.test(locale) || typeof prompt !== 'string' || !prompt.trim() ||
        prompt.includes('\0') || Buffer.byteLength(prompt) > 2048) fail('invalid_invocation');
    const ids = [...selectedIds];
    const scope = scopeOf(ctx);
    return withBudget(scope, async (c, budget) => {
      const bases = basesOf(await selection(c, ctx, roomId, ids));
      const key = [...scope, id];
      if ((await c.query('SELECT 1 FROM rf_pi_invocation WHERE w=$1 AND p=$2 AND id=$3', key)).rowCount) fail('conflict');
      const pending = (await c.query(`SELECT count(*)::int AS n FROM rf_pi_invocation
        WHERE w=$1 AND p=$2 AND actor=$3 AND room=$4 AND status IN ('queued','running')`, [...scope, ctx.actorId, roomId])).rows[0].n;
      if (pending >= maxPending || budget.admitted >= 10_000) fail('queue_full');
      if (budget.remaining < adapter.reservation) fail('budget_exhausted');
      const ordinal = budget.admitted + 1;
      await c.query('UPDATE rf_pi_budget SET admitted=$2 WHERE w=$1', [scope[0], ordinal]);
      return view((await c.query(`INSERT INTO rf_pi_invocation(w,p,id,actor,room,trace,locale,ordinal,status,deadline,prompt,bases)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'queued',clock_timestamp()+$9*interval '1ms',$10,$11) RETURNING *`,
      [...key, ctx.actorId, roomId, traceId, locale, ordinal, queueTtlMs, prompt, JSON.stringify(bases)])).rows[0]);
    });
  }

  async function manage(principal, id, action) {
    const ctx = actorContext(principal);
    if (!isId(id)) fail('not_found');
    const scope = scopeOf(ctx);
    const key = [...scope, id, ctx.actorId];
    return withBudget(scope, async (c) => {
      const r = (await c.query('SELECT * FROM rf_pi_invocation WHERE w=$1 AND p=$2 AND id=$3 AND actor=$4', key)).rows[0];
      if (!r) fail('not_found');
      await permission(c, ctx, action, r.room);
      if (action === 'status') {
        if (r.status === 'proposed') {
          // Never expose stored proposed text after loss of access to any referenced record.
          await selection(c, ctx, r.room, r.bases.map(({ id: base }) => base));
        }
        return view(r);
      }
      if (!['queued', 'running'].includes(r.status)) return false;
      const updated = await c.query(`UPDATE rf_pi_invocation SET status='cancelled',code='cancelled',prompt=NULL,fence=NULL
        WHERE w=$1 AND p=$2 AND id=$3 AND actor=$4 AND deadline>clock_timestamp()`, key);
      return updated.rowCount === 1;
    });
  }

  const refresh = (c, r) => selection(c, principalOf(r), r.room, r.bases.map(({ id }) => id), r.bases);

  async function claim(scope) {
    return withBudget(scope, async (c, budget) => {
      const r = (await c.query(`SELECT q.* FROM rf_pi_invocation q WHERE q.w=$1 AND q.p=$2 AND q.status='queued'
        AND NOT EXISTS (SELECT 1 FROM rf_pi_invocation x WHERE (x.w,x.p,x.actor,x.room)=(q.w,q.p,q.actor,q.room) AND x.status='running')
        ORDER BY q.ordinal LIMIT 1`, scope)).rows[0];
      if (!r) return null;
      const key = [...scope, r.id];
      let code;
      if (budget.remaining < adapter.reservation) code = 'budget_exhausted';
      else {
        try { await refresh(c, r); }
        catch (error) { if (!(error instanceof PlannerError)) throw error; code = errorCode(error); }
      }
      const fence = randomUUID();
      if (!code) {
        const claimed = await c.query(`UPDATE rf_pi_invocation SET status='running',prompt=NULL,fence=$4,charged=$5,
          deadline=clock_timestamp()+$6*interval '1ms' WHERE w=$1 AND p=$2 AND id=$3 AND deadline>clock_timestamp() RETURNING *`,
        [...key, fence, adapter.reservation, timeoutMs]);
        if (claimed.rowCount) {
          await c.query('UPDATE rf_pi_budget SET remaining=remaining-$2 WHERE w=$1', [scope[0], adapter.reservation]);
          return { r: claimed.rows[0], prompt: r.prompt };
        }
        code = 'timeout';
      }
      const row = await c.query(`UPDATE rf_pi_invocation SET status='failed',code=$4,prompt=NULL
        WHERE w=$1 AND p=$2 AND id=$3 RETURNING *`, [...key, code]);
      return { r: row.rows[0] };
    });
  }

  async function active(c, r) {
    const current = (await c.query(`SELECT i.status,i.fence,i.deadline>clock_timestamp() AS live
      FROM rf_pi_invocation i JOIN rf_pi_budget b ON i.w=b.w
      WHERE i.w=$1 AND i.p=$2 AND i.id=$3 AND b.policy_key=$4`, [r.w, r.p, r.id, policyKey])).rows[0];
    if (!current || current.fence !== r.fence || current.status !== 'running' || !current.live) {
      fail(current?.status === 'cancelled' ? 'cancelled' : 'timeout');
    }
  }

  async function finish(r, outcome, failure) {
    const scope = [r.w, r.p];
    return withBudget(scope, async (c) => {
      const key = [...scope, r.id];
      let result;
      let amount = r.charged;
      try {
        await active(c, r);
        if (failure) throw failure;
        if (!inRange(outcome?.outputTokens, 0, amount)) fail('budget_exceeded');
        const fresh = await refresh(c, r);
        result = makeProposal(r.id, fresh, outcome.candidate);
        // A read-only server policy check (e.g. prerequisite graph); never invoke an apply callback.
        if (await checkProposal(c, principalOf(r), r.room, structuredClone(result.proposal)) !== true) fail('invalid_link');
        amount = outcome.outputTokens;
      } catch (error) {
        if (!(error instanceof PlannerError)) throw error;
        result = undefined;
        failure = error;
      }
      const changed = await c.query(`UPDATE rf_pi_invocation SET status=$5,fence=NULL,charged=$6,code=$7,result=$8
        WHERE w=$1 AND p=$2 AND id=$3 AND status='running' AND fence=$4 AND deadline>clock_timestamp() RETURNING *`,
      [...key, r.fence, result ? 'proposed' : 'failed', amount, result ? null : errorCode(failure), result ?? null]);
      if (changed.rowCount) {
        if (result) await c.query('UPDATE rf_pi_budget SET remaining=remaining+$2 WHERE w=$1', [r.w, r.charged - amount]);
        return view(changed.rows[0]);
      }
      // The deadline may have elapsed during the validation callback above.
      await c.query(`UPDATE rf_pi_invocation SET status='failed',code='timeout',fence=NULL
        WHERE w=$1 AND p=$2 AND id=$3 AND status='running' AND fence=$4 AND deadline<=clock_timestamp()`, [...key, r.fence]);
      return view((await c.query('SELECT * FROM rf_pi_invocation WHERE w=$1 AND p=$2 AND id=$3', key)).rows[0]);
    });
  }

  let dispatching = false;
  async function runNext(projectScope) {
    const scope = scopeOf(projectScope);
    if (!scope.every(isId)) fail('not_found');
    if (!restricted) return dispatch(scope);
    // Claim only when this worker has capacity. Do not charge jobs for local contention.
    if (dispatching) return null;
    dispatching = true;
    try { return await dispatch(scope); }
    finally { dispatching = false; }
  }

  async function dispatch(scope) {
    const job = await claim(scope);
    if (!job) return null;
    const { r, prompt } = job;
    if (r.status !== 'running') return view(r);
    const controller = new AbortController();
    const signal = controller.signal;
    const { promise: stopped, reject: stop } = Promise.withResolvers();
    signal.addEventListener('abort', () => stop(signal.reason), { once: true });
    const timeout = setTimeout(() => controller.abort(new PlannerError('timeout')), timeoutMs);
    const monitor = async () => {
      try {
        while (!signal.aborted) {
          await sleep(40, undefined, { signal });
          await inScope(scope, (c) => active(c, r));
        }
      } catch (error) { if (!signal.aborted) controller.abort(new PlannerError(errorCode(error))); }
    };
    void monitor();
    let outcome;
    let failure;
    try {
      const nextSelection = inScope(scope, async (c) => { const fresh = await refresh(c, r); await active(c, r); return fresh; });
      const fresh = await Promise.race([stopped, nextSelection]);
      signal.throwIfAborted();
      const run = adapter.run({ selection: fresh,
        request: { prompt, locale: r.locale }, signal, beforeTurn: () => inScope(scope, async (c) => {
          await refresh(c, r);
          await active(c, r);
        }) });
      // The restricted adapter is abortable even during a stuck turn check and
      // reaps its launcher before settling. Keep the slot until that cleanup.
      outcome = await (restricted ? run : Promise.race([stopped, run]));
    } catch (error) { failure = new PlannerError(errorCode(error)); }
    finally { clearTimeout(timeout); controller.abort(); }
    return finish(r, outcome, failure);
  }

  return Object.freeze({ enabled: true, policyKey, enqueue, status: (ctx, id) => manage(ctx, id, 'status'),
    cancel: (ctx, id) => manage(ctx, id, 'cancel'), runNext });
}
