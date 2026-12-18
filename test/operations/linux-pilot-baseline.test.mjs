import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const dir = new URL('../fixtures/operations-intelligence/linux-pilot-baseline-v1/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8'));

test('independent Linux pilot baseline is preserved byte-for-byte and remains an immutable comparison fixture', () => {
  assert.equal(manifest.immutable, true);
  assert.equal(manifest.baselineId, 'linux-coordinator-independent-pilot-2026-12-18-v1');
  assert.ok(manifest.doNotModify.includes('never rewrite'));
  for (const file of manifest.files) {
    const bytes = readFileSync(new URL(file.name, dir));
    assert.equal(bytes.length, file.bytes, `${file.name} byte length`);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256, `${file.name} SHA-256`);
  }
  const bundle = readFileSync(new URL('pilot-12.zip', dir));
  assert.equal(createHash('sha256').update(bundle).digest('hex'), '440c8ad716586ecc7cafd7eef03df34d416d2d1696d1d350d2eeec2c62af7488');
  assert.equal(manifest.bundle.sha256, manifest.bundle.expectedSha256);
  const scorecard = JSON.parse(readFileSync(new URL('scorecard.json', dir), 'utf8'));
  assert.equal(manifest.scorecardSummary.B.outputBytesTotal, scorecard.B.stdout_bytes.total);
  assert.equal(manifest.scorecardSummary.B.foregroundTotal, scorecard.B.foreground.total);
  assert.equal(manifest.scorecardSummary.C.outputBytesTotal, scorecard.C.stdout_bytes.total);
  assert.equal(manifest.scorecardSummary.A.ghCallsTotal, scorecard.A.gh.total);
  const recovery = JSON.parse(readFileSync(new URL('recovery-scores.json', dir), 'utf8'));
  assert.equal(manifest.recoverySummary.A.criticalRecall, recovery.A.criticalRecall);
  assert.equal(manifest.recoverySummary.B.criticalRecall, recovery.B.criticalRecall);
  assert.equal(manifest.recoverySummary.C.criticalRecall, recovery.C.criticalRecall);
});
