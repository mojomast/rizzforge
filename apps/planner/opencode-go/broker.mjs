import { createServer } from 'node:http';
import { chmod, lstat, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { allowanceBound, BrokerError, effectivePolicy, exact, fail, LEDGER, loadSecrets, matchGrant, MAX_TIME, SOCKET,
  consumeGrant, lockSelector, readSelector, validateBinding, validateEntitlement, session } from './broker-security.mjs';
import { readBounded, upstream } from './broker-transport.mjs';
import { prepareChat, relaySseCodes, strictJSON, validatedStream } from './broker-wire.mjs';

const MAX_BODY = 12 * 1024;
const errors = Object.freeze({
  ...Object.fromEntries(relaySseCodes.map(code=>[code,502])),
  go_unavailable: 503, go_invalid_request: 400, go_grant_denied: 403, go_grant_consumed: 409,
  go_grant_binding_stale: 409,
  go_credential_missing: 503, go_invalid_key: 403, go_rate_limited: 429,
  go_entitlement: 403, go_allowance: 429, go_upstream: 502, go_invalid_usage: 502, go_timeout: 504,
});
const json = (text, code) => {
  try { return strictJSON(text); } catch { fail(code); }
};

function assertLive(signal, deadline) {
  signal.throwIfAborted();
  if (performance.now() >= deadline) fail('go_timeout');
}

// This dependency seam is used only by local synthetic tests. The entrypoint
// below accepts no runtime overrides and always uses the real fixed transport.
export function createBroker({ secrets = loadSecrets, ledger = LEDGER, transport = upstream } = {}) {
  const server = createServer({ maxHeaderSize: 4096, headersTimeout: 5000, requestTimeout: MAX_TIME,
    connectionsCheckingInterval: 1000, keepAliveTimeout: 1 }, async (req, res) => {
    const started = performance.now();
    const controller = new AbortController();
    const { signal } = controller;
    const stop = () => { if (!res.writableFinished) controller.abort(new BrokerError('go_unavailable')); };
    res.once('close', stop);
    req.once('aborted', stop);
    const timeout = () => controller.abort(new BrokerError('go_timeout'));
    let timer = setTimeout(() => { timeout(); req.destroy(); }, MAX_TIME);
    let unlock;
    res.setHeader('connection', 'close');
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    try {
      const length = req.headers['content-length'];
      if (req.method !== 'POST' || req.url !== '/chat' || req.headers['content-type'] !== 'application/json' ||
          req.headers['content-encoding'] != null || req.headers['transfer-encoding'] != null ||
          typeof length !== 'string' || !/^[1-9][0-9]{0,4}$/.test(length) || Number(length) > MAX_BODY) fail('go_invalid_request');
      let raw;
      try { raw = await readBounded(req, MAX_BODY); } catch { fail('go_invalid_request'); }
      const input = json(raw, 'go_invalid_request');
      if (!exact(input, ['binding', 'body'])) fail('go_invalid_request');
      const { binding } = input;
      validateBinding(binding);
      const { key, grant, selected } = await secrets();
      const policy = effectivePolicy(matchGrant(grant, binding, key, Date.now()), Object.hasOwn(binding, 'baseRevision'));
      const assertGrantLive = () => {
        if (Date.now() >= policy.expiresAt) fail('go_grant_denied');
        if (selected !== undefined && selected !== readSelector()) fail('go_grant_binding_stale');
      };
      const deadline = started + policy.maxDurationMs;
      assertLive(signal, deadline);
      clearTimeout(timer);
      timer = setTimeout(timeout, Math.max(1, deadline - performance.now()));

      const body = prepareChat(input.body, binding, policy);
      const worstAllowance = allowanceBound(policy);
      if (worstAllowance > policy.maxAllowanceUSD) fail('go_allowance');
      assertLive(signal, deadline);
      if (selected !== undefined) {
        unlock = lockSelector();
        if (!unlock) fail('go_grant_binding_stale');
        // Read again under the lock: loading secrets or preparing this request
        // may have overlapped a rotation. Release only after transport ends.
        assertGrantLive();
        assertLive(signal, deadline);
      }
      // Consume even for a failed preflight: one authorized attempt, no retries.
      const settle = await consumeGrant(ledger, binding.grantId, binding.turnId, policy);
      assertLive(signal, deadline);
      assertGrantLive();
      const authenticated = { key, sessionId: session(binding, key), signal };
      const meters = json(await transport.usage(authenticated), 'go_entitlement');
      assertLive(signal, deadline);
      validateEntitlement(meters, worstAllowance, Date.now());
      assertGrantLive();
      const graph = Object.hasOwn(binding, 'baseRevision');
      const stream = await transport.chat({ ...authenticated, body, graph });
      assertLive(signal, deadline);
      const result = validatedStream(stream, policy, worstAllowance, { graph });
      assertLive(signal, deadline);
      assertGrantLive();
      if (res.destroyed) return;
      // A fully verified receipt is the only reason to lower the reservation.
      // Commit before replying so the credit survives broker restart. If
      // validation/transport failed (including disconnect) we never reach here.
      if (settle) {
        await settle(result.allowance, () => {
          assertLive(signal, deadline);
          assertGrantLive();
          if (res.destroyed) fail('go_unavailable');
        });
        assertLive(signal, deadline);
        assertGrantLive();
        if (res.destroyed) return;
      }
      // Never expose a prefix or receipt until the entire response passed.
      res.writeHead(200, {
        'content-type': 'text/event-stream', 'content-length': Buffer.byteLength(result.sse),
        'x-rizzforge-go-input-tokens': String(result.inputTokens), 'x-rizzforge-go-output-tokens': String(result.outputTokens),
        'x-rizzforge-go-billing-source': result.billingSource, 'x-rizzforge-go-allowance': String(result.allowance),
      });
      res.end(result.sse);
    } catch (e) {
      if (res.destroyed || res.headersSent) return;
      const cause = signal.aborted ? signal.reason : e;
      const code = cause instanceof BrokerError && Object.hasOwn(errors, cause.message) ? cause.message : 'go_upstream';
      res.writeHead(errors[code], { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code }));
    } finally {
      unlock?.();
      clearTimeout(timer);
      req.removeListener('aborted', stop);
      res.removeListener('close', stop);
    }
  });
  server.maxConnections = 8;
  server.maxRequestsPerSocket = 1;
  // A client never negotiates expectations or other HTTP modes on this socket.
  const invalid = (_, res) => {
    res.writeHead(400, { 'connection': 'close', 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end('{"code":"go_invalid_request"}');
  };
  server.on('checkContinue', invalid);
  server.on('checkExpectation', invalid);
  server.on('upgrade', (_, sock) => sock.destroy());
  server.on('connect', (_, sock) => sock.destroy());
  return server;
}

export async function listenBroker(server, path = SOCKET) {
  const dir = await lstat(dirname(path));
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o0022) !== 0) fail('go_unavailable');
  // No implicit stale-socket deletion: never disrupt a running instance or
  // follow attacker-controlled names. The stack owns the ephemeral runtime dir.
  const previousUmask = process.umask(0o117);
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => { server.removeListener('error', reject); resolve(); });
    });
  } finally {
    process.umask(previousUmask);
  }
  try {
    await chmod(path, 0o660);
  } catch (e) {
    server.close();
    await unlink(path).catch(() => {});
    throw e;
  }
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 2) fail('go_unavailable');
    const server = await listenBroker(createBroker());
    for (const name of ['SIGTERM', 'SIGINT']) process.once(name, () => {
      server.close();
      server.closeAllConnections();
    });
  } catch {
    process.stderr.write('OpenCode Go broker unavailable\n');
    process.exitCode = 1;
  }
}
