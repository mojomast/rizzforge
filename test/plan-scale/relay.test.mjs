import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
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

function visiblePlan() {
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
  ops[0][4] += 'x'.repeat(4368 - compact().length);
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
  const dir = await mkdtemp('/tmp/opencode/relay-');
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
