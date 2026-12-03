import { fail, isId, PlannerError } from './domain.mjs';

/** In-process queue and output-token accounting fixture. A production host supplies durable equivalents. */
export function createPlanner({ domain, adapter, outputBudget = 10_000, maxQueued = 2, timeoutMs = 15_000, maxInvocations = 1000 }) {
  if (![outputBudget, maxQueued, timeoutMs, maxInvocations, adapter?.reservation].every(Number.isSafeInteger) ||
      outputBudget < 0 || maxQueued < 0 || timeoutMs < 1 || maxInvocations < 1 || adapter.reservation < 1) fail('invalid_policy');
  const budgets = new Map();
  const sessions = new Map();
  const invocations = new Map();
  const workspace = (ctx) => ctx.workspaceId;

  function start(ctx, request) {
    ctx = { actorId: ctx?.actorId, workspaceId: ctx?.workspaceId, projectId: ctx?.projectId };
    const { id, traceId, roomId, selectedIds, locale = 'en', prompt } = request ?? {};
    if (![...Object.values(ctx), id, traceId, roomId].every(isId) || typeof locale !== 'string' ||
        !/^[a-zA-Z0-9-]{1,24}$/.test(locale) || typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > 2048) fail('invalid_invocation');
    const selection = domain.prepare(ctx, selectedIds);
    const session = JSON.stringify([ctx.workspaceId, ctx.projectId, roomId, ctx.actorId]);
    const address = JSON.stringify([ctx.workspaceId, ctx.projectId, id]);
    if (invocations.has(address)) fail('conflict');
    if (invocations.size >= maxInvocations) fail('queue_full');
    const held = sessions.get(session) ?? { running: false, queue: [] };
    if (held.running && held.queue.length >= maxQueued) fail('queue_full');
    sessions.set(session, held);
    const invocation = { id, traceId, roomId, locale };
    const record = { ...invocation, ...ctx, baseRevisions: selection.map(({ id, revision }) => ({ id, revision })), status: 'queued' };
    invocations.set(address, record);
    const controller = new AbortController();
    const { promise: result, resolve } = Promise.withResolvers();
    const finish = (status, fields) => {
      Object.assign(record, { status, ...fields });
      resolve(structuredClone(record));
    };
    const job = async () => {
      let charge = 0;
      let timer;
      let releasedBudget;
      try {
        const fresh = domain.prepare(ctx, selection.map((r) => r.id));
        if (fresh.some((r, i) => r.revision !== selection[i].revision)) fail('stale');
        const reserved = adapter.reservation;
        const remaining = budgets.get(workspace(ctx)) ?? outputBudget;
        if (remaining < reserved) fail('budget_exhausted');
        budgets.set(workspace(ctx), remaining - reserved);
        charge = reserved;
        releasedBudget = () => budgets.set(workspace(ctx), budgets.get(workspace(ctx)) + reserved - charge);
        record.status = 'running';
        timer = setTimeout(() => controller.abort(new PlannerError('timeout')), timeoutMs);
        const { candidate, outputTokens } = await adapter.run({ selection: fresh, request: { prompt, locale }, signal: controller.signal });
        controller.signal.throwIfAborted();
        if (!Number.isSafeInteger(outputTokens) || outputTokens < 0 || outputTokens > reserved) fail('budget_exceeded');
        charge = outputTokens;
        const item = domain.stage(ctx, invocation, selection, candidate);
        finish('proposed', { ...item, outputTokens: charge });
      } catch (error) {
        const reason = controller.signal.aborted ? controller.signal.reason : error;
        const code = reason instanceof PlannerError ? reason.code : 'provider_error';
        finish(code === 'cancelled' ? 'cancelled' : 'failed', { code, outputTokens: charge });
      } finally {
        clearTimeout(timer);
        releasedBudget?.();
      }
    };
    const next = async () => {
      held.running = true;
      try { while (held.queue.length) await held.queue.shift()(); }
      finally { held.running = false; sessions.delete(session); }
    };
    held.queue.push(job);
    if (!held.running) void next();
    return Object.freeze({ id, result, status: () => structuredClone(record), cancel() {
      if (!['running', 'queued'].includes(record.status) || controller.signal.aborted) return false;
      controller.abort(new PlannerError('cancelled'));
      const index = held.queue.indexOf(job);
      if (index !== -1) { held.queue.splice(index, 1); finish('cancelled', { code: 'cancelled', outputTokens: 0 }); }
      return true;
    } });
  }
  return Object.freeze({ start });
}
