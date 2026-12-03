import assert from 'node:assert/strict';
import {test} from 'node:test';
import {branchIds, geometry, orderedEdges, planArrangement, NODE_WIDTH, NODE_HEIGHT} from '../../apps/studio-client/map-layout.mjs';

const projection = {
  nodes: ['C', 'b', 'a', 'd'].map(id => ({id, title: id, status: 'draft', revision: 1})),
  edges: [{type: 'depends_on', from: 'C', to: 'b'}, {type: 'depends_on', from: 'b', to: 'a'},
    {type: 'decorative', from: 'a', to: 'd'}, {type: 'contains', from: 'd', to: 'missing'}],
  positions: [{id: 'd', x: 181, y: 31, pinned: true}, {id: 'a', x: 0, y: 0, pinned: false}],
};

test('canonical bytes ignore order and metadata, with fixed dimensions', () => {
  const permuted = {
    nodes: [...projection.nodes].reverse().map(n => ({...n, title: `${n.id} ♥`.repeat(500), status: 'blocked', revision: 4})),
    edges: [...projection.edges].reverse(), positions: [...projection.positions].reverse(),
  };
  for (const read of [geometry, orderedEdges, planArrangement]) {
    assert.equal(JSON.stringify(read(permuted)), JSON.stringify(read(projection)));
  }
  assert.deepEqual(geometry(projection).map(n => n.id), ['C','a','b','d']);
  assert.ok(geometry(projection).every(n => n.width === NODE_WIDTH && n.height === NODE_HEIGHT));
  const extra = {...projection, nodes: [{id: 'new'}, ...projection.nodes]};
  assert.deepEqual(geometry(extra).filter(n => n.id !== 'new'), geometry(projection));
});

test('Dagre plans prerequisite before dependent; no writes, pin moves, or overlaps', () => {
  const bytes = JSON.stringify(projection);
  const positions = planArrangement(projection);
  assert.equal(JSON.stringify(projection), bytes);
  const map = new Map(positions.map(p => [p.id, p]));
  assert.ok(map.get('a').x < map.get('b').x && map.get('b').x < map.get('C').x);
  assert.ok(!map.has('d'));
  const saved = new Map(geometry(projection).map(p => [p.id, p]));
  const applied = [...saved.values()].map(p => ({...p, ...map.get(p.id)}));
  for (const a of applied) for (const b of applied) {
    if (a === b) continue;
    assert.ok(Math.abs(a.x - b.x) >= NODE_WIDTH || Math.abs(a.y - b.y) >= NODE_HEIGHT);
  }
  assert.ok(positions.every(p => p.x % 4 === 0 && p.y % 4 === 0));
  assert.deepEqual(planArrangement({...projection, positions: applied}), []);
});

test('branch follows typed neighbors and blockers walk dependency chains', () => {
  assert.deepEqual([...branchIds(projection, 'C')], ['C', 'b']);
  assert.deepEqual([...branchIds(projection, 'C', true)], ['C', 'b', 'a']);
  assert.deepEqual([...branchIds(projection, 'd')], ['d']);
  const traced = {
    ...projection,
    nodes: [...projection.nodes, {id: 'card'}, {id: 'decision'}],
    edges: [...projection.edges, {type: 'materializes', from: 'C', to: 'card'}, {type: 'blocks', from: 'decision', to: 'card'}],
  };
  assert.deepEqual([...branchIds(traced, 'card', true)], ['card', 'C', 'decision', 'b', 'a']);
});
