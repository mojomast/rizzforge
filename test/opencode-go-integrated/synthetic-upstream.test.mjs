import assert from 'node:assert/strict';
import { test } from 'node:test';
import { syntheticUpstream } from './synthetic-upstream.mjs';

test('offline synthetic upstream is deterministic and records calls, not prompts or secrets', async () => {
  const { upstream, calls } = syntheticUpstream({ now: 0 });
  const signal = new AbortController().signal;
  const usage = JSON.parse(await upstream.usage({ signal }));
  assert.equal(usage.usage.rolling.resetsAt, '1970-01-01T01:00:00.000Z');
  const result = await upstream.chat({ signal, body: JSON.stringify({ messages: [{}, { content: 'synthetic' }] }) });
  assert.match(result, /synthetic acceptance criterion/);
  assert.match(result, /"billing_source":"go"/);
  assert.deepEqual(calls, { usage: 1, chat: 1 });
  await assert.rejects(upstream.usage({ signal: AbortSignal.abort() }));
  assert.equal(calls.usage, 1);
});

test('synthetic tool and failure scenarios are explicit', async () => {
  const signal = new AbortController().signal;
  const body = JSON.stringify({ messages: [{}, { content: ' move node card-1 to 100, -200 ' }] });
  const tool = syntheticUpstream({ scenario: 'tool' });
  assert.match(await tool.upstream.chat({ signal, body }), /suggest_canvas_request/);
  const bad = syntheticUpstream({ scenario: 'bad-billing' });
  assert.match(await bad.upstream.chat({ signal, body }), /"cost":1/);
  const missing = syntheticUpstream({ scenario: 'missing-usage' });
  assert.doesNotMatch(await missing.upstream.chat({ signal, body }), /"usage"/);
  const disconnect = syntheticUpstream({ scenario: 'disconnect' });
  await assert.rejects(disconnect.upstream.chat({ signal, body }), /synthetic disconnect/);
});
