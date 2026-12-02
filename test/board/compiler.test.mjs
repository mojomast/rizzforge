import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { canonicalJSON, compilePlan, preparePlan } from '../../packages/planner/index.mjs';

const fixture = file => JSON.parse(readFileSync(new URL(`../../contracts/examples/${file}.json`, import.meta.url)));
const input = fixture('compiler-input');
const expected = fixture('compiler-output');
const permute = (a, n) => [...a.slice(n % a.length), ...a.slice(0, n % a.length)].reverse();
const varied = n => ({ ...input, packages: permute(input.packages, n).map(pkg => Object.fromEntries(
  permute(Object.entries(pkg), n).map(([k, v]) => [k, Array.isArray(v) && v.length ? permute(v, n) : v]),
)) });

test('tracked manifest and normalized hash bytes survive repeated input permutations', () => {
  const first = preparePlan(input);
  assert.deepEqual(first.manifest, expected);
  for (let i = 0; i < 36; i++) {
    const permuted = varied(i);
    const original = structuredClone(permuted);
    const result = preparePlan(permuted);
    assert.equal(canonicalJSON(result.input), canonicalJSON(first.input));
    assert.equal(JSON.stringify(result.manifest), JSON.stringify(expected));
    assert.deepEqual(permuted, original);
  }
  const changed = varied(1);
  changed.packages[0].handoff += ' Another instruction.';
  assert.notEqual(compilePlan(changed).planDigest, expected.planDigest);
  assert.equal(canonicalJSON({ 2: 'two', 10: 'ten' }), '{"10":"ten","2":"two"}');
});

test('tracked negative fixtures stay deterministic under permutations', () => {
  for (const { changes, expectedCode, expectedCycle } of fixture('compiler-invalid')) {
    for (let i = 0; i < 12; i++) {
      const draft = varied(i);
      for (const { packageId, ...edit } of changes) Object.assign(draft.packages.find(p => p.id === packageId), edit);
      assert.throws(() => compilePlan(draft), { status: 422, code: expectedCode, ...(expectedCycle && { cycle: expectedCycle }) });
    }
  }
});

test('different ownership scopes cannot run together if aliased or nested', () => {
  const draft = varied(0);
  const docs = draft.packages.find(p => p.id === 'docs');
  docs.ownedPaths = ['DB/subdir/file'];
  assert.deepEqual(compilePlan(draft).waves.map(w => w.packages), [['core_a'], ['core_b'], ['docs'], ['app']]);
  for (const invalid of [['../x'], ['/x'], ['x//y'], ['docs/', 'Docs'], ['docs/', 'docs/nested'], ['x\n']]) {
    docs.ownedPaths = invalid;
    assert.throws(() => compilePlan(draft), { code: 'invalid_input' });
  }
  docs.ownedPaths = ['docs/'];
  docs.resources = ['schema', 'Schema'];
  assert.throws(() => compilePlan(draft), { code: 'invalid_input' });
  docs.resources = [];
  docs.id = 'core_a';
  assert.throws(() => compilePlan(draft), { code: 'invalid_input' });
});
