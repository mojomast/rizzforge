import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {pathToFileURL, fileURLToPath} from 'node:url';
import path from 'node:path';
import {actor, fixture} from './fixture.mjs';

const studio = path.resolve(process.env.PARITY_STUDIO_DIR || fileURLToPath(new URL('../../apps/studio-client/', import.meta.url)));
const require = createRequire(pathToFileURL(path.join(studio, 'package.json')));
const {build} = require('esbuild');
const bundled = await build({entryPoints: [path.join(studio, 'parity.jsx')], bundle: true, write: false, format: 'esm',
  platform: 'node', loader: {'.css': 'empty'}});
const {prepare, parseRequest, canConfirm} = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
const p = fixture();
function request(input, projection = p) {
  const {action, fields} = parseRequest(input);
  return prepare(action, fields, projection, actor);
}

test('exact closed command payloads for shape, connector, group, remove, map, undo and proposal operations', () => {
  const rows = [
    ['add note: Sprint agenda', {kind: 'add', type: 'note', text: 'Sprint agenda', x: 0, y: 0, width: 160, height: 96}],
    ['add rectangle', {kind: 'add', type: 'rectangle', text: '', x: 0, y: 0, width: 160, height: 96}],
    ['add ellipse: Bounds', {kind: 'add', type: 'ellipse', text: 'Bounds', x: 0, y: 0, width: 160, height: 96}],
    ['arrow arrow-a to note-a: Next', {kind: 'add', type: 'arrow', text: 'Next', x: 0, y: 0, width: 160, height: 96, from: 'arrow-a', to: 'note-a'}],
    ['label note-a: Ready', {kind: 'update', id: 'note-a', patch: {text: 'Ready'}}],
    ['move sketch note-a to -10, 20', {kind: 'update', id: 'note-a', patch: {x: -10, y: 20}}],
    ['resize note-a to 80x64', {kind: 'update', id: 'note-a', patch: {width: 80, height: 64}}],
    ['group note-a as kickoff', {kind: 'update', id: 'note-a', patch: {group: 'kickoff'}}],
    ['ungroup note-a', {kind: 'update', id: 'note-a', patch: {group: null}}],
    ['remove note-a', {kind: 'remove', id: 'note-a'}],
    ['move node task-a to 10 20', {kind: 'position', id: 'task-a', x: 10, y: 20, pinned: true}],
    ['pin task-a', {kind: 'position', id: 'task-a', x: 64, y: -160, pinned: true}],
    ['unpin task-a', {kind: 'position', id: 'task-a', x: 64, y: -160, pinned: false}],
    ['undo', {kind: 'undo', historyId: 'previous', inverseDigest: p.undoPreview.inverseDigest}],
    ['promote note-a', {kind: 'promote', id: 'note-a'}],
    ...[['task-a', 'depends_on', 'task-b'], ['task-b', 'implements', 'req'], ['criterion', 'verifies', 'req'], ['req', 'derived_from', 'source'],
      ['source', 'decorative', 'criterion']].map(([from, type, to]) => [`propose ${from} ${type} ${to}`, {kind: 'proposeEdge', from, to, type, graphRevision: 3}]),
  ];
  for (const [text, command] of rows) assert.deepEqual(JSON.parse(request(text).json), {expectedRevision: 7,
    ...(['position','promote','undo'].includes(command.kind) ? {expectedGraphRevision: 3} : {}), via: 'pi', command}, text);
  assert.deepEqual(request('remove note-a').sources.map(s => s.id), ['note-a', 'arrow-a', 'arrow-b']);
  assert.equal(request('promote note-a').sources[0].text, 'Review keyboard navigation');
  assert.deepEqual(JSON.parse(prepare('update', {id: 'note-a', text: ' A\nB ', x: '3', width: '4096', group: 'g'}, p, actor).json).command.patch,
    {text: ' A\nB ', x: 3, width: 4096, group: 'g'});
  assert.equal(JSON.parse(prepare('position', {id: 'task-a', x: '3', y: '4', pin: 'unpin'}, p, actor).json).command.pinned, false);
});

test('arrange preview has canonical bytes and preserves pins regardless of source insertion order', () => {
  const original = request('arrange map', p);
  const reordered = {...p, nodes: p.nodes.toReversed(), edges: p.edges.toReversed(), positions: p.positions.toReversed()};
  assert.equal(original.json, request('arrange', reordered).json);
  const {positions} = JSON.parse(original.json).command;
  assert.deepEqual(positions.map(n => n.id), ['criterion', 'req', 'source', 'task-b']);
  for (const pos of positions) { assert.equal(pos.x % 4, 0); assert.equal(pos.y % 4, 0); }
});

test('Undo confirms the exact reviewed changes, or fails closed if they are missing or altered', () => {
  const preview = request('undo');
  assert.deepEqual(JSON.parse(preview.undoChanges), p.undoPreview.changes);
  assert.equal(canConfirm(preview, p, actor), true);
  const receipt = {...p, undoPreview: undefined};
  assert.equal(canConfirm(preview, receipt, actor), false);
  assert.throws(() => request('undo', receipt), /undoable/);
  for (const changed of [{inverseDigest: '2'.repeat(64)}, {changes: [{...p.undoPreview.changes[0], after: {id: 'different'}}]}])
    assert.equal(canConfirm(preview, {...p, undoPreview: {...p.undoPreview, ...changed}}, actor), false);
});

test('preview rejects scope, role, graph revision, presentation revision and undo eligibility changes', () => {
  const preview = request('promote note-a');
  assert.equal(canConfirm(preview, p, actor), true);
  for (const scoped of [{deviceId: 'other'}, {actorId: 'other'}, {role: 'observer'}])
    assert.equal(canConfirm(preview, p, {...actor, ...scoped}), false);
  for (const delta of [{projectId: 'other'}, {workspaceId: 'other'}, {revision: 8}, {graphRevision: 4}, {capabilities: {edit: true, facilitate: false}}])
    assert.equal(canConfirm(preview, {...p, ...delta}, actor), false);
  assert.equal(canConfirm(request('undo'), {...p, history: []}, actor), false);
  assert.throws(() => request('undo', {...p, history: [{...p.history[0], actorId: 'other'}], capabilities: {edit: true, facilitate: false}}), /undoable/);
  assert.throws(() => request('promote note-a', {...p, capabilities: {edit: true, facilitate: false}}), /facilitator/);
  const readOnly = {...p, capabilities: {edit: false, facilitate: false}};
  assert.throws(() => request('add note', readOnly), /cannot change/);
  assert.equal(request('focus task-a', readOnly).item.position.pinned, true);
  assert.equal(request('inspect note-a', readOnly).item.revision, 1);
  assert.deepEqual(request('export canvas', readOnly), {local: 'export'});
});

test('unrecognized/freeform actions and unsafe/stale parameters never produce write payloads', () => {
  for (const input of ['please execute this scene', '{"kind":"undo"}', 'add iframe: hi', 'add note: <b>bold</b>', 'add note: //example.invalid',
    'add note: mailto:someone@example.invalid', 'add note: https://example.invalid', 'group note-a as constructor', 'arrow note-a to note-a',
    'move node task-a to 100001, 0', 'resize note-a to 0x2', 'promote unknown', 'undo unknown', 'propose req depends_on task-a'])
    assert.throws(() => request(input), Error, input);
});
