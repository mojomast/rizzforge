import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { exact, fail, isId, isRevision } from '../domain.mjs';
import { suggestCanvasRequest } from '../test-worker/chat-canvas.mjs';
import { chatText } from '../test-worker/chat-protocol.mjs';
import { workerGoChat } from './adapter.mjs';
import { graphCandidateFromText, GRAPH_PLAN_TRUNCATED, GRAPH_RESULT_BYTES, GRAPH_TEXT_BYTES, INVALID_GRAPH_PLAN,
  isGraphResultError, relayIpcCodes } from './graph-plan-wire.mjs';
import { isGoModel } from './models.mjs';
import { BROKER_SOCKET_PATH, isBrokerError, postBroker } from './worker-broker.mjs';

export const WORKER_SOCKET_PATH = '/run/rizzforge-go/worker.sock';
const DEADLINE_MS = 30_000;
const INVOCATION_BYTES = 16 * 1024;
const PERMIT_BYTES = 128;
const RESULT_BYTES = 12 * 1024;
const MAX_CONNECTIONS = 8;
const ids = ['workspaceId', 'projectId', 'actorId', 'turnId', 'profileId', 'grantId'];
const revisions = ['configRevision', 'profileRevision'];
const bindingFields = [...ids, ...revisions, 'modelId'];
const errors = new Map([['invalid_invocation', 'go_invalid_request'], ['invalid_output', 'go_invalid_usage'],
  ['blocked_tool', 'go_upstream'], ['budget_exceeded', 'go_invalid_usage'], ['timeout', 'go_timeout']]);
const plainText = text => chatText(text, 2048) && !/[<>\p{Cf}\p{Zl}\p{Zp}\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u.test(text);

function readFrame(buffer, code) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer);
    if (/[\r\n]/.test(text)) fail(code);
    const frame = JSON.parse(text);
    // Both frames are flat. Count JSON keys without mistaking a colon inside
    // an escaped prompt string for a delimiter; repeated keys are not allowed.
    const keys = [...text.matchAll(/"(?:[^"\\]|\\.)*"\s*(:)?/gs)].filter(match => match[1]);
    if (frame === null || typeof frame !== 'object' || keys.length !== Object.keys(frame).length) fail(code);
    return frame;
  } catch { fail(code); }
}

function invocation(value) {
  const graph = value?.type === 'go_graph_plan';
  if (!exact(value, ['type', 'providerId', 'text', ...bindingFields, ...(graph ? ['baseRevision'] : [])]) ||
      (graph ? !isRevision(value.baseRevision) : value.type !== 'go_chat') ||
      !isGoModel(value.providerId, value.modelId) || !chatText(value.text, 2048) ||
      !ids.every(key => isId(value[key])) || !revisions.every(key => isRevision(value[key]))) fail('invalid_invocation');
  return Object.freeze({ ...Object.fromEntries(bindingFields.map(key => [key, value[key]])),
    ...(graph ? { baseRevision: value.baseRevision } : {}),
    promptSha256: createHash('sha256').update(value.text, 'utf8').digest('hex') });
}

function serve(socket, brokerSocketPath, deadlineMs) {
  const controller = new AbortController();
  const { signal } = controller;
  const deadline = performance.now() + deadlineMs;
  const active = () => {
    signal.throwIfAborted();
    if (performance.now() >= deadline) fail('timeout');
  };
  const stop = () => controller.abort();
  let state = 'invocation';
  let value, binding, nonce, receipt, finishReason, relayError, stats;
  let sent = false, permitted = false;
  // One bounded buffer with a fixed upper bound also for one-byte writes.
  const buffer = Buffer.allocUnsafe(INVOCATION_BYTES);
  let filled = 0;
  const permit = Promise.withResolvers();

  const timer = setTimeout(() => {
    if (stats) Object.assign(stats, { failure: 'go_timeout', failSite: 'worker-server:deadline' });
    stop();
    if (!socket.destroyed) socket.destroy();
  }, deadlineMs);
  socket.once('end', stop);
  socket.once('error', stop);
  socket.once('close', () => {
    clearTimeout(timer);
    stop();
    if (stats) console.error(JSON.stringify({ event: 'rizzforge_go_relay', ...stats }));
  });
  // If the peer disappears before permitting, release the adapter's wait.
  signal.addEventListener('abort', () => permit.resolve(), { once: true });

  function end(frame) {
    if (state === 'terminal' || socket.destroyed || signal.aborted) return;
    const data = Buffer.from(`${JSON.stringify(frame)}\n`);
    const graphResult = frame.type === 'graph_plan';
    if (data.length > (graphResult ? GRAPH_RESULT_BYTES + 1 : RESULT_BYTES)) fail(graphResult ? 'relay_result_too_large' : 'invalid_output');
    if (stats) Object.assign(stats, { resultBytes: data.length, result: frame.graphError ?? frame.type });
    state = 'terminal';
    socket.end(data);
  }

  function reject(error, failSite) {
    const code = error?.code;
    const safe = isBrokerError(code) || relayIpcCodes.includes(code) ? code : errors.get(code) ?? 'go_upstream';
    if (stats && !signal.aborted) Object.assign(stats, { failure: safe, failSite: stats.failSite ?? failSite });
    end({ type: 'error', code: safe });
    stop();
  }

  async function run() {
    let failSite = 'adapter:workerGoChat';
    try {
      const { providerId, modelId, text } = value;
      const graph = value.type === 'go_graph_plan';
      const adapter = await workerGoChat({ providerId, modelId, text,
        ...(graph ? { type: 'graph_plan', baseRevision: binding.baseRevision } : { type: 'chat' }) }, signal, async () => {
        active();
        await permit.promise;
        active();
        if (!permitted) fail(graph ? 'relay_frame_before_permit' : 'provider_error');
      }, async ({ body, signal: adapterSignal }) => {
        active();
        if (sent || !permitted || adapterSignal !== signal) fail(graph ? 'relay_sdk_error' : 'provider_error');
        sent = true;
        try {
          const result = await postBroker({ binding, body, signal, socketPath: brokerSocketPath, stats });
          receipt = result.receipt;
          finishReason = result.finishReason;
          return result.response;
        } catch (error) {
          failSite = 'worker-broker:postBroker';
          relayError = isBrokerError(error?.code) ? error.code : 'go_unavailable';
          throw error;
        }
      });
      active();
      failSite = 'worker-server:result';
      if (!receipt || receipt.outputTokens !== adapter.outputTokens) fail('go_invalid_usage');
      if (graph) {
        const decline = (graphError = INVALID_GRAPH_PLAN, opIndex) => end({ type: 'graph_plan_error', baseRevision: binding.baseRevision,
          graphError, ...(opIndex === undefined ? {} : { opIndex }), ...receipt });
        if ((adapter.graphError === GRAPH_PLAN_TRUNCATED) !== (finishReason === 'length')) fail('go_invalid_usage');
        if (exact(adapter, ['graphError', 'outputTokens']) && isGraphResultError(adapter.graphError)) return decline(adapter.graphError);
        if (!exact(adapter, ['text', 'outputTokens']) || !chatText(adapter.text, GRAPH_TEXT_BYTES)) return decline();
        const candidate = graphCandidateFromText(adapter.text, binding.baseRevision);
        if (candidate?.graphError) return decline(candidate.graphError, candidate.opIndex);
        if (candidate?.graphPlan) return end({ type: 'graph_plan', ...candidate.graphPlan, ...receipt });
        if (!plainText(adapter.text)) return decline();
        return end({ type: 'go_result', text: adapter.text, ...receipt });
      }
      const hasCanvas = Object.hasOwn(adapter, 'canvasRequest');
      if (!exact(adapter, ['text', 'outputTokens', ...(hasCanvas ? ['canvasRequest'] : [])]) || !plainText(adapter.text) ||
          (hasCanvas && (typeof adapter.canvasRequest !== 'string' || adapter.canvasRequest !== suggestCanvasRequest(text)))) fail('invalid_output');
      end({ type: 'go_result', text: adapter.text, ...receipt, ...(hasCanvas ? { canvasRequest: adapter.canvasRequest } : {}) });
    } catch (error) { reject(relayError ? { code: relayError } : error, failSite); }
  }

  socket.on('data', chunk => {
    try {
      active();
      const code = state === 'invocation' ? 'invalid_invocation' : value.type !== 'go_graph_plan' ? 'provider_error' :
        state === 'permit' ? 'relay_frame_before_permit' : 'relay_frame_after_permit';
      const limit = state === 'invocation' ? INVOCATION_BYTES : PERMIT_BYTES;
      if (state === 'running' || state === 'terminal') {
        // Never accept another turn or leave an in-flight broker call running.
        if (state === 'terminal') socket.destroy();
        else fail(code);
        return;
      }
      const nl = chunk.indexOf(10);
      const size = nl < 0 ? chunk.length : nl;
      if (filled + size > limit || (nl >= 0 && nl !== chunk.length - 1)) fail(code);
      chunk.copy(buffer, filled, 0, size);
      filled += size;
      if (nl < 0) return;
      const frameBytes = filled;
      const frame = readFrame(buffer.subarray(0, filled), code);
      filled = 0;
      if (state === 'invocation') {
        binding = invocation(frame);
        value = frame;
        nonce = randomBytes(16).toString('hex');
        state = 'permit';
        const gate = `${JSON.stringify({ type: 'before_turn', turn: 1, nonce })}\n`;
        if (process.env.RIZZFORGE_DEBUG_RELAY === '1') stats = { invocationBytes: frameBytes, permitChallengeBytes: Buffer.byteLength(gate),
          events: 0, first: 'none', last: 'none', stopReason: 'none' };
        socket.write(gate);
        void run().catch(() => socket.destroy());
      } else {
        if (!exact(frame, ['type', 'turn', 'nonce']) || frame.type !== 'permit' || frame.turn !== 1 || frame.nonce !== nonce) fail(code);
        state = 'running';
        permitted = true;
        if (stats) stats.permitBytes = frameBytes;
        permit.resolve();
      }
    } catch (error) { reject(error, 'worker-server:control'); }
  });
}

// Only the production entry point selects a listening path; fixture servers use
// a temporary Unix socket and the same real adapter, with no transport mock.
export function createGoWorker({ brokerSocketPath = BROKER_SOCKET_PATH, deadlineMs = DEADLINE_MS } = {}) {
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    serve(socket, brokerSocketPath, deadlineMs);
  });
  server.maxConnections = MAX_CONNECTIONS;
  function shutdown() {
    server.close();
    for (const socket of sockets) socket.destroy();
  }
  return { server, shutdown };
}
