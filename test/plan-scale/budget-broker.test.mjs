import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createBroker, listenBroker } from '../../apps/planner/opencode-go/broker.mjs';
import { assertUnusedGrant, consumeGrant, matchGrant, sha256 } from '../../apps/planner/opencode-go/broker-security.mjs';
import { GO_GRAPH_SYSTEM_PROMPT, GO_MODEL_ID, GO_SYSTEM_PROMPT, graphPromptHeader } from '../../apps/planner/opencode-go/models.mjs';

const key = 'synthetic-only-no-provider';
const now = Date.now();
const iso = offset => new Date(now + offset).toISOString();
const ordinary = 'Draft a proposal.';
const graph = `${graphPromptHeader(3)}${ordinary}`;
const scope = { grantId: 'budget-test', workspaceId: 'ws', projectId: 'project', actorId: 'owner', profileId: 'profile',
  profileRevision: 1, configRevision: 1, modelId: GO_MODEL_ID };
const ordinaryWorst = 1382401;
const graphWorst = 12902401;

function grant(text, policy = {}) {
  return { ...scope, promptSha256: sha256(text), expiresAt: iso(120_000), policy: {
    dedicatedAccount: true, extraUsageDisabled: true, creditSpendingDisabled: true, autoRefillDisabled: true,
    balanceUSD: 0, verifiedAt: iso(-1_000), keySha256: sha256(key), maxAllowanceUSD: 0.14,
    worstInputUSDPerMTok: 3, worstOutputUSDPerMTok: 15, maxRequests: 1, maxInputTokens: 2048,
    maxOutputTokens: 512, maxDurationMs: 30_000, ...policy } };
}
const broad = { promptScope: 'any', maxRequests: 3, maxTotalAllowanceUSD: 0.134 };
const sse = (output, allowance = 0.0040000000001) => `data: ${JSON.stringify({ model: GO_MODEL_ID,
  choices: [{ index: 0, delta: { content: 'Draft' }, finish_reason: 'stop' }], usage: {
    cost: 0, prompt_tokens: 150, completion_tokens: output, total_tokens: 150 + output,
    opencode: { billing_source: 'go-plus', allowance, list_cost: 0.005,
      tokens: { input: 150, output, reasoning: output - 10, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 } },
  } })}\n\ndata: [DONE]\n\n`;

async function fixture(t, grant, reply) {
  const dir = await mkdtemp(join(tmpdir(), 'rf-plan-budget-'));
  const ledger = join(dir, 'ledger');
  const dbPath = join(ledger, '.grant-ledger.sqlite3');
  await mkdir(ledger, { mode: 0o700 });
  const socketPath = join(dir, 'broker.sock');
  let broker;
  const calls = [];
  const usage = () => JSON.stringify({ usage: Object.fromEntries(['rolling', 'weekly', 'monthly'].map(name =>
    [name, { status: 'ok', percent: 1, resetsAt: iso(300_000) }])) });
  async function start() {
    broker = await listenBroker(createBroker({ ledger, secrets: async () => ({ key, grant }), transport: { usage,
      chat: async ctx => {
        const body = JSON.parse(ctx.body);
        calls.push(body);
        return reply(body, ctx);
      },
    } }), socketPath);
  }
  async function stop() {
    if (!broker?.listening) return;
    const closed = once(broker, 'close');
    broker.close();
    broker.closeAllConnections();
    await closed;
    await rm(socketPath, { force: true });
  }
  t.after(async () => { await stop(); await rm(dir, { recursive: true, force: true }); });
  await start();
  return { calls, ledger, dbPath, restart: async () => { await stop(); await start(); },
    read: sql => { const db = new DatabaseSync(dbPath, { readOnly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } },
    request: (turnId, text, isGraph, maxTokens = isGraph ? 8192 : 512) => {
      const body = JSON.stringify({ binding: { ...scope, turnId, promptSha256: sha256(text), ...(isGraph ? { baseRevision: 3 } : {}) },
        body: { model: GO_MODEL_ID, messages: [{ role: 'system', content: isGraph ? GO_GRAPH_SYSTEM_PROMPT : GO_SYSTEM_PROMPT },
          { role: 'user', content: text }], stream: true, stream_options: { include_usage: true }, max_tokens: maxTokens } });
      const req = request({ socketPath, method: 'POST', path: '/chat', headers: { 'content-type': 'application/json',
        'content-length': Buffer.byteLength(body) } });
      const result = (async () => {
        const [res] = await once(req, 'response');
        const chunks = [];
        for await (const part of res) chunks.push(part);
        const text = Buffer.concat(chunks).toString();
        return res.statusCode === 200 ? 'verified' : JSON.parse(text).code;
      })();
      req.end(body);
      return { req, result };
    },
  };
}

test('graph broker hard-caps upstream at the explicit grant limit and reserves that exact bound', async t => {
  for (const [cap, worst, output] of [[512, ordinaryWorst, 512], [3000, 5114401, 2713], [8192, graphWorst, 2713]]) {
    await t.test(`${cap} grant`, async t => {
      const f = await fixture(t, grant(graph, { maxOutputTokens: cap }), () => sse(output));
      assert.equal(await f.request('wrong-digest', `${graph}!`, true).result, 'go_grant_denied');
      assert.equal(await f.request('wrong-mode', graph, false).result, 'go_invalid_request');
      assert.equal(await f.request('wrong-cap', graph, true, 512).result, 'go_invalid_request');
      assert.equal(await f.request('real-turn', graph, true).result, 'verified');
      assert.equal(f.calls.length, 1);
      assert.equal(f.calls[0].max_tokens, cap);
      assert.equal(f.calls[0].messages[1].content, graph);
      assert.equal(f.read('SELECT charge FROM attempts')[0].charge, worst);
    });
  }
});

test('broad grant settles a verified receipt durably once and never lifts the attempt count or ordinary cap', async t => {
  let f;
  f = await fixture(t, grant(graph, { ...broad, maxOutputTokens: 8192 }), body => {
    assert.equal(f.read('SELECT sum(coalesce(used,charge)) AS n FROM attempts LEFT JOIN settlements USING (grant_id,turn_id)')[0].n,
      (f.calls.length - 1) * 400001 + (body.max_tokens === 8192 ? graphWorst : ordinaryWorst));
    return sse(body.max_tokens === 512 ? 100 : 2713);
  });
  assert.equal(await f.request('first', graph, true).result, 'verified');
  await f.restart();
  assert.equal(await f.request('first', graph, true).result, 'go_grant_consumed');
  assert.equal(await f.request('second', graph, true).result, 'verified');
  assert.equal(await f.request('third', ordinary, false).result, 'verified');
  assert.equal(await f.request('fourth', ordinary, false).result, 'go_grant_consumed');
  assert.deepEqual(f.calls.map(call => call.max_tokens), [8192, 8192, 512]);
  assert.equal(f.read('SELECT count(*) AS n FROM attempts')[0].n, 3);
  assert.deepEqual(f.read('SELECT used FROM settlements ORDER BY turn_id').map(r => r.used), [400001, 400001, 400001]);
  await assert.rejects(assertUnusedGrant(f.ledger, scope.grantId), { message: 'go_grant_consumed' });
});

test('the same settlement capability cannot release allowance twice or overwrite a receipt', async t => {
  const g = grant(ordinary, broad);
  const f = await fixture(t, g, () => sse(100));
  const settle = await consumeGrant(f.ledger, scope.grantId, 'once', matchGrant(g, g, key, now));
  await assert.rejects(settle(0), { message: 'go_invalid_usage' });
  await settle(0.0040000000001);
  await f.restart();
  await assert.rejects(settle(0.001), { message: 'go_grant_consumed' });
  assert.deepEqual(f.read('SELECT used FROM settlements').map(r => r.used), [400001]);
});

test('strict usage and disconnect failures never give quota back', async t => {
  for (const kind of ['over-cap', 'no-end', 'disconnect']) {
    await t.test(kind, async t => {
      let reached;
      const dispatched = new Promise(r => { reached = r; });
      let cancelled;
      const aborted = new Promise(r => { cancelled = r; });
      const maxOutputTokens = kind === 'over-cap' ? 8192 : 512;
      const budget = (kind === 'over-cap' ? graphWorst : ordinaryWorst) / 1e8;
      const g = grant(graph, { ...broad, maxTotalAllowanceUSD: budget, maxOutputTokens });
      const f = await fixture(t, g, async (_, { signal }) => {
        reached();
        if (kind === 'disconnect') await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        cancelled();
        return kind === 'over-cap' ? sse(8193) : kind === 'no-end' ? sse(100).replace('data: [DONE]\n\n', '') : sse(100);
      });
      const first = f.request('first', graph, true);
      if (kind === 'disconnect') {
        const failed = assert.rejects(first.result);
        await dispatched;
        first.req.destroy();
        await failed;
        await aborted;
      } else assert.equal(await first.result, 'go_invalid_usage');
      await f.restart();
      assert.equal(await f.request('second', graph, true).result, 'go_allowance');
      assert.equal(f.calls.length, 1);
    });
  }
});

test('populated pre-settlement SQLite attempts remain immutable and charged across the upgrade', async t => {
  const g = grant(ordinary, { ...broad, maxTotalAllowanceUSD: 0.031 });
  const f = await fixture(t, g, () => sse(100));
  const p = matchGrant(g, g, key, now);
  const db = new DatabaseSync(f.dbPath);
  const { chmod } = await import('node:fs/promises');
  await chmod(f.dbPath, 0o600);
  db.exec(`CREATE TABLE attempts (grant_id TEXT NOT NULL, turn_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
    charge INTEGER NOT NULL CHECK(charge>0), consumed_at TEXT NOT NULL, PRIMARY KEY(grant_id,turn_id)) STRICT, WITHOUT ROWID`);
  const insert = db.prepare('INSERT INTO attempts VALUES(?,?,?,?,?)');
  insert.run(scope.grantId, 'old-turn', p.fingerprint, ordinaryWorst, iso(-100));
  insert.run('old-pr15', 'old-large', 'frozen-policy', 96614401, iso(-99));
  db.close();
  assert.equal(await f.request('old-turn', ordinary, false).result, 'go_grant_consumed');
  assert.equal(await f.request('new-turn', ordinary, false).result, 'verified');
  await f.restart();
  // $0.01382401 + ceil($0.0040000000001) + $0.01382401 exceeds $0.031.
  assert.equal(await f.request('newer-turn', ordinary, false).result, 'go_allowance');
  assert.deepEqual(f.read("SELECT turn_id, charge, consumed_at FROM attempts WHERE turn_id LIKE 'old-%' ORDER BY turn_id")
    .map(row => ({ ...row })), [
    { turn_id: 'old-large', charge: 96614401, consumed_at: iso(-99) },
    { turn_id: 'old-turn', charge: ordinaryWorst, consumed_at: iso(-100) },
  ]);
});
