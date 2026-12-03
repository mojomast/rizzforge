import assert from 'node:assert/strict';
import test from 'node:test';
import { createGitHubAdapter } from '../../apps/api/github/adapter.mjs';
import { approvedReview, fixture } from './fixture.mjs';

test('narrow just-in-time polling uses immutable IDs, explicit shared attribution and rename recovery', async () => {
  const f = fixture();
  assert.equal((await f.provider.poll(f.context, f.target)).pull.repositoryId, '110');
  f.s.fullName = 'fixture-org/renamed';
  const result = await f.provider.poll(f.context, f.target);
  assert.equal(result.observer.attribution, 'shared');
  assert.equal(result.observer.actorId, '31');
  assert.match(JSON.stringify(f.s.calls), /fixture-org\/renamed/);
  assert.ok(!f.s.calls.some(call => call.path.endsWith('/reviews')));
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

function policyFixture() {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const headSha = 'a'.repeat(40), baseSha = 'b'.repeat(40);
  const context = { workspaceId: 'ws', projectId: 'proj', principalId: 'observer' };
  const target = { repositoryId: '110', pullNumber: 4, targetRef: 'release/main' };
  const row = { ...context, purpose: 'poll', repositoryId: target.repositoryId, active: true, revision: 'mapping-1',
    appId: '11', installationId: '21', actorId: '31', attribution: 'shared', trustedCheckAppIds: ['900'] };
  const repo = '/repos/synthetic/new-name';
  const branch = `${repo}/branches/release%2Fmain`;
  const s = { calls: [], row, repo, branch, hook: () => {},
    repoBody: { id: 110, full_name: 'synthetic/new-name' },
    branchBody: { name: target.targetRef, protected: true, commit: { sha: baseSha } },
    pr: { number: 4, base: { repo: { id: 110 }, ref: target.targetRef, sha: baseSha }, head: { sha: headSha },
      state: 'open', merged: false, draft: false, mergeable: true, user: { id: 41 } },
    protection: { required_status_checks: { strict: true, contexts: ['ci'], checks: [{ context: 'ci', app_id: 900 }] },
      enforce_admins: { enabled: true }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false },
      required_pull_request_reviews: { dismiss_stale_reviews: true, require_code_owner_reviews: false,
        require_last_push_approval: true, required_approving_review_count: 1,
        bypass_pull_request_allowances: { users: [], teams: [], apps: [] } } },
    rulesets: [], rules: [], runPath: `${repo}/commits/${headSha}/check-runs`,
    reviewPath: `${repo}/pulls/4/reviews`, reviews: [approvedReview()],
    suites: { total_count: 1, check_suites: [{ id: 787 }] },
    runs: [{ id: 888, name: 'ci', app: { id: 900 }, head_sha: headSha, status: 'completed', conclusion: 'success' }] };
  const provider = createGitHubAdapter({ enableFixtureMerge: true, clock: () => now, loadMapping: async () => s.row,
    getAppJwt: async () => 'synthetic-only', fetch: async (url, init) => {
      const { pathname: path, search, origin } = new URL(url);
      assert.equal(origin, 'https://github.fixture.invalid');
      assert.equal(init.redirect, 'error');
      assert.equal(init.cache, 'no-store');
      s.calls.push({ path, search, verb: init.method });
      const overridden = s.hook(path, init.method);
      if (overridden) return overridden;
      if (path === '/app') return Response.json({ id: 11 });
      if (path === '/app/installations/21') return Response.json({ id: 21, app_id: 11, repository_selection: 'selected', suspended_at: null });
      if (path.endsWith('/access_tokens')) {
        const body = JSON.parse(init.body);
        assert.deepEqual(body, { repository_ids: [110], permissions: { metadata: 'read', pull_requests: 'read',
          checks: 'read', administration: 'read', contents: 'read' } });
        return Response.json({ token: 'synthetic-scoped', permissions: body.permissions,
          expires_at: new Date(now + 60_000).toISOString() }, { status: 201 });
      }
      if (path === '/installation/token' && init.method === 'DELETE') return new Response(null, { status: 204 });
      if (path === '/installation/repositories')
        return Response.json({ total_count: 1, repositories: [{ id: 110, full_name: 'synthetic/new-name' }] });
      if (path === repo) return Response.json(s.repoBody);
      if (path === branch) return Response.json(s.branchBody);
      if (path === `${branch}/protection`) return Response.json(s.protection);
      if (path === `${repo}/pulls/4`) return Response.json(s.pr);
      if (path === s.reviewPath) {
        assert.equal(search, '?per_page=100');
        assert.equal(init.method, 'GET');
        return Response.json(s.reviews);
      }
      if (path === `${repo}/rulesets`) {
        assert.equal(search, '?includes_parents=true&per_page=100');
        return Response.json(s.rulesets);
      }
      if (path === `${repo}/rules/branches/release%2Fmain`) {
        assert.equal(search, '?per_page=100');
        return Response.json(s.rules);
      }
      if (path === `${repo}/commits/${headSha}/check-suites`) {
        assert.equal(search, '?per_page=100');
        return Response.json(s.suites);
      }
      if (path === s.runPath) {
        assert.equal(search, '?filter=all&per_page=100');
        return Response.json({ total_count: s.runs.length, check_runs: s.runs });
      }
      throw new Error('unexpected synthetic path');
    } });
  return { s, headSha, baseSha, poll: overrides => provider.poll(context, { ...target, ...overrides }, { policy: true }) };
}

test('policy read derives an immutable repo/ref/head/base observation and pinned check runs, ignoring target assertions', async () => {
  const f = policyFixture();
  const result = await f.poll({ fullName: 'foreign/wrong', rules: { strictChecks: false }, trustedCheckAppIds: ['999'] });
  assert.deepEqual(result.policy, { profile: 'classic_strict_v1', repositoryId: '110', pullNumber: 4,
    targetRef: 'release/main', baseSha: f.baseSha, headSha: f.headSha, requiredApprovingReviewCount: 1,
    requiredChecks: [{ name: 'ci', appId: '900', runId: '888' }],
    reviews: [{ reviewId: '511', reviewerProviderId: '411', reviewerType: 'User', commitSha: f.headSha,
      state: 'APPROVED', submittedAt: '2026-01-01T11:59:00Z' }] });
  assert.ok(Object.isFrozen(result.policy.requiredChecks[0]));
  assert.ok(Object.isFrozen(result.policy.reviews));
  assert.ok(Object.isFrozen(result.policy.reviews[0]));
  assert.ok(!JSON.stringify(result).includes('synthetic-scoped'));
  assert.ok(!('trustedCheckAppIds' in result.observer));
  assert.equal(f.s.calls.filter(call => call.path === f.s.repo).length, 2);
  assert.deepEqual(f.s.calls.filter(call => call.verb !== 'GET').map(call => call.verb), ['POST', 'DELETE']);
});

for (const [name, mutate, code] of [
  ['path rebound to another repository', s => { s.repoBody.id = 111; }, 'provider_repository_mismatch'],
  ['unprotected branch', s => { s.branchBody.protected = false; }, 'provider_policy_incompatible'],
  ['base drift', s => { s.branchBody.commit.sha = 'c'.repeat(40); }, 'stale_base'],
  ['inherited ruleset', s => { s.rulesets = [{ id: 1, source_type: 'Organization', enforcement: 'active' }]; }, 'provider_policy_incompatible'],
  ['disabled ruleset', s => { s.rulesets = [{ id: 1, enforcement: 'disabled' }]; }, 'provider_policy_incompatible'],
  ['merge queue', s => { s.rules = [{ type: 'merge_queue' }]; }, 'provider_policy_incompatible'],
  ['paginated rulesets', s => { s.hook = path => path.endsWith('/rulesets') ?
    Response.json([], { headers: { link: '<https://github.fixture.invalid/page2>; rel="next"' } }) : null; }, 'provider_policy_incompatible'],
  ['paginated reviews', s => { s.hook = path => path === s.reviewPath ?
    Response.json(s.reviews, { headers: { link: '<https://example.invalid/must-not-follow>; rel="next"' } }) : null; }, 'reviews_incomplete'],
  ['full review page with no pagination header', s => { s.reviews = Array.from({ length: 100 }, (_, i) =>
    approvedReview({ id: 511 + i, user: { id: 411 + i, type: 'User' } })); }, 'reviews_incomplete'],
  ['malformed review page', s => { s.reviews = { total_count: 1, reviews: s.reviews }; }, 'reviews_incomplete'],
  ['unreadable reviews', s => { s.hook = path => path === s.reviewPath ?
    Response.json({ private: 'not returned' }, { status: 404 }) : null; }, 'provider_access_denied'],
  ['review with unsafe provider identity', s => { s.reviews[0].user.id = Number.MAX_SAFE_INTEGER + 1; }, 'provider_review_not_verified'],
  ['unreadable rules', s => { s.hook = path => path.includes('/rules/branches/') ?
    Response.json({ private: 'not returned' }, { status: 404 }) : null; }, 'provider_access_denied'],
  ['unstable checks listing', s => { s.suites.total_count = 1001; }, 'checks_incomplete'],
  ['same-name wrong App', s => { s.runs[0].app.id = 999; }, 'check_not_verified'],
  ['same-name conflicting App', s => { s.runs.push({ ...s.runs[0], id: 889, app: { id: 999 } }); }, 'check_not_verified'],
  ['roster drift after policy read', s => { s.hook = path => { if (path === s.runPath) s.row.trustedCheckAppIds = ['999']; }; }, 'mapping_changed'],
  ['retarget during reads', s => { s.hook = path => { if (path === s.runPath) s.pr.base.ref = 'other'; }; }, 'pull_scope_changed'],
]) test(`policy read fails closed on ${name}, regardless of target assertions`, async () => {
  const f = policyFixture();
  mutate(f.s);
  await assert.rejects(f.poll({ strictChecks: true, noBypass: true, appId: '900', rules: { targetPinned: true } }), { code });
  assert.equal(f.s.calls.at(-1).verb, 'DELETE');
  assert.ok(!f.s.calls.some(call => call.verb === 'PUT'));
});

test('missing trusted producer roster denies before mint; a caller-supplied roster cannot substitute', async () => {
  const f = policyFixture();
  delete f.s.row.trustedCheckAppIds;
  await assert.rejects(f.poll({ trustedCheckAppIds: ['900'] }), { code: 'provider_policy_incompatible' });
  assert.deepEqual(f.s.calls, []);
});
