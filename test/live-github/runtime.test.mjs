import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createGitHubAdapter } from '../../apps/api/github/adapter.mjs';
import { loadRuntimeConfig, validateRuntimeConfig } from '../../infra/live-tests/github/runtime.mjs';

const inventoryPath = fileURLToPath(new URL('./inventory.synthetic.json', import.meta.url));
const overlayPath = fileURLToPath(new URL('./runtime.synthetic.json', import.meta.url));
const templatePath = fileURLToPath(new URL('../../infra/live-tests/github/runtime.template.json', import.meta.url));
const cli = fileURLToPath(new URL('../../infra/live-tests/github/runtime.mjs', import.meta.url));
const inventory = readFileSync(inventoryPath, 'utf8');
const overlay = readFileSync(overlayPath, 'utf8');
const template = readFileSync(templatePath, 'utf8');
const edit = (text, mutate) => {
  const data = JSON.parse(text);
  mutate(data);
  return JSON.stringify(data);
};
const blocked = (code, ok = false) => ({ ok, code, liveMerge: 'blocked' });
const rejected = code => ({ status: blocked(code), inputs: null });
const queryOf = ({ revision, ...query }) => query;
const [worker, second] = JSON.parse(overlay).pollAllowlist;

test('explicit synthetic allowlist projects only the two same-repo observer candidates', async () => {
  const { status, inputs } = await loadRuntimeConfig(inventoryPath, overlayPath);
  assert.deepEqual(status, blocked('synthetic_poll_inputs_valid', true));
  assert.equal(inputs.mode, 'synthetic');
  assert.equal(inputs.restApiVersion, '2026-03-10');
  assert.equal(inputs.validUntil, null);
  assert.deepEqual(inputs.expected, {
    repositoryId: '90101', targetRef: 'rf-live-target', alternateRef: 'rf-live-alternate', method: 'merge',
    reviewerProviderId: '90602', check: { name: 'rf-live/verification', appId: '90303' },
  });
  for (const entry of [worker, second]) {
    const row = inputs.lookupPollMapping(queryOf(entry));
    assert.deepEqual(row, { ...entry, active: true, appId: '90301', installationId: '90401', actorId: '90501',
      attribution: 'shared', trustedCheckAppIds: ['90303'] });
    assert.ok([inputs, inputs.expected, inputs.expected.check, row, row.trustedCheckAppIds].every(Object.isFrozen));
  }
  const selector = queryOf(worker);
  for (const invalid of [null, {}, { ...selector, workspaceId: 'another' }, { ...selector, projectId: 'another' },
    { ...selector, principalId: 'another' }, { ...selector, purpose: 'merge' }, { ...selector, purpose: 'reconcile' },
    { ...selector, repositoryId: '90102' }, { ...selector, repositoryId: 90101 },
    { ...selector, targetRef: 'rf-live-alternate' }, { ...selector, appId: '90302' }]) {
    assert.equal(inputs.lookupPollMapping(invalid), null);
  }
});

const deadline = '2030-05-21T12:01:00Z';
// Still invented test data: exercise the registered-plan schema, not a registration.
const registered = edit(inventory, i => { i.mode = 'registered-plan'; i.controls.validUntil = deadline; });
const registeredOverlay = edit(overlay, c => { c.mode = 'registered-plan'; });

test('registered shape is not authorization, and deadline binds load and later lookup', () => {
  let now = Date.parse(deadline) - 1;
  const clock = () => now;
  const { status, inputs } = validateRuntimeConfig(registered, registeredOverlay, clock);
  assert.deepEqual(status, blocked('registered_poll_input_shape_valid', true));
  assert.equal(inputs.mode, 'registered-plan');
  assert.equal(inputs.validUntil, deadline);
  assert.ok(inputs.lookupPollMapping(queryOf(worker)));
  assert.deepEqual(validateRuntimeConfig(registered, template, clock), rejected('poll_allowlist'));
  assert.deepEqual(validateRuntimeConfig(registered, overlay, clock), rejected('runtime_schema'));
  assert.deepEqual(validateRuntimeConfig(inventory, registeredOverlay, clock), rejected('runtime_schema'));
  now++;
  assert.equal(inputs.lookupPollMapping(queryOf(worker)), null);
  assert.deepEqual(validateRuntimeConfig(registered, registeredOverlay, clock), rejected('controls'));
  now = NaN;
  assert.equal(inputs.lookupPollMapping(queryOf(worker)), null);
  assert.deepEqual(validateRuntimeConfig(registered, registeredOverlay, clock), rejected('runtime_clock'));
});

test('inventory preflight cannot be bypassed by a valid overlay', () => {
  for (const [code, mutate] of [
    ['app_profile', i => { i.apps.observer.permissions.contents = 'write'; }],
    ['branches', i => { i.repositories.positive.alternateRef = i.repositories.positive.targetRef; }],
    ['policy', i => { i.repositories.positive.policy.protection.required_status_checks.checks[0].app_id = 90304; }],
    ['people', i => { i.people.reviewerProviderId = i.people.authorProviderId; }],
    ['repositories', i => { i.repositories.negative.id = i.repositories.positive.id; }],
  ]) assert.deepEqual(validateRuntimeConfig(edit(inventory, mutate), overlay), rejected(code));
  assert.deepEqual(validateRuntimeConfig('{"mode":0,"mode":1}', overlay), rejected('duplicate_key'));
});

test('overlay rejects unknown keys, duplicate keys, wider selectors and dispatch options', () => {
  for (const [code, mutate] of [
    ['runtime_schema', c => { c.dispatch = 'enabled'; }],
    ['runtime_schema', c => { delete c.dispatch; }],
    ['runtime_schema', c => { c.enableFixtureMerge = true; }],
    ['runtime_schema', c => { c.signer = 'do-not-print'; }],
    ['poll_allowlist', c => { c.pollAllowlist = []; }],
    ['poll_allowlist', c => { c.pollAllowlist.pop(); }],
    ['poll_allowlist', c => { c.pollAllowlist.push({ ...worker, repositoryId: '90102' }); }],
    ['poll_allowlist', c => { c.pollAllowlist[1].principalId = worker.principalId; }],
    ['poll_allowlist', c => { c.pollAllowlist[1].revision = worker.revision; }],
    ['poll_allowlist', c => { c.pollAllowlist[0].repositoryId = '90102'; }],
    ['poll_allowlist', c => { c.pollAllowlist[0].purpose = 'merge'; }],
    ['poll_allowlist', c => { c.pollAllowlist[0].workspaceId = '*'; }],
    ['poll_allowlist', c => { c.pollAllowlist[0].projectId = 'other-project'; }],
    ['poll_allowlist', c => { c.pollAllowlist[0].trustedCheckAppIds = ['90304']; }],
    ['poll_allowlist', c => { c.pollAllowlist[0].reviewerProviderId = '90601'; }],
    ['poll_allowlist', c => { delete c.pollAllowlist[0].revision; }],
  ]) assert.deepEqual(validateRuntimeConfig(inventory, edit(overlay, mutate)), rejected(code));
  assert.deepEqual(validateRuntimeConfig(inventory, 'not JSON'), rejected('runtime_json'));
  assert.deepEqual(validateRuntimeConfig(inventory, ' '.repeat(16385)), rejected('runtime_size'));
  assert.deepEqual(validateRuntimeConfig(inventory, overlay.replace('"dispatch":', '"dispatc\\u0068":"enabled","dispatch":')),
    rejected('runtime_schema'));
  assert.deepEqual(validateRuntimeConfig(inventory, overlay.replace('"purpose":', '"purpose":"merge","purpose":')),
    rejected('runtime_schema'));
});

test('unmodified provider adapter blocks dispatch before lookup, signer, or transport', async () => {
  const { inputs } = await loadRuntimeConfig(inventoryPath, overlayPath);
  const called = [];
  const adapter = createGitHubAdapter({
    fetch: () => { called.push('fetch'); },
    getAppJwt: () => { called.push('signer'); },
    loadMapping: query => { called.push('lookup'); return inputs.lookupPollMapping(query); },
  });
  await assert.rejects(adapter.merge(queryOf(worker), { repositoryId: worker.repositoryId, pullNumber: 1,
    headSha: 'a'.repeat(40), method: 'merge' }, () => { called.push('marker'); }), { code: 'live_merge_blocked' });
  assert.deepEqual(called, []);
});

test('CLI requires explicit files and emits only static, blocked verdicts', () => {
  const missing = 'missing-private-path-do-not-print.json';
  for (const [args, exitCode, status] of [
    [[inventoryPath, overlayPath], 0, blocked('synthetic_poll_inputs_valid', true)],
    [[inventoryPath, templatePath], 1, blocked('runtime_schema')],
    [[inventoryPath, missing], 1, blocked('runtime_input_unreadable')],
    [[fileURLToPath(new URL('.', import.meta.url)), overlayPath], 1, blocked('runtime_input_unreadable')],
    [[inventoryPath], 1, blocked('runtime_usage')],
    [[inventoryPath, overlayPath, 'do-not-print'], 1, blocked('runtime_usage')],
  ]) {
    const child = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: {} });
    assert.equal(child.status, exitCode);
    assert.equal(child.stderr, '');
    assert.equal(child.stdout, JSON.stringify(status) + '\n');
  }
});
