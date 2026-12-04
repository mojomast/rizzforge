import { createConnection } from 'node:net';
import { exact, fail, PlannerError } from '../../planner/domain.mjs';
import { chatInvocation, chatResult } from '../../planner/test-worker/chat-protocol.mjs';
import { encode, frames, INPUT_LIMIT, OUTPUT_LIMIT, SOCKET_PATH, turnFrame, isWorkerError } from '../../planner/test-worker/protocol.mjs';
import { GRAPH_CONTROL_BYTES, GRAPH_RESULT_BYTES } from '../../planner/opencode-go/graph-plan-wire.mjs';
import { strictJSON } from '../../planner/opencode-go/broker-wire.mjs';

async function* graphFrames(socket, state) {
  const buffer = Buffer.allocUnsafe(GRAPH_RESULT_BYTES);
  let size = 0;
  for await (const chunk of socket) {
    let offset = 0;
    while (offset < chunk.length) {
      if (state.terminal) fail('relay_double_terminal');
      const newline = chunk.indexOf(10, offset);
      const end = newline < 0 ? chunk.length : newline;
      const bytes = end - offset;
      if (size + bytes > (state.permitted ? GRAPH_RESULT_BYTES : GRAPH_CONTROL_BYTES)) {
        fail(state.permitted ? 'relay_result_too_large' : 'relay_frame_before_permit');
      }
      chunk.copy(buffer, size, offset, end);
      size += bytes;
      if (newline < 0) break;
      let frame;
      try { frame = strictJSON(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, size))); }
      catch { fail('relay_invalid_frame'); }
      offset = end + 1;
      // A result pipelined behind before_turn is still before the permit.
      if (!state.permitted && turnFrame(frame, 'before_turn', 1) && offset < chunk.length) fail('relay_frame_before_permit');
      size = 0;
      yield frame;
    }
  }
  if (size) fail('relay_eof_before_result');
}

// The coordinator supplies a bounded lease and joins the gate before reusing
// its DB connection. Never accept a result before permit, or before clean EOF.
export function runChatWorker({ providerId, modelId, text, signal, beforeTurn }) {
  return exchangeChat({ path: SOCKET_PATH, invocation: chatInvocation(providerId, modelId, text), signal, beforeTurn,
    result: frame => chatResult(frame, providerId, modelId, text), isError: isWorkerError });
}

export async function exchangeChat({ path, invocation, signal, beforeTurn, result, isError, graph = false }) {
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
    const state = { permitted: false };
    for await (const frame of graph ? graphFrames(socket, state) : frames(socket, OUTPUT_LIMIT)) {
      signal.throwIfAborted();
      if (state.terminal) fail('provider_error');
      if (!state.permitted && turnFrame(frame, 'before_turn', 1)) {
        await Promise.race([beforeTurn(), closed]);
        signal.throwIfAborted();
        if (graph && socket.readableLength) fail('relay_frame_before_permit');
        if (socket.readableEnded || socket.destroyed) fail(graph ? 'relay_eof_before_result' : 'provider_error');
        socket.write(encode({ type: 'permit', turn: 1, nonce: frame.nonce }, INPUT_LIMIT));
        state.permitted = true;
      } else if (exact(frame, ['type', 'code']) && frame.type === 'error' && isError(frame.code)) {
        state.terminal = frame;
      } else if (state.permitted) {
        if (graph && !['go_result', 'graph_plan', 'graph_plan_error'].includes(frame?.type)) fail('relay_frame_after_permit');
        state.terminal = result(frame);
      } else fail(graph ? 'relay_frame_before_permit' : 'provider_error');
    }
    signal.throwIfAborted();
    const { terminal } = state;
    if (!terminal || !socket.readableEnded) fail(graph ? 'relay_eof_before_result' : 'provider_error');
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
