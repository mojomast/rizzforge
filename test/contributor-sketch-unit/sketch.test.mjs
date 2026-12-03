import assert from 'node:assert/strict';
import {test} from 'node:test';
import {nextPlacement, sketchCommand, sketchProjection, sketchSession, viewBox} from '../../apps/studio-client/sketch-adapter.mjs';

const row = {id: 'item-1', type: 'note', text: 'First idea', x: 32, y: 32, width: 208, height: 96, revision: 1};
const canvas = (revision, elements = [row], capabilities = {edit: true, facilitate: true}) =>
  ({version: 1, revision, elements, capabilities, history: []});
const later = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return {promise, resolve}; };

test('projects supported fields only; preview has deterministic geometry and never interprets labels', () => {
  const result = sketchProjection(canvas(4, [{...row, link: 'https://example.invalid', onClick: 'payload', text: '<picture>'},
    {...row, id: 'item-2', type: 'embeddable'}, {...row, id: 'item-3', width: Infinity}]));
  assert.deepEqual(result.elements, [{...row, text: '<picture>', from: null, to: null}]);
  assert.deepEqual(nextPlacement(result.elements), {x: 264, y: 32});
  assert.equal(viewBox([{...row, x: -100, y: -20, width: 800}]), '-124 -44 848 284');
  assert.throws(() => sketchProjection({version: 2}), /Invalid Sketch/);
});

test('emits closed human commands for each UI action', () => {
  const wrap = command => ({expectedRevision: 5, via: 'human', command});
  assert.deepEqual(sketchCommand(5, 'add', {...row, x: 8, y: 9, html: '<script>'}),
    wrap({kind: 'add', type: 'note', text: row.text, x: 8, y: 9, width: 208, height: 96}));
  assert.deepEqual(sketchCommand(5, 'label', {...row, text: 'Note 🐱'}), wrap({kind: 'update', id: row.id, patch: {text: 'Note 🐱'}}));
  assert.deepEqual(sketchCommand(5, 'move', row), wrap({kind: 'update', id: row.id, patch: {x: 32, y: 32}}));
  for (const kind of ['remove', 'promote']) assert.deepEqual(sketchCommand(5, kind, row), wrap({kind, id: row.id}));
  assert.deepEqual(sketchCommand(5, 'undo', {historyId: 'history-1'}), wrap({kind: 'undo', historyId: 'history-1'}));
  assert.throws(() => sketchCommand(5, 'arrange', row));
  for (const text of ['<img>', 'https://example.invalid', '//example.invalid', '\ud800']) {
    assert.throws(() => sketchCommand(5, 'label', {...row, text}), /plain text/);
  }
  assert.throws(() => sketchCommand(5, 'move', {...row, x: 4.5}), /whole coordinates/);
});

test('late, duplicate and reordered invalidations cannot roll back or resurrect a removed item', async () => {
  const first = later(), second = later(), rendered = [];
  const requests = [first.promise, second.promise, canvas(1), canvas(2, [])];
  const session = sketchSession(() => requests.shift(), state => rendered.push(state));
  const one = session.refresh(), two = session.refresh();
  second.resolve(canvas(2, [])); await two;
  first.resolve(canvas(1)); await one;
  await session.refresh(); await session.refresh();
  assert.equal(rendered.at(-1).current.revision, 2);
  assert.deepEqual(rendered.at(-1).current.elements, []);
  session.destroy();
  await session.refresh();
  assert.equal(requests.length, 0);
});

test('stale command reconciles, performs no retry and no concurrent write', async () => {
  let polls = 0, posts = 0, latest;
  const reconcile = later(), post = later();
  const session = sketchSession((suffix, body) => {
    if (suffix === 'canvas') return ++polls === 1 ? canvas(1) : reconcile.promise;
    assert.equal(suffix, 'canvas/command'); assert.equal(body.expectedRevision, 1);
    posts++;
    return post.promise.then(() => { throw Object.assign(new Error('conflict'), {status: 409}); });
  }, state => { latest = state; });
  await session.refresh();
  const saving = session.submit('remove', row);
  await session.refresh();
  assert.equal(await session.submit('label', row), false);
  post.resolve(); reconcile.resolve(canvas(2, []));
  assert.equal(await saving, false);
  assert.equal(polls, 2); assert.equal(posts, 1);
  assert.equal(latest.busy, false); assert.deepEqual(latest.current.elements, []);
  assert.match(latest.status, /Sketch changed/);
});

test('read-only capabilities, facilitator gate, revocation and destroy suppress UI mutations', async () => {
  const pending = later(); let calls = 0, latest;
  const session = sketchSession(() => [canvas(1, [row], {edit: false}), canvas(1, [row], {edit: true}), pending.promise][calls++],
    state => { latest = state; });
  await session.refresh();
  assert.equal(await session.submit('remove', row), false);
  await session.refresh();
  assert.equal(await session.submit('promote', row), false);
  const refresh = session.refresh();
  session.destroy();
  pending.resolve(canvas(2, [])); await refresh;
  assert.equal(latest.current.revision, 1);
  assert.equal(calls, 3);
  const lost = sketchSession(() => { throw Object.assign(Error(), {status: 403}); }, state => { latest = state; });
  await lost.refresh();
  assert.equal(latest.current, null);
  assert.match(latest.status, /not available/);
});
