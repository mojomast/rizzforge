import assert from 'node:assert/strict';
import test from 'node:test';
import {LIMIT, nextPlacement, sketchCommand} from '../../apps/studio-client/sketch-adapter.mjs';

const box = (x, y, width = 208, height = 96) => ({x, y, width, height});

test('offset origins still block placement by padded bounds', () => {
  assert.deepEqual(nextPlacement([], 'rectangle'), {x: 32, y: 32});
  assert.deepEqual(nextPlacement([box(44, 46)], 'rectangle'), {x: 496, y: 32});
  assert.deepEqual(nextPlacement([box(32, 32)]), {x: 264, y: 32});
  assert.deepEqual(nextPlacement([box(-190, -30, 210, 190)]), {x: 264, y: 32});
});

test('placement uses the exact current typed add dimensions', () => {
  const occupied = [box(230, 32), box(496, 32)];
  assert.deepEqual(nextPlacement(occupied, 'rectangle'), {x: 32, y: 32});
  assert.deepEqual(nextPlacement(occupied, 'note'), {x: 32, y: 152});
  const {command} = sketchCommand(1, 'add', {type: 'ellipse', text: 'Synthetic', ...nextPlacement(occupied, 'ellipse')});
  assert.deepEqual([command.width, command.height, command.x, command.y], [168, 96, 32, 32]);
});

test('filled initial columns widen deterministically within the bound', () => {
  const occupied = Array.from({length: 25}, (_, i) => box(0, i * 4096, 700, 4096));
  const placement = nextPlacement(occupied);
  assert.deepEqual(placement, {x: 728, y: 32});
  assert.deepEqual(nextPlacement(occupied.toReversed()), placement);
  assert.ok(placement.x + 208 <= LIMIT && placement.y + 96 <= LIMIT);
});
