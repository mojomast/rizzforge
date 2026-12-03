import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGoWorker } from '../../apps/planner/opencode-go/worker-server.mjs';
import { GO_MODEL_IDS, GO_SYSTEM_PROMPT } from '../../apps/planner/opencode-go/models.mjs';

const chat = { type: 'go_chat', providerId: 'opencode-go', modelId: 'kimi-k3', text: '  Check "criteria": café 🧪.  ',
  workspaceId: 'workspace1', projectId: 'project1', actorId: 'actor1', turnId: 'turn1', grantId: 'grant1',
  profileId: 'profile1', profileRevision: 3, configRevision: 2 };
const usage = () => ({ prompt_tokens: 100, completion_tokens: 24, total_tokens: 124, cost: 0,
  prompt_tokens_details: { cached_tokens: 20 }, completion_tokens_details: { reasoning_tokens: 5 },
  opencode: { billing_source: 'go', list_cost: 0.00093, allowance: 0.00072,
    tokens: { input: 100, output: 24, reasoning: 5, cache_read: 20, cache_write_5m: 0, cache_write_1h: 0 } } });
const chunk = (choices, extra) => ({ id: 'fixture', model: 'kimi-k3', object: 'chat.completion.chunk', choices, ...extra });
const delta = (value, finish_reason = null) => chunk([{ index: 0, delta: value, finish_reason }]);
function eventStream({ final = usage(), text = 'Check the acceptance criterion.', preview, modelId = chat.modelId, inline = false,
  amend = events => events } = {}) {
  const args = JSON.stringify({ request: preview });
  const contents = preview ? [delta({ tool_calls: [{ index: 0, id: 'call_fixture', type: 'function',
    function: { name: 'suggest_canvas_request', arguments: args.slice(0, 12) } }] }),
  delta({ tool_calls: [{ index: 0, function: { arguments: args.slice(12) } }] })] : [delta({ content: text })];
  const finish = delta({}, preview ? 'tool_calls' : 'stop');
  const terminal = inline ? [{ ...finish, usage: final }] : [finish, chunk([], { usage: final })];
  return amend([delta({ reasoning_content: 'Must not leave the worker.' }), ...contents, ...terminal]
    .map(e => ({ ...e, model: modelId }))).map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
}
const headers = { 'content-type': 'text/event-stream', 'x-rizzforge-go-input-tokens': '120', 'x-rizzforge-go-output-tokens': '24',
  'x-rizzforge-go-billing-source': 'go', 'x-rizzforge-go-allowance': '0.00072' };
const success = (res, body = eventStream(), override = {}) => res.writeHead(200, { ...headers, ...override }).end(body);
const frame = value => `${JSON.stringify(value)}\n`;
const error = code => ({ type: 'error', code });

async function fixture(t, respond, deadlineMs = 5000) {
  const dir = await mkdtemp(join(tmpdir(), 'rfgo-'));
  const brokerSocketPath = join(dir, 'broker.sock');
  const workerPath = join(dir, 'worker.sock');
  const seen = [];
  const broker = createServer(async (req, res) => {
    const parts = [];
    for await (const data of req) parts.push(data);
    seen.push({ method: req.method, path: req.url, headers: req.headers, body: JSON.parse(Buffer.concat(parts).toString()) });
    respond?.(res);
  });
  const { server, shutdown } = createGoWorker({ brokerSocketPath, deadlineMs });
  t.after(async () => {
    const closed = [once(server, 'close'), once(broker, 'close')];
    shutdown();
    broker.close();
    broker.closeAllConnections();
    await Promise.all(closed);
    await rm(dir, { force: true, recursive: true });
  });
  await Promise.all([once(broker.listen(brokerSocketPath), 'listening'), once(server.listen(workerPath), 'listening')]);
  return { seen, open: async (initial = frame(chat)) => {
    const socket = createConnection(workerPath);
    const closed = once(socket, 'close');
    await once(socket, 'connect');
    socket.write(initial);
    let buffer = '';
    const reader = (async function* () {
      for await (const part of socket) {
        buffer += part.toString();
        let nl;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          yield JSON.parse(line);
        }
      }
      assert.equal(buffer, '');
    })();
    const read = async () => (await reader.next()).value;
    const permit = async suffix => {
      const before = await read();
      assert.deepEqual(before, { type: 'before_turn', turn: 1, nonce: before.nonce });
      assert.match(before.nonce, /^[a-f0-9]{32}$/);
      socket.write(frame({ ...before, type: 'permit' }) + (suffix ?? ''));
    };
    return { socket, closed, read, permit };
  } };
}

test('actual Pi over Unix: nonce permit gates one POST with exact binding, sanitized result and clean EOF', async t => {
  const { seen, open } = await fixture(t, res => success(res));
  const { read, socket } = await open();
  const before = await read();
  assert.equal(before.type, 'before_turn');
  assert.equal(before.turn, 1);
  assert.match(before.nonce, /^[a-f0-9]{32}$/);
  assert.equal(seen.length, 0);
  const approval = frame({ ...before, type: 'permit' });
  socket.write(approval.slice(0, 7));
  socket.write(approval.slice(7));
  assert.deepEqual(await read(), { type: 'go_result', text: 'Check the acceptance criterion.', outputTokens: 24,
    inputTokens: 120, billingSource: 'go', allowance: 0.00072 });
  assert.equal(await read(), undefined);
  assert.equal(seen.length, 1);
  const [call] = seen;
  assert.equal(call.method, 'POST');
  assert.equal(call.path, '/chat');
  assert.deepEqual(Object.keys(call.headers).sort(), ['connection', 'content-length', 'content-type', 'host']);
  const { type: _, text, providerId: _2, ...context } = chat;
  assert.deepEqual(call.body, { binding: { ...context, promptSha256: createHash('sha256').update(text).digest('hex') },
    body: { model: 'kimi-k3', stream: true, stream_options: { include_usage: true }, max_tokens: 512,
      messages: [{ role: 'system', content: GO_SYSTEM_PROMPT }, { role: 'user', content: text }] } });
});

test('only the exact sealed canvas preview can leave the worker', async t => {
  const { open } = await fixture(t, res => success(res, eventStream({ preview: 'move node card1 to 10, 20' })));
  const good = await open(frame({ ...chat, text: '  move node card1 to 10, 20  ' }));
  await good.permit();
  assert.deepEqual(await good.read(), { type: 'go_result', text: 'Review this canvas suggestion before making any shared change.',
    canvasRequest: 'move node card1 to 10, 20', outputTokens: 24, inputTokens: 120, billingSource: 'go', allowance: 0.00072 });
  assert.equal(await good.read(), undefined);
  const bad = await open(frame({ ...chat, text: 'remove card1' }));
  await bad.permit();
  assert.deepEqual(await bad.read(), error('go_upstream'));
});

test('pinned Pi over real worker IPC: each bound model handles both layouts, for text and fragmented preview', async t => {
  const preview = 'move node card1 to 10, 20';
  const cases = GO_MODEL_IDS.flatMap(modelId => [true, false].flatMap(inline => [undefined, preview]
    .map(candidate => ({ modelId, inline, preview: candidate }))));
  let next = 0;
  const { open, seen } = await fixture(t, res => success(res, eventStream(cases[next++])));
  for (const [i, scenario] of cases.entries()) {
    const { modelId } = scenario;
    const turn = { ...chat, modelId, turnId: `turn${i}`, text: scenario.preview ? `  ${preview}  ` : chat.text };
    const peer = await open(frame(turn));
    await peer.permit();
    assert.deepEqual(await peer.read(), { type: 'go_result', outputTokens: 24, inputTokens: 120, billingSource: 'go', allowance: 0.00072,
      ...(scenario.preview ? { text: 'Review this canvas suggestion before making any shared change.', canvasRequest: preview }
        : { text: 'Check the acceptance criterion.' }) });
    assert.equal(await peer.read(), undefined);
    const { type: _, providerId: _2, text, ...binding } = turn;
    assert.deepEqual(seen[i].body.binding, { ...binding, promptSha256: createHash('sha256').update(text).digest('hex') });
    assert.equal(seen[i].body.body.model, modelId);
  }
  assert.equal(seen.length, cases.length);
});

test('worker rejects the other allowed model and ambiguous usage, even with matching receipt headers', async t => {
  const modelId = 'deepseek-v4.1-flash';
  const cases = [
    { modelId: 'kimi-k3' },
    { modelId, inline: true, amend: events => [...events, { ...events.at(-1), choices: [] }] },
    { modelId, inline: true, amend: events => {
      events[0].usage = events.at(-1).usage;
      return events;
    } },
    { modelId, inline: true, amend: events => {
      events.at(-1).choices[0].usage = events.at(-1).usage;
      return events;
    } },
    { modelId, inline: true, final: null },
    { modelId, amend: events => {
      events.at(-1).model = 'kimi-k3';
      return events;
    } },
  ];
  let next = 0;
  const { open } = await fixture(t, res => success(res, eventStream(cases[next++])));
  for (const _ of cases) {
    const peer = await open(frame({ ...chat, modelId }));
    await peer.permit();
    assert.deepEqual(await peer.read(), error('go_invalid_usage'));
    assert.equal(await peer.read(), undefined);
  }
});

test('bad bindings, framing, nonce and pipelining cannot dispatch', async t => {
  const { seen, open } = await fixture(t);
  for (const data of [frame({ ...chat, modelId: 'other' }), frame({ ...chat, actorId: 'bad/id' }),
    frame({ ...chat, profileRevision: 0 }), frame({ ...chat, configRevision: 2 ** 53 }), frame({ ...chat, grantId: 'x'.repeat(97) }),
    frame({ ...chat, baseUrl: 'unexpected' }), frame({ ...chat, text: '\ud800' }), 'a'.repeat(54 * 1024),
    Buffer.from([0xff, 10]), frame(chat).replace('{', '{"\\u0074ype":"go_chat",'), frame(chat) + '\n']) {
    const peer = await open(data);
    assert.deepEqual(await peer.read(), error('go_invalid_request'));
    assert.equal(await peer.read(), undefined);
  }
  const wrong = await open();
  const { nonce } = await wrong.read();
  wrong.socket.write(frame({ type: 'permit', nonce: `${nonce}x`, turn: 1 }));
  assert.deepEqual(await wrong.read(), error('go_upstream'));
  const extra = await open();
  await extra.permit(frame(chat));
  assert.deepEqual(await extra.read(), error('go_upstream'));
  const dropped = await open();
  assert.notEqual((await dropped.read()).nonce, nonce);
  dropped.socket.end();
  assert.equal(await dropped.read(), undefined);
  const overBudget = await open(frame({ ...chat, text: '\u0001'.repeat(300) + 'check' }));
  await overBudget.permit();
  assert.deepEqual(await overBudget.read(), error('go_invalid_request'));
  assert.equal(seen.length, 0);
});

test('receipt and SSE usage must both be bounded, zero-balance, and consistent', async t => {
  const variants = [
    res => success(res, eventStream(), { 'x-rizzforge-go-output-tokens': '25' }),
    res => success(res, eventStream(), { 'x-rizzforge-go-input-tokens': '2049' }),
    res => success(res, eventStream(), { 'x-rizzforge-go-input-tokens': ['120', '120'] }),
    res => success(res, eventStream(), { 'x-rizzforge-go-billing-source': 'balance' }),
    res => success(res, eventStream(), { 'x-rizzforge-go-billing-source': 'go-plus' }),
    res => success(res, eventStream(), { 'x-rizzforge-go-allowance': '0.00073' }),
    res => success(res, eventStream({ final: { ...usage(), cost: 0.001 } })),
    res => success(res, eventStream({ final: { ...usage(), opencode: { ...usage().opencode, estimated: true } } })),
    res => success(res, eventStream().replace('data: [DONE]\n\n', '')),
    res => success(res, 'x'.repeat(260 * 1024)),
    res => res.writeHead(302, { 'content-type': 'application/json', location: 'https://example.invalid' }).end('{}'),
    res => res.writeHead(403, { 'content-type': 'application/json' }).end('{"code":"go_grant_denied"}'),
    res => res.writeHead(403, { 'content-type': 'application/json' }).end('{"code":"secret-like private error"}'),
    res => success(res, eventStream({ text: '<b>not plain</b>' })),
  ];
  let index = 0;
  const { open, seen } = await fixture(t, res => variants[index++](res));
  for (const code of [...Array(10).fill('go_invalid_usage'), 'go_unavailable', 'go_grant_denied', 'go_unavailable', 'go_invalid_usage']) {
    const peer = await open();
    await peer.permit();
    assert.deepEqual(await peer.read(), error(code));
    assert.equal(await peer.read(), undefined);
  }
  assert.equal(seen.length, variants.length);
});

test('disconnect and deadline cancel the in-flight broker response', async t => {
  let received = Promise.withResolvers(), closed = Promise.withResolvers();
  const { open, seen } = await fixture(t, res => {
    res.once('close', closed.resolve);
    res.writeHead(200, headers).write('data: pending\n\n');
    received.resolve();
  }, 1000);
  const peer = await open();
  await peer.permit();
  await received.promise;
  peer.socket.end();
  assert.equal(await peer.read(), undefined);
  await closed.promise;
  received = Promise.withResolvers();
  closed = Promise.withResolvers();
  const next = await open();
  await next.permit();
  await received.promise;
  assert.equal(await next.read(), undefined);
  await closed.promise;
  assert.equal(seen.length, 2);
});
