import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { allowanceBound, assertUnusedGrant, consumeGrant, matchGrant, sha256 } from '../../apps/planner/opencode-go/broker-security.mjs';
import { GO_MODEL_ID } from '../../apps/planner/opencode-go/models.mjs';

const NOW = Date.parse('2026-12-03T12:00:00.000Z');
const DAY = 86400000;
const iso = ms => new Date(NOW + ms).toISOString();
const KEY = 'synthetic-test-key-only';
const fixture = (changes = {}, fields = {}) => ({ grantId: 'grant-A', workspaceId: 'workspace-A', projectId: 'project-A',
  actorId: 'actor-A', profileId: 'profile-A', modelId: GO_MODEL_ID, profileRevision: 2, configRevision: 3,
  promptSha256: sha256('synthetic review prompt'), expiresAt: iso(300_000), ...fields, policy: {
    dedicatedAccount: true, extraUsageDisabled: true, creditSpendingDisabled: true, autoRefillDisabled: true,
    balanceUSD: 0, verifiedAt: iso(0), keySha256: sha256(KEY), maxAllowanceUSD: 0.014,
    worstInputUSDPerMTok: 3, worstOutputUSDPerMTok: 15, maxRequests: 1,
    maxInputTokens: 2048, maxOutputTokens: 512, maxDurationMs: 30_000, ...changes,
  } });
const broad = { promptScope: 'any', maxRequests: 3, maxTotalAllowanceUSD: 0.042 };
const policy = (grant, changes = {}) => matchGrant(grant, { ...grant, ...changes }, KEY, NOW);
const denied = (fn, message = 'go_grant_denied') => assert.throws(fn, { message });
const fails = (promise, message) => assert.rejects(promise, { message });
async function ledger(t) {
  const root = await mkdtemp(join(tmpdir(), 'rf-loop-grants-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const dir = join(root, 'ledger');
  await mkdir(dir, { mode: 0o700 });
  return dir;
}

test('omitted promptScope is exact, one use, and <=24h; any requires separate bounded opt-in', () => {
  assert.equal(allowanceBound(policy(fixture())), 0.01382401);
  assert.equal(policy(fixture({ promptScope: 'exact' })).maxRequests, 1);
  denied(() => policy(fixture({ maxRequests: 2 })));
  denied(() => policy(fixture({ promptScope: 'exact', maxRequests: 2 })));
  denied(() => policy(fixture({}, { expiresAt: iso(DAY + 1) })));
  denied(() => policy(fixture({ promptScope: 'any' })));
  denied(() => policy(fixture({ ...broad, maxRequests: 10_001 })));
  denied(() => policy(fixture({ ...broad, maxTotalAllowanceUSD: 0.04200001 })));
  denied(() => policy(fixture({ ...broad, maxTotalAllowanceUSD: 0.040000001 })));
  denied(() => policy(fixture(broad, { expiresAt: iso(30 * DAY + 1) })));
  assert.equal(policy(fixture({ ...broad, maxRequests: 10_000 }, { expiresAt: iso(30 * DAY) })).maxRequests, 10_000);
  assert.equal(policy(fixture(broad), { promptSha256: sha256('different') }).promptScope, 'any');
  denied(() => policy(fixture({ promptScope: 'exact' }), { promptSha256: sha256('different') }));
});

test('report only a relevant stale binding, never raw identifiers or revisions', () => {
  for (const change of [{ grantId: 'grant-Z' }, { configRevision: 4 }, { profileRevision: 5 }]) {
    denied(() => policy(fixture(), change), 'go_grant_binding_stale');
    denied(() => policy(fixture(), { ...change, workspaceId: 'wrong-workspace' }));
    denied(() => policy(fixture(), { ...change, promptSha256: sha256('different') }));
  }
  for (const modelId of ['deepseek-v4.1-flash', 'kimi-k3']) assert.equal(policy(fixture({}, { modelId })).modelId, modelId);
  denied(() => policy(fixture({}, { modelId: 'unreviewed-model' })));
});

test('all grant and turn allowances remain spent on replay and a changed immutable policy', async t => {
  const dir = await ledger(t);
  const one = policy(fixture());
  await assertUnusedGrant(dir, 'grant-A');
  assert.deepEqual(await readdir(dir), []);
  await consumeGrant(dir, 'grant-A', 'first-turn', one);
  await fails(consumeGrant(dir, 'grant-A', 'first-turn', one), 'go_grant_consumed');
  await fails(consumeGrant(dir, 'grant-A', 'second-turn', one), 'go_grant_consumed');
  await fails(consumeGrant(dir, 'grant-A', 'second-turn', policy(fixture(broad))), 'go_grant_consumed');
  await fails(assertUnusedGrant(dir, 'grant-A'), 'go_grant_consumed');
  await assertUnusedGrant(dir, 'new-grant');
});

test('legacy flat receipts are never replayable, even if partial, including b8bb841 pair receipts', async t => {
  const dir = await ledger(t);
  await writeFile(join(dir, 'grant-old'), '');
  await writeFile(join(dir, 'grant-A-turn-B'), '{');
  for (const grantId of ['grant-old', 'grant-A']) {
    await fails(assertUnusedGrant(dir, grantId), 'go_grant_consumed');
    await fails(consumeGrant(dir, grantId, 'brand-new-turn', policy(fixture(broad, { grantId }))), 'go_grant_consumed');
  }
  assert.deepEqual((await readdir(dir)).sort(), ['grant-A-turn-B', 'grant-old']);
});

const moduleUrl = new URL('../../apps/planner/opencode-go/broker-security.mjs', import.meta.url).href;
function attempt(dir, turnId, p) {
  const program = `import { consumeGrant } from ${JSON.stringify(moduleUrl)};
    const [dir, turn, policy] = process.argv.slice(1);
    try { await consumeGrant(dir, 'grant-A', turn, JSON.parse(policy)); console.log('reserved'); }
    catch (e) { console.log(e.message); }`;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', program, dir, turnId, JSON.stringify(p)],
      { stdio: ['ignore', 'pipe', 'inherit'] });
    let result = '';
    child.stdout.setEncoding('utf8').on('data', text => { result += text; });
    child.once('error', reject).once('close', code => code === 0 ? resolve(result.trim()) : reject(new Error(`worker exited ${code}`)));
  });
}

test('SQLite serializes concurrent processes, deduplicates and enforces request and cumulative cost ceilings', async t => {
  const dir = await ledger(t);
  const p = policy(fixture(broad));
  const duplicate = await Promise.all(Array.from({ length: 5 }, () => attempt(dir, 'same-turn', p)));
  assert.equal(duplicate.filter(r => r === 'reserved').length, 1);
  assert(duplicate.every(r => ['reserved', 'go_grant_consumed'].includes(r)));
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => attempt(dir, `turn-${i}`, p)));
  assert.equal(results.filter(r => r === 'reserved').length, 2);
  assert(results.every(r => ['reserved', 'go_grant_consumed'].includes(r)));
  await fails(consumeGrant(dir, 'grant-A', 'after-restart', p), 'go_grant_consumed');

  const next = policy(fixture({ ...broad, maxRequests: 10, maxTotalAllowanceUSD: 0.02764802 }, { grantId: 'grant-B' }));
  const budget = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => consumeGrant(dir, 'grant-B', `turn-${i}`, next)));
  assert.equal(budget.filter(r => r.status === 'fulfilled').length, 2);
  assert(budget.every(r => r.status === 'fulfilled' || r.reason.message === 'go_allowance'));
  await fails(consumeGrant(dir, 'grant-B', 'after-restart', next), 'go_allowance');
});
