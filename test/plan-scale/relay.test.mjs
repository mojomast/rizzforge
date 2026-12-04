import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as unixServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runGoChat } from '../../apps/api/pi/go-client.mjs';
import { validatedStream } from '../../apps/planner/opencode-go/broker-wire.mjs';
import { createGoWorker } from '../../apps/planner/opencode-go/worker-server.mjs';
import { graphPromptHeader, GO_MODEL_ID } from '../../apps/planner/opencode-go/models.mjs';

const revision = 11;
const row = { profile: ['profile1', 3, null, 'opencode-go', GO_MODEL_ID], w: 'workspace1', p: 'project1', actor: 'actor1',
  id: 'turn1', config_revision: 2, go_grant_id: 'grant1', plan_binding: { kind: 'graph_plan', baseRevision: revision } };
const text = graphPromptHeader(revision) + 'Draft a synthetic project.';
const asFrame = item => `data: ${JSON.stringify(item)}\n\n`;
const chunk = (choices, extra) => ({ id: 'fixture', model: GO_MODEL_ID, choices, ...extra });
const delta = (value, finish_reason = null) => chunk([{ index: 0, delta: value, finish_reason }]);
const usage = (output = 2713) => ({ prompt_tokens: 100, completion_tokens: output, total_tokens: 100 + output, cost: 0,
  opencode: { billing_source: 'go', list_cost: 0.01, allowance: 0.001,
    tokens: { input: 100, output, reasoning: output - 100, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 } } });
const done = 'data: [DONE]\n\n';
const wire = events => events.map(asFrame).join('') + done;

function visiblePlan(bytes = 4368) {
  const ops = [];
  for (let i = 0; i < 7; i++) {
    ops.push(['c', `r${i}`, 'requirement', `Requirement ${i}`, 'Implement the synthetic requirement.'],
      ['c', `a${i}`, 'acceptance', `Criterion ${i}`, 'Run the synthetic check.'],
      ['c', `w${i}`, 'work_package', `Package ${i}`, 'Verify and hand off the synthetic work.'],
      ['+', 'verifies', `a${i}`, `r${i}`], ['+', 'implements', `w${i}`, `r${i}`]);
  }
  for (let i = 1; i <= 6; i++) ops.push(['+', 'depends_on', `w${i}`, `w${Math.floor((i - 1) / 2)}`]);
  ops.push(['+', 'depends_on', 'w6', 'w3'], ['+', 'depends_on', 'w5', 'w2']);
  const compact = () => JSON.stringify({ summary: 'Synthetic plan', ops });
  const pad = bytes - compact().length;
  ops[0][4] += 'x'.repeat(Math.ceil(pad / 2));
  ops[5][4] += 'x'.repeat(Math.floor(pad / 2));
  return compact();
}

function scaleStream({ bytes = 165313, visible = visiblePlan(), output = 2713 } = {}) {
  const events = Array.from({ length: 1171 }, () => delta({ reasoning_content: '' }));
  events.push(delta({ content: visible }), { ...delta({}, 'stop'), usage: usage(output) });
  let pad = bytes - Buffer.byteLength(wire(events));
  for (let i = 0; i < 1171; i++) {
    const count = Math.ceil(pad / (1171 - i));
    events[i].choices[0].delta.reasoning_content = 'x'.repeat(count);
    pad -= count;
  }
  return wire(events);
}

async function replay(t, source, { raw = false, output = 2713, ordinary = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'rfgo-scale-'));
  const saved = join(dir, 'saved.sse');
  await writeFile(saved, source);
  const workerPath = join(dir, 'worker.sock');
  const brokerSocketPath = join(dir, 'broker.sock');
  let attempts = 0;
  const broker = createServer(async (req, res) => {
    attempts++;
    for await (const _ of req) { /* discard sealed request */ }
    try {
      const sse = await readFile(saved, 'utf8');
      const verified = raw ? { sse, outputTokens: output, inputTokens: 100, billingSource: 'go', allowance: 0.001 } :
        validatedStream(sse, { modelId: GO_MODEL_ID, maxInputTokens: 2048, maxOutputTokens: 8192, maxAllowanceUSD: 1 }, 1, { graph: !ordinary });
      res.writeHead(200, { 'content-type': 'text/event-stream', 'x-rizzforge-go-input-tokens': verified.inputTokens,
        'x-rizzforge-go-output-tokens': verified.outputTokens, 'x-rizzforge-go-billing-source': verified.billingSource,
        'x-rizzforge-go-allowance': verified.allowance }).end(verified.sse);
    } catch (error) {
      res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ code: error.message }));
    }
  });
  const { server, shutdown } = createGoWorker({ brokerSocketPath });
  await Promise.all([once(broker.listen(brokerSocketPath), 'listening'), once(server.listen(workerPath), 'listening')]);
  try {
    return await runGoChat({ row: ordinary ? { ...row, plan_binding: null } : row, text: ordinary ? 'Short chat.' : text,
      signal: new AbortController().signal, beforeTurn: async () => {} }, { path: workerPath });
  } finally {
    const closed = [once(server, 'close'), once(broker, 'close')];
    shutdown();
    broker.close();
    broker.closeAllConnections();
    await Promise.all(closed);
    await rm(dir, { recursive: true, force: true });
    assert.equal(attempts, 1, 'one broker dispatch, never retry');
  }
}

test('saved synthetic SSE matches measured dimensions and yields all 43 operations over Unix', async t => {
  const sse = scaleStream();
  assert.equal(visiblePlan().length, 4368);
  assert.equal(Buffer.byteLength(sse), 165313);
  assert.equal(sse.split('\n\n').length - 2, 1173);
  const result = await replay(t, sse);
  t.diagnostic(`outcome=${result.graphError ?? 'graph_plan'}`);
  assert.equal(result.outputTokens, 2713);
  assert.equal(result.graphPlan?.operations.length, 43);
});

test('saved-byte bisect distinguishes incomplete prefixes, complete replay and oversized stream', async t => {
  const sse = scaleStream();
  const pairs = [[64, 'relay_eof_before_usage'], [128, 'relay_eof_before_usage'], [256, 'graph_plan'], [512, 'relay_sse_too_large']];
  const outcomes = [];
  for (const [kib] of pairs) {
    const body = kib === 512 ? scaleStream({ bytes: kib * 1024 }) : sse.slice(0, kib * 1024);
    try { const result = await replay(t, body); outcomes.push(result.graphError ?? 'graph_plan'); }
    catch (err) { outcomes.push(err.code ?? err.name); }
  }
  t.diagnostic(JSON.stringify(Object.fromEntries(pairs.map(([kib], i) => [kib, outcomes[i]]))));
  assert.deepEqual(outcomes, pairs.map(([, code]) => code));
});

const finished = delta({}, 'stop');
const receipt = chunk([], { usage: usage() });
for (const [code, events] of [
  ['relay_frame_after_finish', [finished, delta({ content: 'too late' }), receipt]],
  ['relay_double_terminal', [finished, finished, receipt]],
  ['relay_eof_before_usage', [finished]],
]) {
  test(`${code} is distinct at both stream verification hops`, async t => {
    for (const raw of [false, true]) {
      await assert.rejects(replay(t, wire(events), { raw }), { code });
    }
  });
}

test('worker independently rejects an oversized 512 KiB SSE response', async t => {
  await assert.rejects(replay(t, scaleStream({ bytes: 512 * 1024 }), { raw: true }), { code: 'relay_sse_too_large' });
});

test('verified reason-only length finish is not a schema error, and an unverified receipt does not settle', async t => {
  const events = [delta({ reasoning_content: 'synthetic thought' }), { ...delta({}, 'length'), usage: usage(512) }];
  for (const payload of [events, events.slice(1)]) {
    assert.deepEqual(await replay(t, wire(payload), { output: 512 }), { graphError: 'graph_plan_truncated',
      inputTokens: 100, outputTokens: 512, billingSource: 'go', allowance: 0.001 });
  }
  await assert.rejects(replay(t, wire(events), { raw: true, output: 513 }), { code: 'go_invalid_usage' });
});

test('16 KiB is accepted as graph text and yields a typed frame above the ordinary chat byte bound', async t => {
  const result = await replay(t, scaleStream({ bytes: 190000, visible: visiblePlan(16 * 1024) }));
  assert.equal(result.graphPlan.operations.length, 43);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) > 12 * 1024);
  assert.deepEqual(await replay(t, scaleStream({ bytes: 190000, visible: visiblePlan(16 * 1024 + 1) })), {
    graphError: 'graph_plan_too_large', inputTokens: 100, outputTokens: 2713, billingSource: 'go', allowance: 0.001 });
  await assert.rejects(replay(t, scaleStream({ visible: 'x'.repeat(2049), output: 512 }), { output: 512, ordinary: true }),
    { code: 'go_invalid_usage' });
  await assert.rejects(replay(t, scaleStream(), { ordinary: true }), { code: 'go_invalid_usage' });
});

async function fakeWorker(respond) {
  const dir = await mkdtemp(join(tmpdir(), 'rfgo-scale-'));
  const path = join(dir, 'worker.sock');
  const server = unixServer(socket => socket.once('data', () => respond(socket)));
  await once(server.listen(path), 'listening');
  try {
    return await runGoChat({ row, text, signal: AbortSignal.timeout(5000), beforeTurn: async () => {} }, { path });
  } finally {
    const closed = once(server, 'close');
    server.close();
    await closed;
    await rm(dir, { recursive: true, force: true });
  }
}
const encode = object => `${JSON.stringify(object)}\n`;
const gate = encode({ type: 'before_turn', turn: 1, nonce: 'a'.repeat(32) });
const result = encode({ type: 'go_result', text: 'review', inputTokens: 100, outputTokens: 512, billingSource: 'go', allowance: 0.001 });
const afterPermit = reply => socket => {
  socket.write(gate);
  socket.once('data', () => socket.end(reply));
};

for (const [code, respond] of [
  ['relay_frame_before_permit', socket => socket.end(result)],
  ['relay_frame_before_permit', socket => socket.end(gate + result)],
  ['relay_frame_after_permit', afterPermit(gate)],
  ['relay_double_terminal', afterPermit(result + result)],
  ['relay_eof_before_result', afterPermit(result.slice(0, -1))],
  ['relay_result_too_large', afterPermit('x'.repeat(64 * 1024 + 1))],
  ['relay_invalid_frame', afterPermit('{"type":"go_result","type":"error"}\n')],
]) {
  test(`app rejects graph IPC fault as ${code}`, async () => {
    await assert.rejects(fakeWorker(respond), { code });
  });
}

test('relay diagnostics are opt-in and restricted to fixed fields and safe categories', async t => {
  const logger = t.mock.method(console, 'error', () => {});
  const previous = process.env.RIZZFORGE_DEBUG_RELAY;
  t.after(() => {
    if (previous === undefined) delete process.env.RIZZFORGE_DEBUG_RELAY;
    else process.env.RIZZFORGE_DEBUG_RELAY = previous;
  });
  delete process.env.RIZZFORGE_DEBUG_RELAY;
  await replay(t, scaleStream());
  assert.equal(logger.mock.callCount(), 0);
  process.env.RIZZFORGE_DEBUG_RELAY = '1';
  await replay(t, scaleStream());
  await assert.rejects(replay(t, wire([finished, delta({ content: 'too late' }), receipt]), { raw: true }),
    { code: 'relay_frame_after_finish' });
  const [ok, error] = logger.mock.calls.map(call => JSON.parse(call.arguments[0]));
  assert.deepEqual(ok, { event: 'rizzforge_go_relay', invocationBytes: ok.invocationBytes,
    permitChallengeBytes: 75, events: 1173, first: 'delta', last: 'finish_usage', stopReason: 'stop',
    permitBytes: 69, sseBytes: 165313, inputTokens: 100, outputTokens: 2713, reasoningTokens: 2613,
    resultBytes: ok.resultBytes, result: 'graph_plan' });
  assert.ok(Number.isSafeInteger(ok.invocationBytes) && Number.isSafeInteger(ok.resultBytes));
  assert.equal(error.failure, 'relay_frame_after_finish');
  assert.equal(error.failSite, 'broker-wire:inspectRelayStream');
  assert.equal(error.outputTokens, undefined);
  for (const call of logger.mock.calls) assert.doesNotMatch(call.arguments[0], /synthetic|fixture|workspace1|too late|reasoning_content/);
});
