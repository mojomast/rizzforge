import {mount} from '../../apps/studio-client/chat.jsx';

let seq = 0;
const makeMessage = (kind,text) => ({id:`message-${++seq}`, seq, authorId:'fixture-owner', authorName:'Synthetic owner', at:'2026-12-01T00:00:00Z', kind,text,sourceIds:[]});
const snapshot = {revision:1,messages:[],interview:null,turn:null,capabilities:{post:true,facilitate:true}};
const listeners = new Set();
const drafts = new Map();
const requests = [];
let failNext = false, heldRead = null, denied = false;
window.chatFixture = {requests, failNext:() => {failNext = true;}, holdRead:() => {
  heldRead = {};
  heldRead.promise = new Promise(resolve => {heldRead.release = resolve;});
  for (const callback of listeners) callback();
}, releaseRead:() => {heldRead.release(); heldRead = null;}, viewOnly:() => {
  snapshot.capabilities = {post:false,facilitate:false};
  for (const callback of listeners) callback();
}, deny:() => {denied = true; for (const callback of listeners) callback();},
  otherAnswer:() => {snapshot.interview.answers[0].revision++; snapshot.interview.answers[0].text = 'New server answer'; snapshot.interview.revision++;},
  otherRecap:() => {snapshot.interview.revision++; snapshot.interview.recap = 'New server recap';},
  draftCount:() => drafts.size,
};
const bridge = {
  model:() => ({fixture:true,pi:{mode:'demo'}}), actor:{actorId:'fixture-owner'}, drafts, subscribe:fn => {listeners.add(fn); return () => listeners.delete(fn);},
  async request(suffix,body) {
    requests.push({suffix,body});
    if (suffix === 'conversation') {
      if (denied) throw Object.assign(new Error('Synthetic denial'),{status:403});
      const copy = structuredClone(snapshot);
      if (heldRead) await heldRead.promise;
      return copy;
    }
    if (failNext) {failNext = false; throw Object.assign(new Error('Synthetic conflict'),{status:409});}
    let i = snapshot.interview;
    switch (body.kind) {
      case 'post': snapshot.messages.push(makeMessage('team',body.text)); break;
      case 'ask':
        snapshot.messages.push(makeMessage('ask',body.text));
        snapshot.messages.push(makeMessage('pi','Synthetic local reply'));
        snapshot.turn = {state:'completed',id:'fixture-turn',modelId:'local-demo'};
        break;
      case 'start': {
        const q = makeMessage('question','How should the synthetic display work?');
        snapshot.messages.push(q);
        snapshot.interview = {id:'fixture-interview',revision:1,state:'awaiting_answer',topic:body.topic,question:{id:q.id,text:q.text},answers:[]};
        break;
      }
      case 'answer': {
        const a = makeMessage('answer',body.text);
        snapshot.messages.push(a);
        i.answers = [{id:a.id,actorId:a.authorId,authorName:a.authorName,text:a.text,revision:body.expectedRevision+1}];
        i.revision++;
        break;
      }
      case 'advance': i = Object.assign(i,{state:'review_recap',sourceIds:body.answerIds,question:null,recap:'Synthetic recap',revision:i.revision+1}); break;
      case 'correct': i.recap = body.text; i.revision++; break;
      case 'stage': i.state = 'complete'; i.proposalId = 'fixture-proposal'; i.revision++; break;
      default: throw new Error('Unexpected action');
    }
    snapshot.revision++;
    return structuredClone(snapshot);
  },
};
const host = document.querySelector('main');
let island = mount(host,bridge);
window.chatFixture.destroy = () => island.destroy();
window.chatFixture.remount = () => { island.destroy(); island = mount(host,bridge); };
