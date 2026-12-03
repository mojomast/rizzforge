import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { workerGoChat } from '../../apps/planner/opencode-go/adapter.mjs';
import { GO_CANVAS_TOOL, GO_CHAT_URL, GO_SYSTEM_PROMPT, isGoModel } from '../../apps/planner/opencode-go/models.mjs';

const ask = (text = 'What should the team check?') => ({ type: 'chat', providerId: 'opencode-go', modelId: 'kimi-k3', text });
const chunk = (choices, extra) => ({ id: 'fixture-0', object: 'chat.completion.chunk', model: 'kimi-k3', choices, ...extra });
const delta = (value, finish_reason = null) => chunk([{ index: 0, delta: value, finish_reason }]);
const completion = (completion_tokens = 24) => chunk([], { usage: {
  prompt_tokens: 120, completion_tokens, total_tokens: 120 + completion_tokens,
  completion_tokens_details: { reasoning_tokens: 10 }, cost: 0,
  opencode: { billing_source: 'go', allowance: 0.00072 },
} });
const text = (value = 'Pick a measurable acceptance criterion.') => [delta({ reasoning_content: 'Private reasoning.' }),
  delta({ content: value }), delta({}, 'stop'), completion()];
const toolStart = (args, fields) => ({ index: 0, id: 'call_fixture', type: 'function',
  function: { name: 'suggest_canvas_request', arguments: args }, ...fields });
const tool = (args, fields) => [delta({ tool_calls: [toolStart(args, fields)] }), delta({}, 'tool_calls'), completion()];
const sse = chunks => new Response(chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
  { headers: { 'content-type': 'text/event-stream' } });
const baseBody = ({ text }) => ({ model: 'kimi-k3', stream: true, stream_options: { include_usage: true }, max_tokens: 512,
  messages: [{ role: 'system', content: GO_SYSTEM_PROMPT }, { role: 'user', content: text }] });
const run = (request, chunks, signal = new AbortController().signal) => workerGoChat(request, signal, async () => {}, async () => sse(chunks));

test('only the two reviewed Go models and the official endpoint, no dynamic catalog', () => {
  assert.equal(GO_CHAT_URL, 'https://opencode.ai/inference/go/openai/v1/chat/completions');
  assert.equal(isGoModel('opencode-go', 'kimi-k3'), true);
  assert.equal(isGoModel('opencode-go', 'deepseek-v4.1-flash'), true);
  for (const pair of [['opencode-go', 'kimi-k3.1-pro'], ['opencode', 'kimi-k3'], ['opencode-go', 'moonshotai/kimi-k3'],
    ['opencode-go', 'deepseek-v4.1-pro'], ['opencode-go', 'constructor']]) {
    assert.equal(isGoModel(...pair), false);
  }
});

test('actual pinned Pi emits only the approved text message after permit and discards reasoning and usage metadata', async () => {
  const directFetch = mock.method(globalThis, 'fetch', () => assert.fail('direct fetch is not permitted'));
  try {
    const input = ask();
    const signal = new AbortController().signal;
    let granted = false;
    const permit = mock.fn(async () => { granted = true; });
    const relay = mock.fn(async request => {
      assert.equal(granted, true);
      assert.deepEqual(Object.keys(request).sort(), ['body', 'signal']);
      assert.equal(request.signal, signal);
      assert.deepEqual(request.body, baseBody(input));
      return sse(text());
    });
    assert.deepEqual(await workerGoChat(input, signal, permit, relay), {
      text: 'Pick a measurable acceptance criterion.', outputTokens: 24,
    });
    assert.equal(permit.mock.callCount(), 1);
    assert.equal(relay.mock.callCount(), 1);
    assert.equal(directFetch.mock.callCount(), 0);
  } finally { directFetch.mock.restore(); }
});

test('actual pinned Pi parses a fragmented strict tool call into a preview-only request', async () => {
  const input = ask('  move node card-1 to 100, -200  ');
  const reply = await workerGoChat(input, new AbortController().signal, async () => {}, async ({ body }) => {
    const { name, description, parameters } = GO_CANVAS_TOOL;
    assert.deepEqual(body, { ...baseBody(input), tools: [{ type: 'function', function: { name, description, parameters, strict: true } }], tool_choice: 'auto' });
    return sse([delta({ reasoning_content: 'Retain only the user request.' }),
      delta({ tool_calls: [toolStart('{"request": "move node')] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: ' card-1 to 100, -200"}' } }] }),
      delta({}, 'tool_calls'), completion()]);
  });
  assert.deepEqual(reply, { text: 'Review this canvas suggestion before making any shared change.', outputTokens: 24,
    canvasRequest: 'move node card-1 to 100, -200' });
  assert.deepEqual(await run(input, text()), { text: 'Pick a measurable acceptance criterion.', outputTokens: 24 });
});

test('no relay for wrong pair, injected options, malformed prompt, denied permit or cancellation before grant', async () => {
  const signal = new AbortController().signal;
  const permit = mock.fn(async () => {});
  const relay = mock.fn(() => assert.fail('unexpected relay'));
  await assert.rejects(workerGoChat({ ...ask(), modelId: 'kimi-k3.1-pro' }, signal, permit, relay), { code: 'pi_model_unavailable' });
  for (const invalid of [{ ...ask(), baseURL: 'foreign-origin' }, ask('\0bad'), ask('🚩'.repeat(2049)), ask(' ')]) {
    await assert.rejects(workerGoChat(invalid, signal, permit, relay), { code: 'invalid_invocation' });
  }
  assert.equal(permit.mock.callCount(), 0);
  const denied = new Error('denied');
  await assert.rejects(workerGoChat(ask(), signal, async () => { throw denied; }, relay), denied);
  await assert.rejects(workerGoChat(ask(), AbortSignal.abort(), permit, relay), { name: 'AbortError' });
  const canceled = new AbortController();
  await assert.rejects(workerGoChat(ask(), canceled.signal, async () => canceled.abort(), relay), { name: 'AbortError' });
  assert.equal(relay.mock.callCount(), 0);
});

test('unknown, altered, unsolicited, malformed and repeated tool calls fail closed', async () => {
  const input = ask('arrange map');
  const args = '{"request":"arrange map"}';
  for (const chunks of [
    tool(args, { function: { name: 'run_command', arguments: args } }),
    tool('{"request":"remove card-1"}'),
    tool('{"request":"arrange map","execute":true}'),
    tool('{"request":true}'), tool('{"request":"arrange map"'),
    [delta({ function_call: { name: 'suggest_canvas_request', arguments: args } }), delta({}, 'stop'), completion()],
    [delta({ tool_calls: [toolStart(args), toolStart(args)] }), delta({}, 'tool_calls'), completion()],
    [delta({ tool_calls: [toolStart(args), toolStart(args, { index: 1 })] }), delta({}, 'tool_calls'), completion()],
    [delta({ tool_calls: [toolStart(args)] }), delta({ tool_calls: [toolStart('', { id: 'call_next' })] }), delta({}, 'tool_calls'), completion()],
    [delta({ tool_calls: [toolStart(args)] }), delta({ tool_calls: [toolStart('')] }), delta({}, 'tool_calls'), completion()],
    [delta({ content: 'Perform it now.' }), ...tool(args)],
    [delta({ tool_calls: [toolStart(args)] }), delta({}, 'stop'), completion()],
  ]) await assert.rejects(run(input, chunks), { code: 'blocked_tool' });
  for (const ineligible of [ask(), ask('inspect card-1'), ask('add note: https://example.invalid')]) {
    await assert.rejects(run(ineligible, tool(args)), { code: 'blocked_tool' });
  }
});

test('wire anomalies and unsafe or over-budget replies fail closed', async () => {
  for (const chunks of [text('<b>check</b>'), text('check\u202etext'), text('a'.repeat(2049)), text(['not a string']),
    [delta({ content: 'visible' }), delta({}, 'length'), completion()],
    [chunk([{ index: 0, delta: { content: 'a' } }, { index: 1, delta: { content: 'b' } }]), ...text()],
    [...text().slice(0, -1), chunk([], { model: 'kimi-k3.1-pro' })],
    [delta({}, 'stop'), delta({ content: 'late' }), completion()],
  ]) await assert.rejects(run(ask(), chunks), { code: 'invalid_output' });
  for (const tokens of [0, 513, 1.5]) {
    await assert.rejects(run(ask(), [...text().slice(0, -1), completion(tokens)]), { code: 'budget_exceeded' });
  }
  await assert.rejects(run(ask(), text().slice(0, -1)), { code: 'budget_exceeded' });
  await assert.rejects(run(ask(), [delta({ content: 'unfinished' }), completion()]), { code: 'provider_error' });
});

test('no retries, no raw upstream errors, no successful reply after cancellation during relay', async () => {
  for (const status of [401, 403, 429, 500]) {
    const relay = mock.fn(async () => Response.json({ error: { message: 'fixture sensitive details' } }, { status }));
    await assert.rejects(workerGoChat(ask(), new AbortController().signal, async () => {}, relay),
      { code: 'provider_error', message: 'provider_error' });
    assert.equal(relay.mock.callCount(), 1);
  }
  const disconnect = mock.fn(async () => { throw new Error('fixture socket error'); });
  await assert.rejects(workerGoChat(ask(), new AbortController().signal, async () => {}, disconnect),
    { code: 'provider_error', message: 'provider_error' });
  assert.equal(disconnect.mock.callCount(), 1);
  const abort = new AbortController();
  await assert.rejects(workerGoChat(ask(), abort.signal, async () => {}, async () => {
    abort.abort();
    return sse(text());
  }), { name: 'AbortError' });
});
