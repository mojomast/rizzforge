import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assertUnusedGrant, consumeGrant } from '../../apps/planner/opencode-go/broker-security.mjs';

test('deployed broker receipts still consume the legacy grant, including for a new turn', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'rf-loop-upgrade-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const originalTurn = '00000000-0000-4000-8000-000000000001';
  const nextTurn = '00000000-0000-4000-8000-000000000004';
  const fixtures = [
    // Original format (8138f7c); one file per grant, exclusively created before provider I/O.
    ['legacy-settled', 'legacy-settled', JSON.stringify({
      v: 1, turnId: originalTurn, consumedAt: '2026-01-01T00:00:00.000Z',
    }) + '\n'],
    // Later format (b8bb841); even an interrupted, empty receipt must count.
    ['legacy-per-turn', `legacy-per-turn-${originalTurn}`, ''],
  ];
  const policy = { maxInputTokens: 2048, maxOutputTokens: 512, worstInputUSDPerMTok: 3,
    worstOutputUSDPerMTok: 15, requestUnits: 1_400_000, totalUnits: 2_800_000,
    maxRequests: 2, fingerprint: 'synthetic-upgrade-policy' };

  for (const [, name, receipt] of fixtures) await writeFile(join(directory, name), receipt, { mode: 0o600 });
  for (const [grant] of fixtures) {
    await assert.rejects(assertUnusedGrant(directory, grant), { message: 'go_grant_consumed' });
    for (const turn of [originalTurn, nextTurn]) {
      await assert.rejects(consumeGrant(directory, grant, turn, policy), { message: 'go_grant_consumed' });
    }
  }
  assert.deepEqual((await readdir(directory)).sort(), fixtures.map(([, name]) => name).sort());
  for (const [, name, receipt] of fixtures) assert.equal(await readFile(join(directory, name), 'utf8'), receipt);

  await assertUnusedGrant(directory, 'new-grant');
  await consumeGrant(directory, 'new-grant', originalTurn, policy);
  // At this point the request count is below the cap; refusal is turn replay, not exhaustion.
  await assert.rejects(consumeGrant(directory, 'new-grant', originalTurn, policy), { message: 'go_grant_consumed' });
  await consumeGrant(directory, 'new-grant', nextTurn, policy);
});
