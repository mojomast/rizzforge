// Test-only, in-process upstream for a broker bootstrap. Never imported by a
// production launcher. It does not open a socket or contact any provider.
const chunk = choices => ({ id: 'synthetic', object: 'chat.completion.chunk', model: 'deepseek-v4.1-flash', choices });
const delta = (value, finish_reason = null) => chunk([{ index: 0, delta: value, finish_reason }]);

export function syntheticUpstream({ scenario = 'text', now = Date.now() } = {}) {
  const calls = { usage: 0, chat: 0 };
  const upstream = {
    async usage({ signal }) {
      signal.throwIfAborted();
      calls.usage++;
      if (calls.usage > 3) throw new Error('synthetic usage limit');
      const meter = { percent: scenario === 'exhausted' ? 100 : 0, status: 'ok',
        resetsAt: new Date(now + 3600_000).toISOString() };
      return JSON.stringify({ usage: { rolling: meter, weekly: meter, monthly: meter } });
    },
    async chat({ signal, body }) {
      signal.throwIfAborted();
      calls.chat++;
      if (calls.chat > 3) throw new Error('synthetic chat limit');
      const request = JSON.parse(body);
      if (scenario === 'disconnect') throw new Error('synthetic disconnect');
      const text = request.messages.at(-1).content.trim();
      const reply = text.startsWith('add note:')
        ? [delta({ tool_calls: [{ index: 0, id: 'call_synthetic', type: 'function', function: {
          name: 'suggest_canvas_request', arguments: JSON.stringify({ request: text }),
        } }] }), delta({}, 'tool_calls')]
        : [delta({ content: text.startsWith('Write one actionable requirement statement') ? 'The synthetic path must remain visible after dusk.' : 'Review the synthetic garden plan.' }), delta({}, 'stop')];
      const usage = { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144, cost: scenario === 'bad-billing' ? 1 : 0,
        opencode: { billing_source: 'go', allowance: 0.00072, list_cost: 0.00072,
          tokens: { input: 120, output: 24, reasoning: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 } } };
      if (scenario !== 'missing-usage') reply.push({ ...chunk([]), usage });
      return reply.map(value => `data: ${JSON.stringify(value)}\n\n`).join('') + 'data: [DONE]\n\n';
    },
  };
  return { upstream, calls };
}
