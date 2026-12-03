import { randomBytes } from 'node:crypto';
import { lstatSync, unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai';
import { createPiAdapter } from '../adapters.mjs';
import { exact, fail, PlannerError } from '../domain.mjs';
import { workerChat } from './chat.mjs';
import {
  DEADLINE_MS, encode, frames, INPUT_LIMIT, isWorkerError, MAX_CONNECTIONS, modelStatement,
  OUTPUT_LIMIT, SOCKET_PATH, splitSelection, testInvocation, TURNS, turnFrame, validateTestCandidate,
} from './protocol.mjs';

const delay = process.env.RIZZFORGE_PI_TEST_TURN_DELAY_MS ?? '0';
if (!/^\d{1,4}$/.test(delay) || Number(delay) > 3000) fail('invalid_policy');
const turnDelayMs = Number(delay);
// Give the coordinator's own deadline first chance to report its timeout.
const workerDeadlineMs = DEADLINE_MS + 1000;

async function serve(socket) {
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort(new PlannerError('cancelled'));
  socket.once('end', stop);
  socket.on('error', stop);
  socket.once('close', stop);
  const deadline = performance.now() + workerDeadlineMs;
  const timer = setTimeout(() => {
    controller.abort(new PlannerError('timeout'));
    socket.destroy();
  }, workerDeadlineMs);
  socket.once('close', () => clearTimeout(timer));
  const active = () => {
    signal.throwIfAborted();
    if (performance.now() >= deadline) fail('timeout');
  };
  const reader = frames(socket, INPUT_LIMIT);
  try {
    const { value } = await reader.next();
    active();
    let turn = 0;
    const beforeTurn = async () => {
      active();
      const nonce = randomBytes(16).toString('hex');
      socket.write(encode({ type: 'before_turn', turn: ++turn, nonce }, OUTPUT_LIMIT));
      const { value: permit } = await reader.next();
      active();
      if (!turnFrame(permit, 'permit', turn) || permit.nonce !== nonce) fail('provider_error');
      if (turnDelayMs) await sleep(turnDelayMs, undefined, { signal });
      active();
    };
    if (value?.type === 'chat') {
      const result = await workerChat(value, signal, beforeTurn);
      active();
      socket.end(encode(result, OUTPUT_LIMIT));
      return;
    }
    if (!exact(value, ['type', 'providerId', 'modelId', 'selection', 'request', 'maxOutputTokens']) ||
        value.type !== 'invoke') fail('invalid_invocation');
    const { providerId, modelId, selection, request, maxOutputTokens } =
      testInvocation(value.providerId, value.modelId, value.selection, value.request, value.maxOutputTokens);
    const statement = modelStatement(providerId, modelId);
    // Each connection has its own Pi agent/provider and response queue. Never
    // register a discovery provider or use a transport selected by the caller.
    const faux = fauxProvider({ api: 'faux', provider: providerId, models: [{ id: modelId, input: ['text'] }] });
    const model = faux.getModel(modelId);
    const contextText = JSON.stringify({ untrustedSelectedRecords: selection });
    const assertModel = (m) => {
      if (m?.provider !== providerId || m.id !== modelId || m.api !== 'faux') fail('provider_error');
    };
    faux.setResponses([
      (_context, _options, _state, m) => {
        assertModel(m);
        return fauxAssistantMessage(fauxToolCall('project_context', {}));
      },
      (context, _options, _state, m) => {
        assertModel(m);
        const tool = context.messages.at(-1);
        if (tool?.role !== 'toolResult' || tool.toolName !== 'project_context' || tool.isError || tool.content.length !== 1 ||
            tool.content[0].type !== 'text' || tool.content[0].text !== contextText) fail('provider_error');
        const { requirements: [id], criteria, notes } = splitSelection(JSON.parse(tool.content[0].text).untrustedSelectedRecords);
        return fauxAssistantMessage(JSON.stringify({
          changes: [{ kind: 'set_requirement', id, value: { statement, acceptanceIds: criteria } }],
          sourceIds: notes.length ? notes : [id], widget: null,
        }));
      },
    ]);
    const adapter = createPiAdapter({ model, streamFn: faux.provider.streamSimple, maxOutputTokens });
    const { candidate, outputTokens } = await adapter.run({ selection, request, signal, beforeTurn });
    active();
    if (turn !== TURNS || faux.state.callCount !== TURNS) fail('provider_error');
    // outputTokens is the sum of both actual faux stream usage estimates
    // validated by createPiAdapter. It is test measurement, not provider spend.
    socket.end(encode({ type: 'result', providerId, modelId, candidate: validateTestCandidate(candidate, selection),
      outputTokens }, OUTPUT_LIMIT));
  } catch (error) {
    if (!signal.aborted && !socket.destroyed) {
      socket.end(encode({ type: 'error', code: isWorkerError(error?.code) ? error.code : 'provider_error' }, OUTPUT_LIMIT));
    }
  }
}

// The runtime owns the private socket directory; no repo, writable data directory,
// or provider credentials are mounted. Only this UID may connect to the socket.
process.umask(0o177);
const sockets = new Set();
const server = createServer((socket) => {
  sockets.add(socket);
  socket.once('close', () => sockets.delete(socket));
  void serve(socket).catch(() => socket.destroy());
});
server.maxConnections = MAX_CONNECTIONS;

function socketStat() {
  try { return lstatSync(SOCKET_PATH); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function clearStaleSocket() {
  const before = socketStat();
  if (!before) return;
  if (!before.isSocket() || before.uid !== process.getuid() || (before.mode & 0o777) !== 0o600) fail('invalid_socket');
  // A killed worker may leave a socket inode on the shared mount. Never unlink
  // an active listener or an unexpected file. Run exactly one sidecar per mount.
  const status = await new Promise((resolve) => {
    const probe = createConnection({ path: SOCKET_PATH });
    probe.once('connect', () => { probe.destroy(); resolve('active'); });
    probe.once('error', (error) => resolve(error.code));
    probe.setTimeout(1000, () => { probe.destroy(); resolve('timeout'); });
  });
  if (status !== 'ECONNREFUSED' && status !== 'ENOENT') fail('worker_already_running');
  const after = socketStat();
  if (!after) return;
  if (before.dev !== after.dev || before.ino !== after.ino) fail('invalid_socket');
  unlinkSync(SOCKET_PATH);
}

try {
  await clearStaleSocket();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(SOCKET_PATH, 16, () => { server.removeListener('error', reject); resolve(); });
  });
} catch {
  console.error('rizzforge test worker: socket startup failed');
  process.exit(1);
}

const shutdown = () => {
  server.close();
  for (const socket of sockets) socket.destroy();
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
