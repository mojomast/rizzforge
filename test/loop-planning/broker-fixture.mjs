// Networkless test broker. The production transport is never called.
import { readFile, rename, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { createBroker, listenBroker } from '/app/apps/planner/opencode-go/broker.mjs';
import { sha256, MODEL } from '/app/apps/planner/opencode-go/broker-security.mjs';

const location = '/test-control';
const key = 'synthetic-only-in-process';
const verifiedAt = Date.now();
const sse = value => `data: ${JSON.stringify({ id: 'synthetic', object: 'chat.completion.chunk', model: MODEL, ...value })}\n\n`;
const choice = (delta, finish_reason) => sse({ choices: [{ index: 0, delta, finish_reason }] });
let callCount = 0;
await listenBroker(createBroker({
  ledger: '/test-control/ledger',
  async secrets() {
    const binding = JSON.parse(await readFile(`${location}/binding.json`, 'utf8'));
    const now = verifiedAt;
    return { key, grant: { ...binding, grantId: 'synthetic-grant', modelId: MODEL, promptSha256: '0'.repeat(64),
      expiresAt: new Date(now + 300_000).toISOString(), policy: { dedicatedAccount: true, extraUsageDisabled: true,
        creditSpendingDisabled: true, autoRefillDisabled: true, balanceUSD: 0, verifiedAt: new Date(now - 1000).toISOString(),
        keySha256: sha256(key), maxAllowanceUSD: 0.014, worstInputUSDPerMTok: 3, worstOutputUSDPerMTok: 15,
        maxRequests: 20, maxTotalAllowanceUSD: 0.28, maxInputTokens: 2048, maxOutputTokens: 512, maxDurationMs: 30_000, promptScope: 'any' } } };
  },
  transport: {
    async usage() {
      const meter = { percent: 0, status: 'ok', resetsAt: new Date(Date.now() + 3600_000).toISOString() };
      return JSON.stringify({ usage: { rolling: meter, weekly: meter, monthly: meter } });
    },
    async chat({ body, signal }) {
      const count = ++callCount;
      const { messages, tools } = JSON.parse(body);
      await writeFile(`${location}/call-${count}.tmp`, JSON.stringify({ text: messages[1].content, hasTools: tools != null }));
      await rename(`${location}/call-${count}.tmp`, `${location}/call-${count}`);
      let answer;
      while (!answer) {
        answer = await readFile(`${location}/answer-${count}`, 'utf8').catch(err => {
          if (err.code !== 'ENOENT') throw err;
        });
        if (!answer) await sleep(20, undefined, { signal });
      }
      const billing = { billing_source: 'go', allowance: 0.00072, list_cost: 0.00072,
        tokens: { input: 120, output: 24, reasoning: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 } };
      return choice({ content: answer }, null) + choice({}, 'stop') + sse({ choices: [],
        usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144, cost: 0, opencode: billing } }) + 'data: [DONE]\n\n';
    },
  },
}));
