import { createConnection } from 'node:net';
import { exact, fail, PlannerError } from '../../planner/domain.mjs';
import {
  DEADLINE_MS, encode, frames, inRange, INPUT_LIMIT, isWorkerError, MAX_OUTPUT_TOKENS,
  OUTPUT_LIMIT, SOCKET_PATH, testInvocation, TURNS, turnFrame, validateTestCandidate,
} from '../../planner/test-worker/protocol.mjs';

/** Internal coordinator only. beforeTurn must reject unless this exact turn remains authorized. */
export async function runTestWorker({ providerId, modelId, selection, request, signal, beforeTurn,
  maxOutputTokens = MAX_OUTPUT_TOKENS }) {
  if (!(signal instanceof AbortSignal) || typeof beforeTurn !== 'function') fail('invalid_invocation');
  const abortReason = () => signal.reason instanceof Error && signal.reason.name !== 'AbortError' ?
    signal.reason : new PlannerError('cancelled');
  if (signal.aborted) throw abortReason();
  const input = testInvocation(providerId, modelId, selection, request, maxOutputTokens);
  const wire = encode(input, INPUT_LIMIT);
  const deadline = performance.now() + DEADLINE_MS;
  const socket = createConnection({ path: SOCKET_PATH });
  const { promise: closed, resolve: wake } = Promise.withResolvers();
  let stopped;
  const stop = (reason) => {
    stopped ??= reason;
    wake();
    socket.destroy();
  };
  const cancel = () => stop(abortReason());
  const timeout = () => stop(new PlannerError('timeout'));
  const active = () => {
    if (signal.aborted) cancel();
    if (performance.now() >= deadline) timeout();
    if (stopped) throw stopped;
  };
  // `end` can precede `close`. Wake a stuck coordinator callback on either;
  // after a terminal frame we separately require a clean remote EOF.
  socket.once('end', wake);
  socket.once('close', wake);
  socket.on('error', () => stop(new PlannerError('provider_error')));
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(timeout, DEADLINE_MS);
  try {
    active();
    socket.write(wire);
    let turn = 0;
    let terminal;
    for await (const frame of frames(socket, OUTPUT_LIMIT)) {
      active();
      if (terminal) fail('provider_error');
      if (turn < TURNS && turnFrame(frame, 'before_turn', turn + 1)) {
        turn++;
        await Promise.race([Promise.resolve().then(() => { active(); return beforeTurn(); }), closed]);
        active();
        if (socket.readableEnded || socket.destroyed) fail('provider_error');
        socket.write(encode({ type: 'permit', turn, nonce: frame.nonce }, INPUT_LIMIT));
      } else if (exact(frame, ['type', 'code']) && frame.type === 'error' && isWorkerError(frame.code)) {
        terminal = frame;
      } else if (turn === TURNS && exact(frame, ['type', 'providerId', 'modelId', 'candidate', 'outputTokens']) &&
          frame.type === 'result' && frame.providerId === providerId && frame.modelId === modelId) {
        terminal = frame;
      } else fail('provider_error');
    }
    active();
    if (!terminal || !socket.readableEnded) fail('provider_error');
    if (terminal.type === 'error') fail(terminal.code);
    if (!inRange(terminal.outputTokens, 1, maxOutputTokens * TURNS)) fail('budget_exceeded');
    return { candidate: validateTestCandidate(terminal.candidate, input.selection), outputTokens: terminal.outputTokens };
  } catch (error) {
    throw stopped ?? error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
    socket.destroy();
    await closed;
  }
}
