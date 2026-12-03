import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateInventory } from '../../infra/live-tests/github/preflight.mjs';

const fixture = new URL('./inventory.synthetic.json', import.meta.url);
const text = readFileSync(fixture, 'utf8');
const blocked = (code, ok = false) => ({ ok, code, liveMerge: 'blocked' });
const plan = edit => {
  const obj = JSON.parse(text);
  edit(obj);
  return JSON.stringify(obj);
};
const positive = i => i.repositories.positive;
const protection = i => positive(i).policy.protection;
const reviews = i => protection(i).required_pull_request_reviews;
const checks = i => protection(i).required_status_checks;

test('synthetic plan validates but never unlocks live merges', () => {
  assert.deepEqual(validateInventory(text), blocked('synthetic_plan_valid', true));
});

test('registered-plan syntax is not live authorization and expires at its deadline', () => {
  const at = '2030-01-01T01:00:00Z';
  const candidate = plan(i => { i.mode = 'registered-plan'; i.controls.validUntil = at; });
  assert.deepEqual(validateInventory(candidate, Date.parse(at) - 1), blocked('registered_plan_shape_valid', true));
  assert.deepEqual(validateInventory(candidate, Date.parse(at)), blocked('controls'));
  assert.deepEqual(validateInventory(plan(i => { i.mode = 'registered-plan'; })), blocked('controls'));
});

for (const [description, code, edit] of [
  ['unknown field', 'inventory_schema', i => { i.unexpected = 'do-not-print'; }],
  ['aliasing repositories', 'repositories', i => { i.repositories.negative.id = positive(i).id; }],
  ['unsafe repository ID', 'repositories', i => { positive(i).id = '9007199254740993'; }],
  ['public negative repository', 'repositories', i => { i.repositories.negative.private = false; }],
  ['rename collision', 'repositories', i => { positive(i).renameTo = i.repositories.negative.name.toUpperCase(); }],
  ['missing retarget control', 'branches', i => { positive(i).alternateRef = positive(i).targetRef; }],
  ['fully qualified branch', 'branches', i => { positive(i).targetRef = 'refs/heads/main'; }],
  ['observer with write permission', 'app_profile', i => { i.apps.observer.permissions.contents = 'write'; }],
  ['observer without policy read', 'app_profile', i => { delete i.apps.observer.permissions.administration; }],
  ['observer without scope-narrowing control', 'app_profile', i => { i.apps.observer.repositoryIds.pop(); }],
  ['writer with negative repo', 'app_profile', i => { i.apps.writer.repositoryIds.push(i.repositories.negative.id); }],
  ['observer uses all repos', 'app_profile', i => { i.apps.observer.selection = 'all'; }],
  ['GitHub Actions as trusted producer', 'app_profile', i => { i.apps.producer.appId = '15368'; }],
  ['writer matching observer bot', 'app_isolation', i => { i.apps.writer.actorId = i.apps.observer.actorId; }],
  ['writer matching producer App', 'app_isolation', i => { i.apps.writer.appId = i.apps.producer.appId; }],
  ['reviewer matching author', 'people', i => { i.people.reviewerProviderId = i.people.authorProviderId; }],
  ['reviewer matching observer bot', 'people', i => { i.people.reviewerProviderId = i.apps.observer.actorId; }],
  ['no independent isolation review reference', 'controls', i => { delete i.controls.isolationReviewRef; }],
  ['immutable base requirement', 'policy', i => { positive(i).policy.immutableBaseRequired = true; }],
  ['inactive inherited ruleset', 'policy', i => { positive(i).policy.repositoryRulesets.push({ enforcement: 'disabled' }); }],
  ['queue rule', 'policy', i => { positive(i).policy.activeBranchRules.push({ type: 'merge_queue' }); }],
  ['not enforcing admins', 'policy', i => { protection(i).enforce_admins.enabled = false; }],
  ['force pushes', 'policy', i => { protection(i).allow_force_pushes.enabled = true; }],
  ['deletions', 'policy', i => { protection(i).allow_deletions.enabled = true; }],
  ['no last-push approval', 'policy', i => { reviews(i).require_last_push_approval = false; }],
  ['omitted bypass list', 'policy', i => { delete reviews(i).bypass_pull_request_allowances.apps; }],
  ['an App bypass', 'policy', i => { reviews(i).bypass_pull_request_allowances.apps.push(90302); }],
  ['more approvals than the grant binds', 'policy', i => { reviews(i).required_approving_review_count = 2; }],
  ['non-strict checks', 'policy', i => { checks(i).strict = false; }],
  ['unpinned context', 'policy', i => { checks(i).checks[0].app_id = -1; }],
  ['check from impostor', 'policy', i => { checks(i).checks[0].app_id = Number(i.apps.impostor.appId); }],
  ['unsupported extra protection', 'policy', i => { protection(i).required_linear_history = { enabled: true }; }],
  ['missing race coverage', 'case_coverage', i => { i.cases = i.cases.filter(c => c !== 'retarget-after-read'); }],
  ['duplicate case coverage', 'case_coverage', i => { i.cases[1] = i.cases[0]; }],
  ['self-declared provider results', 'case_coverage', i => { i.cases[0] = { case: 'fresh', result: 'passed' }; }],
]) {
  test(`fails closed: ${description}`, () => assert.deepEqual(validateInventory(plan(edit)), blocked(code)));
}

test('rejects malformed, duplicate (including escaped) and oversized JSON', () => {
  assert.deepEqual(validateInventory('not JSON'), blocked('invalid_json'));
  assert.deepEqual(validateInventory('{"key":0,"k\\u0065y":1}'), blocked('duplicate_key'));
  assert.deepEqual(validateInventory(text.replace('"strict": true', '"strict": false, "strict": true')), blocked('duplicate_key'));
  assert.deepEqual(validateInventory(' '.repeat(16385)), blocked('inventory_size'));
});

test('CLI reads the explicit fixture only, exits nonzero on read/usage failure, and outputs no path or input', () => {
  const cli = fileURLToPath(new URL('../../infra/live-tests/github/preflight.mjs', import.meta.url));
  for (const [args, status, expected] of [
    [[fileURLToPath(fixture)], 0, blocked('synthetic_plan_valid', true)],
    [[fileURLToPath(new URL('.', fixture))], 1, blocked('inventory_unreadable')],
    [['no-such-inventory-do-not-print.json'], 1, blocked('inventory_unreadable')],
    [[], 1, blocked('inventory_unreadable')],
  ]) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: {} });
    assert.equal(result.status, status);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, JSON.stringify(expected) + '\n');
  }
});
