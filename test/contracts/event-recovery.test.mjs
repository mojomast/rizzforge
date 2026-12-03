import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {schemas} from '../../packages/contracts/index.mjs';

test('recovery transcript resumes one change after a scoped snapshot without numeric rounding', () => {
  const f = JSON.parse(readFileSync(new URL('../../contracts/examples/event-recovery.json', import.meta.url)));
  const s = f.snapshot.body, h = 'Rizzforge-Event-History';
  assert.ok(schemas.EventSnapshot(s));
  assert.deepEqual(f.resume.requestHeaders, {...f.snapshot.headers, 'Last-Event-ID': s.sequence});
  assert.equal(f.resume.headers[h], f.snapshot.headers[h]);
  const [, id, type, data] = /^id: (\d+)\nevent: ([\w.]+)\ndata: ([^\n]+)\n\n$/.exec(f.resume.frame);
  const event = JSON.parse(data);
  assert.ok(schemas.ProjectEvent(event));
  assert.deepEqual([id, type, s.workspaceId, s.projectId], [event.sequence, event.type, event.workspaceId, event.projectId]);
  assert.equal(BigInt(id), BigInt(s.sequence) + 1n);
  assert.ok(BigInt(s.sequence) - BigInt(f.retention.requestHeaders['Last-Event-ID']) > 1000n);
  assert.notEqual(f.restart.freshSnapshotHeaders[h], f.restart.requestHeaders[h]);
  for (const k of ['retention','restart','revoked','wrongProject']) {
    assert.ok(schemas.Problem(f[k].body));
    assert.equal(f[k].body.status, f[k].status);
  }
});
