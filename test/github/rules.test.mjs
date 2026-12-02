import assert from 'node:assert/strict';
import test from 'node:test';
import { classicRequirements, producerRoster, verifyRequiredRuns } from '../../apps/api/github/rules.mjs';

function protectionFixture() {
  return {
    required_status_checks: { strict: true, contexts: ['ci'], checks: [{ context: 'ci', app_id: 900 }] },
    enforce_admins: { enabled: true }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false },
    required_pull_request_reviews: { dismiss_stale_reviews: true, require_last_push_approval: true,
      require_code_owner_reviews: false, required_approving_review_count: 1,
      bypass_pull_request_allowances: { users: [], teams: [], apps: [] } },
  };
}

test('classic protection requires a complete one-to-one app-pinned context set in stable order', () => {
  const protection = protectionFixture();
  protection.required_status_checks.contexts.unshift('z-ci');
  protection.required_status_checks.checks.unshift({ context: 'z-ci', app_id: 901 });
  assert.deepEqual(classicRequirements(protection, producerRoster(['901', '900'], '11')), {
    requiredApprovingReviewCount: 1, requirements: [{ name: 'ci', appId: '900' }, { name: 'z-ci', appId: '901' }],
  });
});

test('producer roster excludes absent, duplicate, shared Actions and observer identities', () => {
  for (const ids of [undefined, [], Array(1), ['900', '900'], ['15368'], ['11'], [900]]) {
    assert.equal(producerRoster(ids, '11'), null);
  }
});

const status = p => p.required_status_checks;
const review = p => p.required_pull_request_reviews;
for (const [name, tamper] of [
  ['strict disabled', p => { status(p).strict = false; }],
  ['strict omitted', p => { delete status(p).strict; }],
  ['status-only contexts', p => { status(p).checks = []; }],
  ['extra legacy context', p => { status(p).contexts.push('legacy'); }],
  ['different check context', p => { status(p).contexts = ['unexpected']; }],
  ['duplicate contexts', p => { status(p).contexts.push('ci'); status(p).checks.push(status(p).checks[0]); }],
  ['untrimmed context', p => { status(p).contexts = [' ci']; }],
  ['unrestricted producer', p => { status(p).checks[0].app_id = -1; }],
  ['null producer', p => { status(p).checks[0].app_id = null; }],
  ['unsafe producer', p => { status(p).checks[0].app_id = Number.MAX_SAFE_INTEGER + 1; }],
  ['unprovisioned producer', p => { status(p).checks[0].app_id = 901; }],
  ['administrator bypass', p => { p.enforce_admins.enabled = false; }],
  ['disabled profile', p => { p.enabled = false; }],
  ['missing bypass evidence', p => { delete review(p).bypass_pull_request_allowances; }],
  ['missing App bypass evidence', p => { delete review(p).bypass_pull_request_allowances.apps; }],
  ...['users', 'teams', 'apps'].map(key => [`${key} bypass`, p => { review(p).bypass_pull_request_allowances[key] = [{ id: 12 }]; }]),
  ['unknown bypass', p => { review(p).bypass_pull_request_allowances.roles = []; }],
  ['reviews omitted', p => { delete p.required_pull_request_reviews; }],
  ['no reviews', p => { review(p).required_approving_review_count = 0; }],
  ['stale review remains active', p => { review(p).dismiss_stale_reviews = false; }],
  ['no last-push approval', p => { delete review(p).require_last_push_approval; }],
  ['code-owner review variant', p => { review(p).require_code_owner_reviews = true; }],
  ['review dismissal restrictions', p => { review(p).dismissal_restrictions = { users: [] }; }],
  ['force-push bypass', p => { p.allow_force_pushes.enabled = true; }],
  ['branch deletion', p => { p.allow_deletions.enabled = true; }],
  ['push restrictions', p => { p.restrictions = { users: [], teams: [], apps: [] }; }],
  ['linear history', p => { p.required_linear_history = { enabled: true }; }],
  ['unknown protection setting', p => { p.merge_queue = { enabled: false }; }],
]) test(`classic protection rejects ${name}`, () => {
  const protection = protectionFixture();
  tamper(protection);
  assert.equal(classicRequirements(protection, ['900']), null);
});

test('provider run evidence requires an unambiguous completed success from the bound App and head', () => {
  const head = 'a'.repeat(40);
  const run = { name: 'ci', appId: '900', runId: '888', headSha: head, status: 'completed', conclusion: 'success' };
  const required = [{ name: 'ci', appId: '900' }];
  assert.deepEqual(verifyRequiredRuns(required, [run], head), [{ ...required[0], runId: '888' }]);
  for (const runs of [[], [run, { ...run, runId: '889' }], [run, { ...run, appId: '901', runId: '889' }],
    [run, { ...run, name: 'different' }], [{ ...run, appId: '901' }], [{ ...run, appSlug: 'GitHub-Actions' }],
    [{ ...run, headSha: 'b'.repeat(40) }], [{ ...run, status: 'queued' }], [{ ...run, conclusion: 'neutral' }]]) {
    assert.equal(verifyRequiredRuns(required, runs, head), null);
  }
});
