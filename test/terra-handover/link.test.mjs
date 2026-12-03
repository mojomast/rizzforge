import test from 'node:test';
import assert from 'node:assert/strict';
import {windowLink} from '../../apps/workers/github/window-link.mjs';

function fixture() {
 const claim={cardId:'card',attemptId:'attempt',actorId:'agent',fence:'fence'};
 return {board:{cards:{card:{view:{planDigest:'plan',packageId:'pkg'},submissions:[{attemptId:'attempt',actorId:'agent',evidence:{repositoryId:'repo'}}]}},attempts:{attempt:{status:'submitted',cardId:'card',actorId:'agent',fence:'fence'}}},windows:{byId:{win:{id:'win',planDigest:'plan',repositoryIds:['repo'],packages:[{packageId:'pkg',repositoryId:'repo'}],claims:[claim]}}}};
}
test('attribution is unique and latest submitted fenced claim, plan and repository bound',()=>{
 const s=fixture(); assert.deepEqual(windowLink(s,'card','repo'),{windowId:'win',cardId:'card'});
 for (const mutate of [
  s=>s.windows.byId.win.claims[0].fence='stale',
  s=>s.board.attempts.attempt.status='active',
  s=>s.board.attempts.attempt.actorId='other',
  s=>s.windows.byId.win.planDigest='old',
  s=>s.windows.byId.win.packages[0].repositoryId='other',
  s=>s.board.cards.card.submissions.push({attemptId:'later',actorId:'agent',evidence:{repositoryId:'repo'}}),
  s=>s.windows.byId.other={...s.windows.byId.win,id:'other'},
 ]) { const v=fixture(); mutate(v); assert.equal(windowLink(v,'card','repo'),null); }
 assert.equal(windowLink(fixture(),'card','different'),null);
});
