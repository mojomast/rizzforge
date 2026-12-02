import assert from 'node:assert/strict';
import test from 'node:test';
import {Y, projection, editRange, stageEdit, maxUpdate, maxText} from '../../apps/draft-client/model.mjs';

test('edits target the selected run and do not split surrogate pairs or CRLF', () => {
  assert.deepEqual(editRange('aaa','aaaa',[0,0],1), [0,0,'a']);
  assert.deepEqual(editRange('aaaa','aaa',[2,2],1), [1,2,'']);
  assert.deepEqual(editRange('😀','😁',null,2), [0,2,'😁']);
  const p = projection('a\r\nb\rc\r\n');
  assert.equal(p.value, 'a\nb\nc\n');
  assert.deepEqual([...p.value].map((_,i) => p.rawAt(i)), [0,1,3,4,5,6]);
  assert.equal(p.rawAt(p.value.length), 8);
  for (let i = 0; i <= p.value.length; i++) assert.equal(p.visibleAt(p.rawAt(i)), i);
});

test('a large paste is atomically refused or staged as bounded, replayable Yjs transactions', () => {
  const local = new Y.Doc({gc:false}), other = new Y.Doc({gc:false});
  try {
    local.getText('text').insert(0, 'seed');
    Y.applyUpdate(other, Y.encodeStateAsUpdate(local));
    const pasted = '界'.repeat(maxText - 3) + '😀';
    assert.equal(stageEdit(local, 0, 4, pasted, 64, 128 * 1024), null);
    assert.equal(local.getText('text').toString(), 'seed');
    const allowed = pasted.slice(-24002);
    const staged = stageEdit(local, 0, 4, allowed, 64, 128 * 1024);
    try {
      assert.ok(staged.updates.length > 1);
      for (const update of [...staged.updates].reverse()) {
        assert.ok(update.length <= maxUpdate);
        Y.applyUpdate(other, update);
        Y.applyUpdate(other, update);
      }
      assert.equal(other.getText('text').toString(), allowed);
      assert.equal(staged.next.getText('text').toString(), allowed);
      assert.equal(local.getText('text').toString(), 'seed');
    } finally { staged.next.destroy(); }
  } finally { local.destroy(); other.destroy(); }
});
