import assert from 'node:assert/strict';
import { createGitHubAdapter, createMergeBroker, GITHUB_API_VERSION, mergeEvidenceDigest } from '../../apps/api/github/index.mjs';

export const HEAD = 'a'.repeat(40);
export const BASE = 'b'.repeat(40);
export const CHANGED = 'c'.repeat(40);
export const MERGED = 'd'.repeat(40);
const clone = structuredClone;
const json = (body, status = 200, headers) => Response.json(body, { status, headers });
const context = { workspaceId: 'ws', projectId: 'project', principalId: 'worker' };
const key = { workspaceId: 'ws', projectId: 'project', id: 'intent-1', revision: 1 };

export const approvedReview = (overrides = {}) => ({ id: 511, user: { id: 411, type: 'User', login: 'fixture-reviewer' },
  state: 'APPROVED', commit_id: HEAD, submitted_at: '2026-01-01T11:59:00Z', ...overrides });

export function fixture({ flags = {}, correlateReceipt } = {}) {
  const providerTime = Date.parse('2026-01-01T12:00:00Z');
  const s = { now: providerTime, external: true, active: true, mergeActive: true, calls: [], effects: [],
    fullName: 'fixture-org/project', hooks: {}, flags, stamp: 'gate-1', updates: [] };
  const clock = () => s.now;
  const target = { repositoryId: '110', pullNumber: 4, targetRef: 'main', headSha: HEAD,
    verifiedBaseSha: BASE, policyVersion: 2, method: 'squash', expiresAt: '2026-01-01T12:05:00Z' };
  const review = { id: 'review-1', revision: 1, submitterId: 'agent', reviewerId: 'reviewer', reviewerProviderId: '411',
    headSha: HEAD, artifactDigest: 'f'.repeat(64), active: true, independent: true, verdict: 'approve' };
  const requiredChecks = [{ name: 'ci', appId: '900', runId: '888' }];
  target.evidenceDigest = mergeEvidenceDigest(target, review, requiredChecks);
  s.gate = { target, stamp: s.stamp, approvalActive: true, approverKind: 'human', approverId: 'human', pause: false,
    authorized: true, workerPrincipalId: 'worker', policyVersion: 2, mode: 'manual_exact_head', review, requiredChecks,
    immutableBaseRequired: false, writer: { appId: '12', installationId: '22', actorId: '32' } };
  s.pr = { number: 4, base: { repo: { id: 110 }, ref: 'main', sha: BASE }, head: { sha: HEAD },
    user: { id: 410 }, state: 'open', merged: false, draft: false, mergeable: true };
  s.reviews = [approvedReview()];
  s.runs = [{ name: 'ci', app: { id: 900 }, id: 888, head_sha: HEAD, status: 'completed', conclusion: 'success' }];
  s.branch = { name: 'main', protected: true, commit: { sha: BASE } };
  s.rulesets = [];
  s.rules = [];
  s.protection = { required_status_checks: { strict: true, contexts: ['ci'], checks: [{ context: 'ci', app_id: 900 }] },
    enforce_admins: { enabled: true }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false },
    required_pull_request_reviews: { dismiss_stale_reviews: true, require_last_push_approval: true,
      require_code_owner_reviews: false, required_approving_review_count: 1,
      bypass_pull_request_allowances: { users: [], teams: [], apps: [] } } };
  s.record = { ...key, state: 'authorized', target: clone(target), workerPrincipalId: 'worker', approverId: 'human' };
  const maps = Object.fromEntries(['poll', 'merge'].map((purpose, index) => [purpose, { ...context, repositoryId: '110',
    active: true, purpose, revision: 'map-1', appId: `${11 + index}`, installationId: `${21 + index}`,
    actorId: `${31 + index}`, attribution: purpose === 'poll' ? 'shared' : 'dedicated' }]));
  s.maps = maps;
  maps.poll.trustedCheckAppIds = ['900'];
  const loadMapping = async lookup => {
    const row = maps[lookup.purpose];
    if (!s.active || (lookup.purpose === 'merge' && !s.mergeActive)) return null;
    return clone(row); // Adapter must reject a row mismatching caller scope, even if lookup does not filter.
  };
  const sessions = new Map();
  async function fetch(url, init) {
    const { origin, pathname: path, search } = new URL(url);
    assert.equal(origin, flags.liveReadProfile ? 'https://api.github.com' : 'https://github.fixture.invalid');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['x-github-api-version'], GITHUB_API_VERSION);
    const verb = init.method;
    const auth = init.headers.authorization.slice('Bearer '.length);
    const body = init.body && JSON.parse(init.body);
    s.calls.push({ verb, path, search, body });
    await s.hooks.request?.({ verb, path });
    if (path === '/app') return json({ id: flags.wrongApp ? 99 : Number(auth.slice(4)) });
    if (/^\/app\/installations\/\d+$/.test(path)) {
      if (!s.external) return json({ message: 'fixture provider detail' }, 404);
      return json({ id: Number(path.split('/').at(-1)), app_id: Number(auth.slice(4)),
        repository_selection: flags.allRepos ? 'all' : 'selected', suspended_at: flags.suspended ? 'yesterday' : null });
    }
    if (path.endsWith('/access_tokens') && verb === 'POST') {
      const mode = body.permissions.contents === 'write' ? 'merge' : body.permissions.administration === 'read' ? 'policy' : 'poll';
      const fake = `fixture_session_${s.calls.length}`;
      sessions.set(fake, mode);
      await s.hooks.mint?.(mode);
      return json({ token: fake, expires_at: new Date(providerTime + (flags.expiryDelta ?? 3_600_000)).toISOString(),
        permissions: { ...body.permissions, ...(flags.extraScope && { issues: 'write' }) } }, 201);
    }
    const mode = sessions.get(auth);
    assert.ok(mode, 'installation token required');
    if (path === '/installation/token' && verb === 'DELETE') {
      sessions.delete(auth);
      return new Response(null, { status: 204 });
    }
    if (!s.external) return json({ message: 'fixture provider detail' }, 404);
    if (path === '/installation/repositories') return json({ total_count: flags.wideToken ? 2 : 1,
      repositories: [{ id: flags.wrongRepo ? 999 : 110, full_name: s.fullName }] });
    const repo = `/repos/${s.fullName}`;
    if (path === `${repo}/pulls/4`) return json(s.pr);
    if (path === `${repo}/pulls/4/reviews`) {
      assert.equal(mode, 'policy');
      assert.equal(verb, 'GET');
      assert.equal(search, '?per_page=100');
      return json(s.reviews, 200, s.reviewHeaders);
    }
    if (path === repo || [`${repo}/branches/main`, `${repo}/branches/main/protection`, `${repo}/rulesets`,
      `${repo}/rules/branches/main`, `${repo}/commits/${s.pr.head.sha}/check-suites`].includes(path)) {
      assert.equal(mode, 'policy');
      if (path === repo) return json({ id: 110, full_name: s.fullName });
      if (path === `${repo}/branches/main`) return json(s.branch);
      if (path === `${repo}/branches/main/protection`) return json(s.protection);
      if (path === `${repo}/rulesets`) return json(s.rulesets);
      if (path === `${repo}/rules/branches/main`) return json(s.rules);
      return json({ total_count: 1, check_suites: [{ id: 887 }] });
    }
    if (path === `${repo}/commits/${s.pr.head.sha}/check-runs`) {
      assert.ok(mode === 'poll' || mode === 'policy');
      assert.equal(search, '?filter=all&per_page=100');
      if (flags.rateLimited) return json({}, 403, { 'retry-after': '10' });
      return json({ total_count: s.runs.length + (flags.partialChecks ? 1 : 0), check_runs: s.runs });
    }
    if (path === `${repo}/pulls/4/merge` && verb === 'PUT') {
      assert.equal(mode, 'merge');
      assert.deepEqual(Object.keys(body).sort(), ['merge_method', 'sha']);
      await s.hooks.send?.();
      if (s.pr.head.sha !== body.sha) return json({}, 409);
      if (s.pr.base.sha !== BASE || s.pr.base.ref !== 'main' || flags.providerReviewDenied) return json({}, 405);
      if (flags.timeoutBeforeEffect) throw new Error('fixture transport unavailable');
      s.pr = { ...s.pr, state: 'closed', merged: true, merge_commit_sha: MERGED, merged_by: { id: 32 } };
      s.effects.push({ headSha: body.sha, method: body.merge_method });
      if (flags.timeoutAfterEffect) throw new Error('fixture response lost');
      if (flags.malformedSuccess) return json({ merged: true, sha: 'not-a-sha' });
      return json({ merged: true, sha: MERGED });
    }
    return json({}, 404);
  }

  const scoped = lookup => ['workspaceId', 'projectId', 'id'].every(k => s.record[k] === lookup[k]);
  const held = lookup => scoped(lookup) && s.record.revision === lookup.revision;
  const advance = attrs => { s.record = { ...s.record, ...clone(attrs), revision: s.record.revision + 1 };
    s.updates.push(s.record.state); return clone(s.record); };
  const store = {
    async claim(lookup) {
      if (held(lookup) && s.record.state === 'authorized') return advance({ state: 'dispatching' });
      return null;
    },
    async beginSend(lookup) {
      await s.hooks.beginSend?.();
      if (!held(lookup) || s.record.state !== 'dispatching' || s.record.sent || !s.gate.approvalActive ||
          lookup.stamp !== s.stamp || !s.gate.authorized || s.gate.pause || s.now >= Date.parse(s.record.target.expiresAt) ||
          !s.active || !s.mergeActive || lookup.writer.revision !== maps.merge.revision) return false;
      s.record = { ...s.record, sent: true, writer: clone(lookup.writer) };
      await s.hooks.afterBeginSend?.();
      return true;
    },
    async finish(lookup, outcome) {
      await s.hooks.finish?.();
      if (!held(lookup) || !['dispatching', 'reconciling'].includes(s.record.state)) return null;
      if (s.record.state === outcome.state && s.record.reason === outcome.reason &&
          JSON.stringify(s.record.observation) === JSON.stringify(outcome.observation)) return clone(s.record);
      return advance(outcome);
    },
    async getReconciling(lookup) { return scoped(lookup) && s.record.state === 'reconciling' ? clone(s.record) : null; },
  };
  const provider = createGitHubAdapter({ fetch, loadMapping, getAppJwt: async ({ appId }) => `jwt_${appId}`,
    clock, enableFixtureMerge: !flags.liveReadProfile });
  const loadGate = async args => {
    await s.hooks.loadGate?.(args.phase);
    return { ...clone(s.gate), stamp: s.stamp };
  };
  const newBroker = (testProvider = provider) => createMergeBroker({ provider: testProvider, store, loadGate, clock, correlateReceipt });
  return { s, key: clone(key), context: clone(context), target: clone(target), provider, newBroker,
    mergeCalls: () => s.calls.filter(call => call.verb === 'PUT'), mintCalls: () => s.calls.filter(call => call.verb === 'POST') };
}
