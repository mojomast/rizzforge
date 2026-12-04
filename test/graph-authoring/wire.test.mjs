import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { goResult, runGoChat } from '../../apps/api/pi/go-client.mjs';
import { createBroker, listenBroker } from '../../apps/planner/opencode-go/broker.mjs';
import { allowanceBound } from '../../apps/planner/opencode-go/broker-security.mjs';
import { validatedStream } from '../../apps/planner/opencode-go/broker-wire.mjs';
import { graphPromptHeader } from '../../apps/planner/opencode-go/models.mjs';
import { createGoWorker } from '../../apps/planner/opencode-go/worker-server.mjs';

const baseRevision = 47;
const compact = { summary: 'Review in stages.', ops: [
  ['c', 'r', 'requirement', 'Review', 'Require review.'],
  ['c', 'a', 'acceptance', 'Checks pass', 'Require green checks.'],
  ['u', 'existing', 'New title', 'Updated statement.'],
  ['+', 'verifies', 'a', 'r'],
  ['-', 'decorative', 'old1', 'old2'],
] };
const graphPlan = { baseRevision, summary: compact.summary, operations: [
  { action: 'createArtifact', ref: 'r', type: 'requirement', title: 'Review', text: 'Require review.' },
  { action: 'createArtifact', ref: 'a', type: 'acceptance', title: 'Checks pass', text: 'Require green checks.' },
  { action: 'updateArtifact', id: 'existing', title: 'New title', text: 'Updated statement.' },
  { action: 'addEdge', type: 'verifies', from: 'a', to: 'r' },
  { action: 'removeEdge', type: 'decorative', from: 'old1', to: 'old2' },
] };
const ordinaryPrompt = 'Return {"summary":"...","ops":[["c","r","requirement","title","text"]]} or plain prose.\nDraft a review plan.  ';
const prompt = `rizzforge graph-plan v1 @ ${baseRevision}\n` + ordinaryPrompt;
const receipt = { inputTokens: 250, outputTokens: 490, billingSource: 'go', allowance: 0.004 };
const binding = { kind: 'graph_plan', baseRevision };
const hash = text => createHash('sha256').update(text).digest('hex');
const iso = offset => new Date(Date.now() + offset).toISOString();
const model = 'deepseek-v4.1-flash';
const event = (choices, extra) => `data: ${JSON.stringify({ id: 'synthetic', model, choices, ...extra })}\n\n`;
const delta = (fields, finish_reason = null, extra) => event([{ index: 0, delta: fields, finish_reason }], extra);
function response({ text = JSON.stringify(compact), layout = 'inline', output = receipt.outputTokens,
  reason = 'stop', cost = 0, total = 250 + output } = {}) {
  const usage = { cost, prompt_tokens: 250, completion_tokens: output, total_tokens: total,
    opencode: { billing_source: 'go', allowance: 0.004, list_cost: 0.005,
      tokens: { input: 250, output, reasoning: 270, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 } } };
  const thought = Array.from({ length: 160 }, () => delta({ reasoning_content: 'Internal.' })).join('');
  const content = [...text.matchAll(/.{1,5}/gs)].map(([part]) => delta({ content: part })).join('');
  const finish = layout === 'inline' ? delta({}, reason, { usage }) : delta({}, reason) +
    (layout === 'split' ? event([], { usage }) : '');
  return thought + content + finish + (layout === 'interrupted' ? '' : 'data: [DONE]\n\n');
}

async function fixture(t, stream, authorizedText = prompt) {
  const dir = await mkdtemp(join(tmpdir(), 'rfgraphwire-'));
  const ledger = join(dir, 'ledger');
  await mkdir(ledger, { mode: 0o700 });
  const brokerSocketPath = join(dir, 'broker.sock'), workerPath = join(dir, 'worker.sock');
  const key = randomBytes(32).toString('hex');
  const grant = { workspaceId: 'workspace1', projectId: 'project1', actorId: 'owner1', profileId: 'profile1',
    profileRevision: 1, configRevision: 2, grantId: 'grant1', modelId: model, promptSha256: hash(authorizedText),
    expiresAt: iso(180_000), policy: { dedicatedAccount: true, extraUsageDisabled: true, creditSpendingDisabled: true,
      autoRefillDisabled: true, balanceUSD: 0, verifiedAt: iso(-1000), keySha256: hash(key), maxAllowanceUSD: 0.014,
      worstInputUSDPerMTok: 3, worstOutputUSDPerMTok: 15, maxRequests: 1, maxInputTokens: 2048,
      maxOutputTokens: 512, maxDurationMs: 30_000 } };
  const calls = [];
  let preflights = 0;
  const broker = await listenBroker(createBroker({ ledger, secrets: async () => ({ key, grant }), transport: {
    usage: async () => {
      preflights++;
      return JSON.stringify({ usage: Object.fromEntries(['rolling', 'weekly', 'monthly'].map(name =>
        [name, { status: 'ok', percent: 1, resetsAt: iso(300_000) }])) });
    },
    chat: async ({ body }) => { calls.push(JSON.parse(body)); return stream; },
  } }), brokerSocketPath);
  const { server, shutdown } = createGoWorker({ brokerSocketPath });
  t.after(async () => {
    const closed = [once(broker, 'close'), once(server, 'close')];
    shutdown(); broker.close(); broker.closeAllConnections();
    await Promise.all(closed);
    await rm(dir, { force: true, recursive: true });
  });
  await once(server.listen(workerPath), 'listening');
  let permits = 0;
  return { calls, permits: () => permits, preflights: () => preflights, attempt: () => {
    const db = new DatabaseSync(join(ledger, '.grant-ledger.sqlite3'), { readOnly: true });
    try { return db.prepare('SELECT charge FROM attempts').all().map(row => row.charge); }
    finally { db.close(); }
  }, ask: (plan_binding, text = authorizedText, turn = 'turn1') => runGoChat({
    row: { w: grant.workspaceId, p: grant.projectId, actor: grant.actorId, id: turn, go_grant_id: grant.grantId,
      profile: [grant.profileId, grant.profileRevision, '', 'opencode-go', model], config_revision: grant.configRevision,
      plan_binding }, text, signal: new AbortController().signal, beforeTurn: async () => { permits++; },
  }, { path: workerPath }) };
}

test('a typed terminal frame is a contract error for Ask, legacy Plan, or a different revision', () => {
  const frame = { type: 'graph_plan', ...graphPlan, ...receipt };
  assert.deepEqual(goResult(frame, prompt, baseRevision), { graphPlan, ...receipt });
  for (const revision of [undefined, baseRevision + 1, 0]) {
    assert.throws(() => goResult(frame, prompt, revision), { code: 'invalid_output' });
  }
  assert.throws(() => goResult({ ...frame, operations: [{ ...graphPlan.operations[0], ownedPaths: ['.'] }] }, prompt, baseRevision),
    { code: 'invalid_output' });
  assert.throws(() => goResult({ type: 'go_result', text: 'Prose only', graphPlan, ...receipt }, prompt, baseRevision),
    { code: 'invalid_output' });
  assert.throws(() => goResult({ ...frame, operations: Array(61).fill(graphPlan.operations[0]) }, prompt, baseRevision),
    { code: 'invalid_output' });
});

test('API accepts only closed, in-scope graph decline frames with validated receipts', () => {
  const frame = { type: 'graph_plan_error', baseRevision, graphError: 'invalid_graph_plan', opIndex: 0, ...receipt };
  assert.deepEqual(goResult(frame, prompt, baseRevision), { graphError: 'invalid_graph_plan', opIndex: 0, ...receipt });
  for (const revision of [undefined, baseRevision + 1]) {
    assert.throws(() => goResult(frame, prompt, revision), { code: 'invalid_output' });
  }
  for (const changes of [{ graphError: 'go_invalid_usage' }, { opIndex: -1 }, { opIndex: 60 }, { text: 'injected' },
    { billingSource: 'balance' }, { allowance: 0 }]) {
    assert.throws(() => goResult({ ...frame, ...changes }, prompt, baseRevision), { code: 'invalid_output' });
  }
  assert.throws(() => goResult({ ...frame, outputTokens: 8193 }, prompt, baseRevision), { code: 'budget_exceeded' });
});

test('real API/worker/broker path binds graph intent and revision; the exact user text is all that is sent', async t => {
  assert.equal(graphPromptHeader(baseRevision) + ordinaryPrompt, prompt);
  const f = await fixture(t, response());
  assert.deepEqual(await f.ask(binding), { graphPlan, ...receipt });
  assert.equal(f.permits(), 1);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.calls[0].messages[1], { role: 'user', content: prompt });
  assert.match(f.calls[0].messages[0].content, /proposal only/);
  assert.equal(f.calls[0].tools, undefined);
  assert.equal(f.calls[0].max_tokens, 512);
  assert(!Object.hasOwn(f.calls[0], 'baseRevision'));
});

test('identical compact text remains prose on an ordinary Ask and on the old Plan path', async t => {
  for (const [name, intent] of [['ask', undefined], ['legacy plan', { refs: [], sourceDigest: 'digest' }]]) {
    await t.test(name, async sub => {
      const f = await fixture(sub, response({ layout: 'split' }), ordinaryPrompt);
      assert.deepEqual(await f.ask(intent), { text: JSON.stringify(compact), ...receipt });
      assert.equal(f.calls[0].messages[1].content, ordinaryPrompt);
    });
  }
});

test('a valid exact digest cannot authorize a different mode or graph revision', async t => {
  for (const [name, intent, text] of [
    ['reserved header on Ask', undefined, prompt],
    ['reserved header on legacy Plan', { refs: [] }, prompt],
    ['graph mode on an ordinary grant', binding, ordinaryPrompt],
    ['graph mode with a different revision', { ...binding, baseRevision: baseRevision + 1 }, prompt],
    ['noncanonical graph header', binding, prompt.replace('@ 47', '@ 047')],
    ['graph header missing LF', binding, prompt.replace('\n', ' ')],
    ['reserved namespace on Ask', undefined, prompt.replace('v1', 'v2')],
  ]) {
    await t.test(name, async sub => {
      // Deliberately authorize these exact bytes. Rejection must come from
      // the binding/header check, before any upstream traffic or grant spend.
      const f = await fixture(sub, response(), text);
      await assert.rejects(f.ask(intent), { code: 'go_invalid_request' });
      assert.equal(f.preflights(), 0);
      assert.equal(f.calls.length, 0);
    });
  }
  await t.test('rejected mode and revision do not spend an otherwise valid grant', async sub => {
    const f = await fixture(sub, response());
    await assert.rejects(f.ask(undefined), { code: 'go_invalid_request' });
    await assert.rejects(f.ask({ ...binding, baseRevision: baseRevision + 1 }), { code: 'go_invalid_request' });
    assert.equal(f.preflights(), 0);
    assert.deepEqual(await f.ask(binding), { graphPlan, ...receipt });
  });
});

test('graph turn permits only prose fallback or closed tuples; exact grants and server revisions fail closed', async t => {
  await t.test('prose never carries a graph plan', async sub => {
    const text = `Please specify the merge policy. Example: ${JSON.stringify(compact)}`;
    const f = await fixture(sub, response({ text }));
    assert.deepEqual(await f.ask(binding), { text, ...receipt });
  });
  for (const [name, [text, opIndex]] of Object.entries({
    'malformed JSON': ['{"summary":"Draft","ops":['],
    'model-chosen revision': [JSON.stringify({ ...compact, baseRevision })],
    'escaped duplicate key': ['{"summary":"one","\\u0073ummary":"two","ops":[]}'],
    'tuple with extra metadata': [JSON.stringify({ summary: 'Draft', ops: [...compact.ops, ['c', 'r', 'requirement', 'title', 'text', ['path']]] }), 5],
    URL: [JSON.stringify({ summary: 'Draft', ops: [['c', 'r', 'requirement', 'Read https://example.invalid', 'text']] }), 0],
    markup: [JSON.stringify({ summary: 'Draft', ops: [['u', 'existing', '<b>Title</b>', 'text']] }), 0],
    control: [JSON.stringify({ summary: 'Draft', ops: [['u', 'existing', 'line\nbreak', 'text']] }), 0],
  })) {
    await t.test(`reject ${name} in a plan candidate`, async sub => {
      const f = await fixture(sub, response({ text }));
      assert.deepEqual(await f.ask(binding), { graphError: 'invalid_graph_plan', ...receipt,
        ...(opIndex === undefined ? {} : { opIndex }) });
    });
  }
  await t.test('no dispatch for forged revisions or one changed grant byte', async sub => {
    const f = await fixture(sub, response());
    for (const baseRevision of [undefined, 0, -1, '47']) {
      await assert.rejects(async () => f.ask({ kind: 'graph_plan', baseRevision }), { code: 'invalid_invocation' });
    }
    assert.equal(f.permits(), 0);
    await assert.rejects(f.ask(binding, prompt.trimEnd()), { code: 'go_grant_denied' });
    assert.equal(f.calls.length, 0);
    assert.deepEqual(await f.ask(binding), { graphPlan, ...receipt });
  });
});

test('long Go failure reproduction: finish, verified bounded billing and DONE are independent requirements', async t => {
  for (const [name, variant] of Object.entries({
    'stop missing usage': { layout: 'missing' }, 'interrupted transport': { layout: 'interrupted' },
    'usage exceeds ceiling': { output: 513 }, 'charged balance': { cost: 0.001 },
    'malformed JSON without verified usage': { layout: 'missing', text: '{"summary":' },
    'malformed JSON with inconsistent usage': { total: 739, text: '{"summary":' },
  })) {
    await t.test(name, async sub => {
      const f = await fixture(sub, response(variant));
      await assert.rejects(f.ask(binding), { code: ['missing','interrupted'].includes(variant.layout) ? 'relay_eof_before_usage' : 'go_invalid_usage' });
      assert.deepEqual(f.attempt(), [1382401]); // no capacity returned after an unverified turn
      await assert.rejects(f.ask(binding, prompt, 'turn2'), { code: 'go_grant_consumed' });
      assert.equal(f.calls.length, 1);
    });
  }
});

test('a capped graph completion supplies valid usage but no plan; ordinary chat behavior is unchanged', async t => {
  for (const [name, intent] of [['graph', binding], ['ask', undefined], ['legacy', { refs: [] }]]) {
    await t.test(name, async sub => {
      const f = await fixture(sub, response({ output: 512, reason: 'length' }), intent === binding ? prompt : ordinaryPrompt);
      if (intent === binding) assert.deepEqual(await f.ask(intent), { graphError: 'graph_plan_truncated', ...receipt, outputTokens: 512 });
      else await assert.rejects(f.ask(intent), { code: 'go_invalid_usage' });
    });
  }
});

test('diagnosis control: a length finish can pass billing verification without being a usable answer', () => {
  const policy = { modelId: model, maxInputTokens: 2048, maxOutputTokens: 512, maxAllowanceUSD: 0.014,
    worstInputUSDPerMTok: 3, worstOutputUSDPerMTok: 15 };
  const validate = variant => validatedStream(response(variant), policy, allowanceBound(policy));
  for (const layout of ['inline', 'split']) {
    const { sse, ...billed } = validate({ layout });
    assert.deepEqual(billed, receipt);
    assert.match(sse, /data: \[DONE\]\n\n$/);
  }
  assert.equal(validate({ output: 512, reason: 'length' }).outputTokens, 512);
  assert.throws(() => validate({ output: 513 }), /go_invalid_usage/);
  assert.throws(() => validate({ layout: 'missing' }), /go_invalid_usage/);
  assert.throws(() => validate({ layout: 'interrupted' }), /go_invalid_usage/);
});
