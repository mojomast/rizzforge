// Disposable image substitution only. No DNS, sockets, or external I/O.
import { appendFile, stat } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

const dir = '/var/lib/rizzforge-go';
export async function readBounded(stream, max) {
  let size = 0;
  const chunks = [];
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > max) throw new RangeError();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export const upstream = {
  async usage({ key, signal }) {
    signal.throwIfAborted();
    if (!/^synthetic-grant-[ab]-key-only$/.test(key)) throw new Error('not a fixture key');
    await appendFile(`${dir}/.fixture-events`, 'GET\n');
    const resetsAt = new Date(Date.now() + 300_000).toISOString();
    return JSON.stringify({ usage: Object.fromEntries(['rolling', 'weekly', 'monthly'].map(name => [name,
      { status: 'ok', percent: 0, resetsAt }])) });
  },
  async chat({ body, signal }) {
    const { model } = JSON.parse(body);
    await appendFile(`${dir}/.fixture-events`, 'POST\n');
    while (await stat(`${dir}/.fixture-hold`).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; })) {
      await setTimeout(20, undefined, { signal });
    }
    signal.throwIfAborted();
    const frames = [
      { choices: [{ index: 0, delta: { content: 'Synthetic reply only.' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52, cost: 0,
        opencode: { billing_source: 'go', allowance: 0.0002, list_cost: 0.0003,
          tokens: { input: 40, output: 12, reasoning: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 } } } },
    ];
    return frames.map(item => `data: ${JSON.stringify({ model, ...item })}\n\n`).join('') + 'data: [DONE]\n\n';
  },
};
