import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { validate } from '../../infra/live-tests/tailcat/validate.mjs';

const root = new URL('../../infra/live-tests/tailcat/', import.meta.url);
const plan = JSON.parse(readFileSync(new URL('plan.json', root)));
const example = new URL('unrun.json', root);
const fresh = () => JSON.parse(readFileSync(example));
const fake = c => c.repeat(64);
const operator = () => ({ ...fresh(), profile: 'operator', hosts: { server: fake('a'), client: fake('b') },
  peerReceipt: fake('c'), inputs: Object.fromEntries(Object.values(plan.stages).flatMap(stage => stage.inputs).map(k => [k, fake('d')])) });
const observed = (record, id) => { record.stages[id] = Object.fromEntries(plan.stages[id].checks.map(key =>
  [key, { status: 'observed', evidence: fake('e'), ...(key === 'stream-cutoff' ? { elapsedMs: 5000 } : {}) }])); };
const verdict = record => {
  const result = validate(record);
  assert.equal(result.record, 'valid');
  assert.equal(result.physicalAcceptance, 'not-assessed');
  return result;
};

test('unrun manifest stays unassigned and all missing inputs/checks remain visible', () => {
  const result = verdict(fresh());
  assert.equal(result.topology, 'unassigned');
  assert.equal(result.stages['clean-preview'].readiness, 'profile-or-peer-blocked');
  assert.deepEqual(result.stages['clean-preview'].missingInputs, ['authorization', 'isolation', 'previewImage']);
  for (const stage of Object.values(result.stages)) {
    assert.equal(stage.observationsComplete, false);
    assert.ok(Object.values(stage.checks).every(status => status === 'not-run'));
  }
});

test('same-host, absent peer reference and fixture cannot record operator checks', () => {
  const same = operator();
  same.hosts.client = same.hosts.server;
  assert.throws(() => validate(same), /ineligible-peer-reference/);
  same.peerReceipt = null;
  assert.equal(verdict(same).topology, 'same-host');
  const noPeer = { ...operator(), peerReceipt: null };
  assert.equal(verdict(noPeer).topology, 'peer-unverified');
  const fixture = { ...fresh(), profile: 'fixture' };
  assert.equal(verdict(fixture).topology, 'fixture-only');
  for (const record of [same, noPeer, fixture]) {
    observed(record, 'clean-preview');
    assert.throws(() => validate(record), /stage-not-recordable/);
  }
});

test('even plausible two-host inputs and all operator checks cannot assert acceptance or native readiness', () => {
  const record = operator();
  for (const [id, stage] of Object.entries(plan.stages)) if (stage.profile === 'operator') observed(record, id);
  const out = verdict(record);
  assert.equal(out.topology, 'peer-reference-unverified');
  assert.equal(out.stages['forwarded-interop'].observationsComplete, true);
  for (const [id, stage] of Object.entries(plan.stages)) if (stage.profile === 'unavailable') {
    assert.equal(out.stages[id].readiness, 'capability-blocked');
    assert.equal(out.stages[id].observationsComplete, false);
    observed(record, id);
    assert.throws(() => validate(record), /stage-not-recordable/);
    delete record.stages[id];
  }
});

test('missing inputs, failed checks and missing prerequisite stages do not unlock later stages', () => {
  const record = operator();
  observed(record, 'clean-preview');
  const good = record.inputs.authorization;
  delete record.inputs.authorization;
  assert.throws(() => validate(record), /stage-not-recordable/);
  record.inputs.authorization = good;
  const failed = record.stages['clean-preview']['restart-persistence'];
  failed.status = 'failed';
  const out = verdict(record);
  assert.equal(out.stages['clean-preview'].checks['restart-persistence'], 'failed');
  assert.equal(out.stages['clean-preview'].observationsComplete, false);
  assert.deepEqual(out.stages['forwarded-enrollment'].pendingStages, ['clean-preview']);
  observed(record, 'forwarded-enrollment');
  assert.throws(() => validate(record), /stage-not-recordable/);
});

test('fixture evidence is clearly separate and must measure cutoff within the planned bound', () => {
  const record = { ...fresh(), profile: 'fixture' };
  const id = 'fixture-relay-recovery';
  observed(record, id);
  assert.equal(verdict(record).stages[id].observationsComplete, true);
  const cutoff = record.stages[id]['stream-cutoff'];
  cutoff.elapsedMs++;
  assert.throws(() => validate(record), /cutoff-outside-bound/);
  cutoff.status = 'failed';
  assert.equal(verdict(record).stages[id].observationsComplete, false);
  delete cutoff.elapsedMs;
  verdict(record);
  cutoff.status = 'observed';
  assert.throws(() => validate(record), /invalid-cutoff-measurement/);
});

test('CLI emits only safe diagnostics and reads an explicit bounded regular file', t => {
  const dir = mkdtempSync(join(fileURLToPath(new URL('.', import.meta.url)), '.validator-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const cli = fileURLToPath(new URL('validate.mjs', root));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: {} });
  const good = run(fileURLToPath(example));
  assert.equal(good.status, 0);
  assert.equal(JSON.parse(good.stdout).physicalAcceptance, 'not-assessed');
  assert.equal(good.stderr, '');
  const bad = join(dir, 'synthetic-private-value.json');
  writeFileSync(bad, JSON.stringify({ ...fresh(), address: 'synthetic-private-value' }), { mode: 0o600 });
  const oversized = join(dir, 'oversized.json');
  writeFileSync(oversized, ' '.repeat(65537));
  const symlink = join(dir, 'symlink.json');
  symlinkSync(fileURLToPath(example), symlink);
  for (const args of [[], [bad], ['-'], [dir], [oversized], [symlink]]) {
    const result = run(...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    const diagnostic = JSON.parse(result.stderr);
    assert.equal(diagnostic.record, 'invalid');
    assert.equal(diagnostic.physicalAcceptance, 'not-assessed');
    assert.doesNotMatch(result.stderr, /synthetic-private-value|oversized\.json|symlink\.json/);
  }
});
