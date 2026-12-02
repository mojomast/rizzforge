import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './fixture.mjs';

test('narrow just-in-time polling uses immutable IDs, explicit shared attribution and rename recovery', async () => {
  const f = fixture();
  assert.equal((await f.provider.poll(f.context, f.target)).pull.repositoryId, '110');
  f.s.fullName = 'fixture-org/renamed';
  const result = await f.provider.poll(f.context, f.target);
  assert.equal(result.observer.attribution, 'shared');
  assert.equal(result.observer.actorId, '31');
  assert.match(JSON.stringify(f.s.calls), /fixture-org\/renamed/);
  assert.ok(!JSON.stringify(result).includes('fixture_session_'));
  assert.deepEqual(f.mintCalls().map(x => x.body), Array.from({ length: 2 }, () => ({ repository_ids: [110],
    permissions: { metadata: 'read', pull_requests: 'read', checks: 'read' } })));
  assert.equal(f.s.calls.filter(x => x.verb === 'DELETE').length, 2);
});

for (const [name, flags, code, didMint] of [
  ['wrong signer', { wrongApp: true }, 'installation_denied', false],
  ['suspended installation', { suspended: true }, 'installation_denied', false],
  ['all-repositories installation', { allRepos: true }, 'installation_denied', false],
  ['overbroad permissions', { extraScope: true }, 'token_scope_mismatch', true],
  ['overbroad repository selection', { wideToken: true }, 'token_scope_mismatch', true],
  ['wrong immutable repository', { wrongRepo: true }, 'token_scope_mismatch', true],
  ['expired token', { expiryDelta: 0 }, 'token_scope_mismatch', true],
  ['excessive token lifetime', { expiryDelta: 7_200_000 }, 'token_scope_mismatch', true],
  ['partial check list', { partialChecks: true }, 'checks_incomplete', true],
  ['private poll rate limit', { rateLimited: true }, 'rate_limited', true],
]) {
  test(`${name} fails closed`, async () => {
    const f = fixture({ flags });
    await assert.rejects(f.provider.poll(f.context, f.target), { code, message: code });
    assert.equal(f.mintCalls().length, Number(didMint));
    assert.equal(f.s.calls.filter(x => x.verb === 'DELETE').length, Number(didMint));
  });
}

test('foreign workspace/project/principal and unmapped repository cause no network call', async () => {
  const f = fixture();
  for (const key of ['workspaceId', 'projectId', 'principalId']) {
    await assert.rejects(f.provider.poll({ ...f.context, [key]: 'foreign' }, f.target), { code: 'mapping_denied' });
  }
  await assert.rejects(f.provider.poll(f.context, { ...f.target, repositoryId: '999' }), { code: 'mapping_denied' });
  assert.deepEqual(f.s.calls, []);
});

test('provider revocation stops minting; internal revocation while minting discards the token', async () => {
  const f = fixture();
  f.s.external = false;
  await assert.rejects(f.provider.poll(f.context, f.target), { code: 'provider_access_denied', message: 'provider_access_denied' });
  assert.equal(f.mintCalls().length, 0);
  f.s.external = true;
  f.s.hooks.mint = () => { f.s.active = false; };
  await assert.rejects(f.provider.poll(f.context, f.target), { code: 'mapping_denied' });
  assert.equal(f.mintCalls().length, 1);
  assert.equal(f.s.calls.at(-1).path, '/installation/token');
  assert.ok(!f.s.calls.some(call => call.path.startsWith('/repos/')));
  await assert.rejects(f.provider.poll(f.context, f.target), { code: 'mapping_denied' });
  assert.equal(f.mintCalls().length, 1);
});

test('live-host profile cannot mint a merge token or dispatch a merge', async () => {
  const f = fixture({ flags: { liveReadProfile: true } });
  await assert.rejects(f.provider.merge(f.context, f.target, () => {}), { code: 'live_merge_blocked' });
  assert.deepEqual(f.s.calls, []);
});
