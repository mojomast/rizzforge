import assert from 'node:assert/strict';
import test from 'node:test';
import {syntheticUpstream} from './synthetic-upstream.mjs';

test('synthetic Go SSE models plain chat, canvas tool, and planning independently', async () => {
  const {upstream, calls} = syntheticUpstream({now:0});
  const signal = new AbortController().signal;
  const usage = JSON.parse(await upstream.usage({signal}));
  assert.equal(usage.usage.rolling.resetsAt, '1970-01-01T01:00:00.000Z');
  const send = text => upstream.chat({signal, body:JSON.stringify({messages:[{role:'system', content:'synthetic'}, {role:'user', content:text}]})});
  const chat = await send('What should the synthetic garden prioritize?');
  const canvas = await send('add note: Synthetic acceptance criterion');
  const plan = await send('Write one actionable requirement statement in plain text, on one line, no markup, under 500 characters.');
  for (const response of [chat, canvas, plan]) {
    assert.match(response, /"model":"deepseek-v4\.1-flash"/);
    assert.match(response, /"billing_source":"go"/);
    assert.match(response, /data: \[DONE\]/);
  }
  assert.match(chat, /Review the synthetic garden plan/);
  assert.match(canvas, /suggest_canvas_request/);
  assert.match(plan, /The synthetic path must remain visible after dusk/);
  assert.doesNotMatch(plan, /tool_calls/);
  assert.deepEqual(calls, {usage:1, chat:3});
});
