import { createConnection } from 'node:net';
import { exact, fail, PlannerError } from '../../planner/domain.mjs';
import { chatInvocation, chatResult } from '../../planner/test-worker/chat-protocol.mjs';
import { encode, frames, INPUT_LIMIT, OUTPUT_LIMIT, SOCKET_PATH, turnFrame, isWorkerError } from '../../planner/test-worker/protocol.mjs';

// The coordinator supplies a bounded lease and joins the gate before reusing
// its DB connection. Never accept a result before permit, or before clean EOF.
export function runChatWorker({ providerId, modelId, text, signal, beforeTurn }) {
  return exchangeChat({ path: SOCKET_PATH, invocation: chatInvocation(providerId, modelId, text), signal, beforeTurn,
    result: frame => chatResult(frame, providerId, modelId, text), isError: isWorkerError });
}

export async function exchangeChat({ path, invocation, signal, beforeTurn, result, isError }) {
  const input = encode(invocation, INPUT_LIMIT);
  signal.throwIfAborted();
  const socket = createConnection({ path });
  const { promise: closed, resolve: wake } = Promise.withResolvers();
  const abort = () => { wake(); socket.destroy(); };
  socket.once('end', wake);
  socket.once('close', wake);
  socket.on('error', wake);
  signal.addEventListener('abort', abort, { once: true });
  try {
    socket.write(input);
    let permitted = false, terminal;
    for await (const frame of frames(socket, OUTPUT_LIMIT)) {
      signal.throwIfAborted();
      if (terminal) fail('provider_error');
      if (!permitted && turnFrame(frame, 'before_turn', 1)) {
        await Promise.race([beforeTurn(), closed]);
        signal.throwIfAborted();
        if (socket.readableEnded || socket.destroyed) fail('provider_error');
        socket.write(encode({ type: 'permit', turn: 1, nonce: frame.nonce }, INPUT_LIMIT));
        permitted = true;
      } else if (exact(frame, ['type', 'code']) && frame.type === 'error' && isError(frame.code)) {
        terminal = frame;
      } else if (permitted) {
        terminal = result(frame);
      } else fail('provider_error');
    }
    signal.throwIfAborted();
    if (!terminal || !socket.readableEnded) fail('provider_error');
    if (terminal.type === 'error') fail(terminal.code);
    return terminal;
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof PlannerError ? error : new PlannerError('pi_worker_unavailable');
  } finally {
    signal.removeEventListener('abort', abort);
    socket.destroy();
    await closed;
  }
}
