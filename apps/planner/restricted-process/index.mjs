import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { exact, fail, PlannerError, validateCandidate } from '../domain.mjs';
import { MODEL, TURNS, INPUT_LIMIT, OUTPUT_LIMIT, encode, frames, inRange, invocation, workerErrors } from './protocol.mjs';

// Only trusted boot code configures the bundle path. No bind list, executable,
// provider, shell, environment, or endpoint can be supplied by an invocation.
function launch(bundleDir) {
  const filter = openSync(join(bundleDir, 'seccomp.bpf'), 'r');
  try {
    return spawn('/usr/bin/prlimit', ['--as=2147483648', '--cpu=12', '--nofile=64', '--fsize=0', '--core=0', '--',
      '/usr/bin/bwrap', '--unshare-user', '--unshare-pid', '--unshare-net', '--unshare-ipc', '--unshare-uts',
      '--disable-userns', '--cap-drop', 'ALL', '--clearenv', '--die-with-parent', '--as-pid-1', '--new-session',
      '--ro-bind', join(bundleDir, 'root'), '/', '--dev-bind', '/dev/null', '/dev/null',
      '--dev-bind', '/dev/urandom', '/dev/urandom', '--chdir', '/app', '--seccomp', '3', '--',
      '/bin/node', '--max-old-space-size=96', '/app/restricted-process/worker.mjs'],
    { cwd: '/', env: {}, stdio: ['pipe', 'pipe', 'ignore', filter] });
  } finally { closeSync(filter); }
}

const abortCode = (signal) => signal.reason instanceof PlannerError &&
  ['cancelled', 'timeout', 'provider_error'].includes(signal.reason.code) ? signal.reason.code : 'cancelled';

/** Trusted boot only. Matches the durable service's internal adapter interface. */
export function createRestrictedPiAdapter({ bundleDir, maxOutputTokens = 768, timeoutMs = 5000 } = {}) {
  if (process.platform !== 'linux' || process.arch !== 'x64' || typeof bundleDir !== 'string' ||
      !isAbsolute(bundleDir) || !inRange(maxOutputTokens, 1, 4096) || !inRange(timeoutMs, 20, 15_000)) fail('invalid_policy');
  let busy = false;
  const reservation = maxOutputTokens * TURNS;
  return Object.freeze({ model: MODEL, reservation,
    async run({ selection, request, signal, beforeTurn = () => {} }) {
      if (!(signal instanceof AbortSignal) || typeof beforeTurn !== 'function') fail('invalid_invocation');
      if (signal.aborted) fail(abortCode(signal));
      const input = encode(invocation(selection, request, maxOutputTokens), INPUT_LIMIT);
      if (busy) fail('provider_error'); // one child per adapter; schedule before claiming jobs
      busy = true;
      let child, closed, timer, stopReason;
      const { promise: stopped, resolve: wake } = Promise.withResolvers();
      const deadline = performance.now() + timeoutMs;
      const kill = () => {
        if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      };
      const stop = (code) => {
        stopReason ??= new PlannerError(code);
        kill();
        wake();
      };
      const cancel = () => stop(abortCode(signal));
      const active = () => {
        if (!stopReason && signal.aborted) cancel();
        if (!stopReason && performance.now() >= deadline) stop('timeout');
        if (stopReason) throw stopReason;
      };
      try {
        child = launch(bundleDir);
        closed = new Promise((resolve) => child.once('close', (code) => resolve(code)));
        child.on('error', () => stop('provider_error'));
        child.stdin.on('error', () => stop('provider_error'));
        signal.addEventListener('abort', cancel, { once: true });
        timer = setTimeout(() => stop('timeout'), Math.max(0, deadline - performance.now()));
        active();
        child.stdin.write(input);
        let turn = 0;
        let terminal;
        for await (const frame of frames(child.stdout, OUTPUT_LIMIT)) {
          active();
          if (terminal) fail('provider_error');
          if (exact(frame, ['type', 'turn']) && frame.type === 'before_turn' && turn < TURNS && frame.turn === turn + 1) {
            turn++;
            await Promise.race([Promise.resolve().then(() => { active(); return beforeTurn(); }), stopped]);
            active();
            child.stdin.write(encode({ type: 'permit', turn }, INPUT_LIMIT));
          } else if ((exact(frame, ['type', 'candidate', 'outputTokens']) && frame.type === 'result' && turn === TURNS) ||
                     (exact(frame, ['type', 'code']) && frame.type === 'error' && workerErrors.has(frame.code))) {
            terminal = frame;
            child.stdin.end();
          } else fail('provider_error');
        }
        const code = await closed;
        active();
        if (code !== 0 || !terminal) fail('provider_error');
        if (terminal.type === 'error') fail(terminal.code);
        if (!inRange(terminal.outputTokens, 0, reservation)) fail('budget_exceeded');
        return { candidate: validateCandidate(terminal.candidate), outputTokens: terminal.outputTokens };
      } catch (error) {
        if (stopReason) throw stopReason;
        if (error instanceof PlannerError) throw error;
        fail('provider_error');
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        // On all failures (including host authorization), reap the launcher and
        // close the stdio pipes. Bubblewrap's parent-death chain kills its PID 1.
        kill();
        await closed;
        busy = false;
      }
    },
  });
}
