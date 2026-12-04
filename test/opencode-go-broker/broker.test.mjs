import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createBroker, listenBroker } from '../../apps/planner/opencode-go/broker.mjs';
import { loadSecrets, session } from '../../apps/planner/opencode-go/broker-security.mjs';
import { checkRemoteStatus, publicIPv4 } from '../../apps/planner/opencode-go/broker-transport.mjs';
import { strictJSON } from '../../apps/planner/opencode-go/broker-wire.mjs';

const hash = s => createHash('sha256').update(s).digest('hex');
const iso = delta => new Date(Date.now() + delta).toISOString();
const clone = structuredClone;
const fixture = (text = 'How should we review this change?') => {
  const key = randomBytes(32).toString('hex');
  const scoped = { grantId: 'grant-A', workspaceId: 'workspace-A', projectId: 'project-A', actorId: 'actor-A',
    profileId: 'profile-A', profileRevision: 1, configRevision: 2, modelId: 'kimi-k3', promptSha256: hash(text) };
  const policy = { dedicatedAccount: true, extraUsageDisabled: true, creditSpendingDisabled: true, autoRefillDisabled: true,
    balanceUSD: 0, verifiedAt: iso(-5000), keySha256: hash(key), maxAllowanceUSD: 0.014,
    worstInputUSDPerMTok: 3, worstOutputUSDPerMTok: 15, maxRequests: 1, maxInputTokens: 2048, maxOutputTokens: 512, maxDurationMs: 5000 };
  const body = { model: 'kimi-k3', stream: true, stream_options: { include_usage: true }, max_tokens: 512, messages: [
    { role: 'system', content: 'Give a short, plain-text collaboration suggestion. Do not take any actions. If the canvas preview tool is available, you may use it once with the exact user request (trim surrounding spaces) and no accompanying text.' },
    { role: 'user', content: text },
  ] };
  const meters = { usage: Object.fromEntries(['rolling', 'weekly', 'monthly'].map(name => [name, { status: 'ok', percent: 5, resetsAt: iso(300_000) }])) };
  return { key, grant: { ...scoped, policy, expiresAt: iso(180_000) }, payload: { binding: { ...scoped, turnId: 'turn-A' }, body }, meters };
};

const rawUsage = () => ({ prompt_tokens: 40, completion_tokens: 12, total_tokens: 52, cost: 0,
  opencode: { billing_source: 'go-plus', allowance: 0.0002, list_cost: 0.0003,
    tokens: { input: 35, output: 12, reasoning: 4, cache_read: 5, cache_write_5m: 0, cache_write_1h: 0 } } });
const event = (data, model = 'kimi-k3') => 'data: ' + JSON.stringify({ model, ...data }) + '\n\n';
const sse = (usage = rawUsage()) => event({ choices: [{ index: 0, delta: { content: 'Synthetic reply.' }, finish_reason: null }] }) +
  event({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + event({ choices: [], usage }) + 'data: [DONE]\n\n';

async function base(t, f = fixture()) {
  const dir = await mkdtemp(join(tmpdir(), 'rf-go-broker-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const ledger = join(dir, 'ledger');
  await mkdir(ledger, { mode: 0o700 });
  const socket = join(dir, 'broker.sock');
  const keyPath = join(dir, 'key'), grantPath = join(dir, 'grant');
  const events = [];
  const persist = async () => {
    await rm(keyPath, { force: true });
    await rm(grantPath, { force: true });
    await writeFile(keyPath, f.key + '\n', { mode: 0o400 });
    await writeFile(grantPath, JSON.stringify(f.grant) + '\n', { mode: 0o400 });
  };
  await persist();
  const start = async (overrides = {}) => {
    const transport = {
      usage: async ({ key, sessionId }) => {
        assert(key === f.key && /^[a-f0-9]{64}$/.test(sessionId));
        const db = new DatabaseSync(join(ledger, '.grant-ledger.sqlite3'), {readOnly:true});
        try { assert.equal(db.prepare('SELECT count(*) AS n FROM attempts WHERE grant_id=? AND turn_id=?').get(f.grant.grantId,f.payload.binding.turnId).n,1); }
        finally { db.close(); }
        events.push('GET');
        return JSON.stringify(f.meters);
      },
      chat: async ({ key, sessionId, body }) => {
        assert(key === f.key && /^[a-f0-9]{64}$/.test(sessionId));
        events.push('POST');
        const fixed = JSON.parse(body);
        assert.deepEqual(fixed, { ...f.payload.body, max_tokens: f.grant.policy.maxOutputTokens });
        return sse();
      }, ...overrides,
    };
    const server = await listenBroker(createBroker({ transport, ledger, secrets: () => loadSecrets(keyPath, grantPath) }), socket);
    t.after(() => { server.close(); server.closeAllConnections(); });
    return server;
  };
  return { ...f, ledger, socket, keyPath, grantPath, events, persist, start };
}

function openReq(socket, value, options = {}) {
  const body = typeof value === 'string' ? value : JSON.stringify(value);
  return request({ socketPath: socket, path: '/chat', method: 'POST', headers: {
    'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...options.headers,
  }, ...options.request }, options.response).end(body);
}
const ask = (socket, value, options) => new Promise((resolve, reject) => {
  openReq(socket, value, { ...options, response: res => {
    let body = '';
    res.setEncoding('utf8');
    res.on('data', s => { body += s; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    res.on('error', reject);
  } }).on('error', reject);
});
const denied = (res, code, status) => {
  assert.equal(res.status, status);
  assert.deepEqual(JSON.parse(res.body), { code });
  assert.equal(res.headers['x-rizzforge-go-billing-source'], undefined);
};

test('authentication, entitlement and throttling are distinct terminal preflight failures', async t => {
  for (const [status, code, localStatus] of [[401,'go_invalid_key',403],[403,'go_entitlement',403],[429,'go_rate_limited',429]]) {
    const b = await base(t);
    await b.start({usage: async () => checkRemoteStatus(status)});
    denied(await ask(b.socket, b.payload), code, localStatus);
    assert.deepEqual(b.events, []); // no inference POST
    denied(await ask(b.socket, b.payload), 'go_grant_consumed', 409);
  }
  const b = await base(t);
  await rm(b.keyPath);
  await b.start();
  denied(await ask(b.socket, b.payload), 'go_credential_missing', 503);
  assert.deepEqual(await readdir(b.ledger), []);
});

test('Unix HTTP: one authenticated GET and one POST; persist receipt before both; reject replay after restart', async t => {
  const b = await base(t);
  const server = await b.start();
  assert.equal((await lstat(b.socket)).mode & 0o777, 0o660);
  const [one, two] = await Promise.all([ask(b.socket, b.payload), ask(b.socket, b.payload)]);
  const [ok, lost] = one.status === 200 ? [one, two] : [two, one];
  assert.equal(ok.status, 200);
  assert.equal(ok.body, sse());
  assert.equal(ok.headers['x-rizzforge-go-input-tokens'], '40');
  assert.equal(ok.headers['x-rizzforge-go-output-tokens'], '12');
  assert.equal(ok.headers['x-rizzforge-go-billing-source'], 'go-plus');
  assert.equal(ok.headers['x-rizzforge-go-allowance'], '0.0002');
  denied(lost, 'go_grant_consumed', 409);
  await new Promise(resolve => server.close(resolve));
  await b.start();
  denied(await ask(b.socket, { ...b.payload, binding: { ...b.payload.binding, turnId: 'turn-B' } }), 'go_grant_consumed', 409);
  assert.deepEqual(b.events, ['GET', 'POST']);
  assert.deepEqual(await readdir(b.ledger), ['.grant-ledger.sqlite3']);
});

test('all exact scope, prompt hash, original body, and budget checks precede any network', async t => {
  const b = await base(t);
  await b.start();
  for (const field of ['grantId', 'workspaceId', 'projectId', 'actorId', 'profileId', 'profileRevision', 'configRevision', 'promptSha256']) {
    const p = clone(b.payload);
    p.binding[field] = typeof p.binding[field] === 'number' ? 33 : field === 'promptSha256' ? hash('other') : 'other';
    const stale = ['grantId','profileRevision','configRevision'].includes(field);
    denied(await ask(b.socket, p), stale ? 'go_grant_binding_stale' : 'go_grant_denied', stale ? 409 : 403);
  }
  for (const mutate of [p => { p.binding.turnId = '../ledger'; }, p => { p.binding.modelId = 'other'; },
    p => { p.body.messages[1].content += ' '; }, p => { p.body.messages[0].content = 'untrusted'; },
    p => { p.body.max_tokens = 500; }, p => { p.body.stream_options.include_usage = false; },
    p => { p.body.n = 2; }, p => { p.body.tools = []; }, p => { p.url = 'https://elsewhere.invalid'; }]) {
    const p = clone(b.payload);
    mutate(p);
    denied(await ask(b.socket, p), 'go_invalid_request', 400);
  }
  denied(await ask(b.socket, JSON.stringify(b.payload).replace('"stream":true', '"stream":false,"stream":true')), 'go_invalid_request', 400);
  b.grant.policy.maxAllowanceUSD = 0.005;
  await b.persist();
  denied(await ask(b.socket, b.payload), 'go_allowance', 429);
  assert.deepEqual(b.events, []);
  assert.deepEqual(await readdir(b.ledger), []);
});

test('fresh key-bound operator billing controls and private files are mandatory', async t => {
  const b = await base(t);
  await b.start();
  for (const [k, v] of Object.entries({ dedicatedAccount: false, extraUsageDisabled: false, creditSpendingDisabled: false,
    autoRefillDisabled: false, balanceUSD: 1, verifiedAt: iso(-172_800_000), maxRequests: 2, maxInputTokens: 2049,
    maxOutputTokens: 8193, maxDurationMs: 30_001, keySha256: hash('not actual key'), worstInputUSDPerMTok: 2,
    worstOutputUSDPerMTok: 14 })) {
    const original = b.grant.policy[k];
    b.grant.policy[k] = v;
    await b.persist();
    denied(await ask(b.socket, b.payload), 'go_grant_denied', 403);
    b.grant.policy[k] = original;
  }
  await b.persist();
  await chmod(b.keyPath, 0o440);
  denied(await ask(b.socket, b.payload), 'go_unavailable', 503);
  await chmod(b.keyPath, 0o400);
  await rm(b.grantPath);
  await symlink(b.keyPath, b.grantPath);
  denied(await ask(b.socket, b.payload), 'go_unavailable', 503);
  assert.deepEqual(b.events, []);
});

test('usage meter failure prevents the POST; the check is not a reusable reservation', async t => {
  for (const [{ status, percent, resetsAt }, code, http] of [
    [{ status: 'rate-limited', percent: 100, resetsAt: iso(10_000) }, 'go_allowance', 429],
    [{ status: 'ok', percent: 99, resetsAt: iso(10_000) }, 'go_allowance', 429],
    [{ status: 'ok', percent: '0', resetsAt: iso(10_000) }, 'go_entitlement', 403],
    [{ status: 'ok', percent: 0, resetsAt: iso(-10_000) }, 'go_entitlement', 403],
  ]) await t.test(`${code} ${status} ${typeof percent}`, async st => {
    const b = await base(st);
    b.meters.usage.rolling = { status, percent, resetsAt };
    await b.start();
    denied(await ask(b.socket, b.payload), code, http);
    denied(await ask(b.socket, b.payload), 'go_grant_consumed', 409);
    assert.deepEqual(b.events, ['GET']);
  });
});

test('invalid postflight withholds all bytes and attestation, but does not undo the POST', async t => {
  const variants = [
    ['missing usage', () => sse(null)], ['wrong model', () => sse().replace('"kimi-k3"', '"other"')],
    ['missing terminal sentinel', () => sse().replace('data: [DONE]\n\n', '')],
    ['duplicate usage', () => sse().replace('data: [DONE]', event({ choices: [], usage: rawUsage() }) + 'data: [DONE]')],
    ['duplicate JSON key', () => sse().replace('"cost":0', '"cost":1,"\\u0063ost":0')],
    ['nonzero balance', () => sse({ ...rawUsage(), cost: 0.00001 })],
    ['inconsistent usage', () => sse({ ...rawUsage(), completion_tokens: 6 })],
    ...Object.entries({ billing_source: 'balance', allowance: 0.1, estimated: true,
      tokens: { ...rawUsage().opencode.tokens, cache_read: 2048 },
    }).map(([field, data]) => [field, () => sse({ ...rawUsage(), opencode: { ...rawUsage().opencode, [field]: data } })]),
  ];
  for (const [name, produce] of variants) await t.test(name, async st => {
    const b = await base(st);
    await b.start({ chat: async () => { b.events.push('POST'); return produce(); } });
    denied(await ask(b.socket, b.payload), 'go_invalid_usage', 502);
    denied(await ask(b.socket, b.payload), 'go_grant_consumed', 409);
    assert.deepEqual(b.events, ['GET', 'POST']);
  });
});

test('caller disconnect aborts upstream and ambiguous POST cannot retry', async t => {
  const b = await base(t);
  let sent, aborted;
  const entered = new Promise(r => { sent = r; });
  const canceled = new Promise(r => { aborted = r; });
  await b.start({ chat: async ({ signal }) => {
    b.events.push('POST');
    sent();
    await once(signal, 'abort');
    aborted();
    return sse();
  } });
  const req = openReq(b.socket, b.payload, { response: () => assert.fail('response after disconnect') });
  req.on('error', () => {});
  await entered;
  req.destroy();
  await canceled;
  denied(await ask(b.socket, b.payload), 'go_grant_consumed', 409);
  assert.deepEqual(b.events, ['GET', 'POST']);
});

test('late result is never published even if transport ignores cancellation', async t => {
  const f = fixture();
  f.grant.policy.maxDurationMs = 200;
  const b = await base(t, f);
  await b.start({ chat: async () => { await new Promise(r => setTimeout(r, 210)); return sse(); } });
  denied(await ask(b.socket, b.payload), 'go_timeout', 504);
});

test('public IPv4 filter, key pseudonym scope, and duplicate parser', () => {
  for (const ip of ['::1', '::ffff:8.8.8.8', '0.0.0.0', '10.2.3.4', '100.64.0.1', '127.0.0.2', '169.254.169.254',
    '172.16.1.1', '192.0.0.1', '192.0.2.1', '192.168.4.3', '198.19.0.1', '203.0.113.1', '224.1.1.1', '255.255.255.255']) {
    assert.equal(publicIPv4(ip), false, ip);
  }
  assert.equal(publicIPv4('8.8.8.8'), true);
  const f = fixture(); const b = f.payload.binding;
  assert.equal(session(b, f.key), session({ ...b, turnId: 'another-turn', grantId: 'other', configRevision: 3 }, f.key));
  assert.notEqual(session(b, f.key), session({ ...b, workspaceId: 'other' }, f.key));
  assert.equal(strictJSON('{"a":[{"b":1},"b"]}').a[0].b, 1);
  assert.throws(() => strictJSON('{"a":[{"b":1,"\\u0062":2}]}'));
});
