import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createFileDraftStore, DraftY as Y } from '../../apps/planner/index.mjs';

test('two offline clients converge after reordered updates, duplicate replay and store reopen', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'rizzforge-f3-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const target = { documentId: 'shared-draft', workspaceId: 'w', projectId: 'p' };
  const alice = { ...target, actorId: 'alice' };
  const bob = { ...target, actorId: 'bob' };
  let enabled = true;
  const authorize = (principal, _, document) => enabled && ['alice', 'bob'].includes(principal.actorId) && document === target.documentId;
  let store = createFileDraftStore({ directory, authorize });
  const a = new Y.Doc();
  const b = new Y.Doc();
  const at = a.getText('text');
  const bt = b.getText('text');
  at.insert(0, 'Source: workshop. ');
  const seed = Y.encodeStateAsUpdate(a);
  await store.submit(alice, target, seed);
  Y.applyUpdate(b, (await store.sync(bob, target)).update);
  const edits = [];
  b.on('update', (update) => edits.push(update));
  bt.insert(bt.length, 'Objection: ');
  bt.insert(bt.length, 'do not discard edits. ');
  const base = Y.encodeStateVector(a);
  at.insert(at.length, 'Keep both versions. ');
  a.getMap('layout').set('note-1', { x: 22, y: -3 });
  await store.submit(alice, target, Y.encodeStateAsUpdate(a, base));
  assert.deepEqual(await store.submit(bob, target, edits[1]), { sequence: 3, duplicate: false });
  // A fresh process can acknowledge the persisted out-of-order update before the predecessor returns.
  const module = new URL('../../apps/planner/index.mjs', import.meta.url).href;
  const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import { createFileDraftStore } from ${JSON.stringify(module)};
    const [directory, principal, destination, update] = process.argv.slice(1);
    const scope = JSON.parse(destination);
    const store = createFileDraftStore({ directory, authorize: (p, a, id) => p.actorId === 'bob' && a === 'write_draft' && id === scope.documentId });
    console.log(JSON.stringify(await store.submit(JSON.parse(principal), scope, Buffer.from(update, 'base64'))));
  `, directory, JSON.stringify(bob), JSON.stringify(target), Buffer.from(edits[1]).toString('base64')], { env: {} });
  assert.deepEqual(JSON.parse(stdout), { sequence: 3, duplicate: true });
  store = createFileDraftStore({ directory, authorize });
  assert.deepEqual(await store.submit(bob, target, edits[0]), { sequence: 4, duplicate: false });
  for (const [principal, client] of [[alice, a], [bob, b]]) {
    Y.applyUpdate(client, (await store.sync(principal, target, Y.encodeStateVector(client))).update);
    assert.match(client.getText('text').toString(), /Source: workshop\./);
    assert.match(client.getText('text').toString(), /Objection: do not discard edits\./);
    assert.match(client.getText('text').toString(), /Keep both versions\./);
    assert.deepEqual(client.getMap('layout').toJSON(), { 'note-1': { x: 22, y: -3 } });
  }
  assert.equal(at.toString(), bt.toString());
  assert.deepEqual(Y.encodeStateVector(a), Y.encodeStateVector(b));
  assert.throws(() => store.submit({ ...bob, projectId: 'other' }, target, seed), { code: 'not_found' });
  assert.throws(() => store.sync(alice, { ...target, documentId: 'other' }), { code: 'not_found' });
  assert.throws(() => store.submit(bob, target, new Uint8Array(32769)), { code: 'invalid_draft' });
  await assert.rejects(store.submit(bob, target, Uint8Array.of(255, 255)), { code: 'invalid_draft' });
  const semantic = new Y.Doc();
  semantic.getMap('approved').set('req-1', 'accepted');
  await assert.rejects(store.submit(bob, target, Y.encodeStateAsUpdate(semantic)), { code: 'invalid_draft' });
  const pending = store.sync(bob, target);
  enabled = false;
  await assert.rejects(pending, { code: 'not_found' });
});
