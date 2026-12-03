import {randomUUID} from 'node:crypto';
import {fail} from '../store.mjs';
import {admitChat, cancelChat} from '../pi/chat-turns.mjs';
import {graphPlanProposal, graphPlanRejectionReason, isGraphPlanInput} from '../pi/graph-plan-context.mjs';

const shapes = new Map(Object.entries({
  post: ['text'], ask: ['text'], cancel: ['turnId'], start: ['template', 'topic'],
  plan: ['requirement', 'acceptance'],
  rejectGraphPlan: ['proposalId', 'expectedRevision', 'reason'],
  answer: ['questionId', 'expectedRevision', 'text'], advance: ['expectedRevision', 'questionId', 'answerIds'],
  correct: ['expectedRevision', 'text'], stage: ['expectedRevision'],
}));
const facilitated = new Set(['start', 'advance', 'correct', 'stage']);
const facilitators = new Set(['owner', 'director']);
const posters = new Set([...facilitators, 'contributor']);
const readers = new Set([...posters, 'observer', 'reviewer']);
const templates = new Map(Object.entries({
  design: [
    'Who needs this, and what problem should it solve?',
    'What constraints or trade-offs should the design respect?',
    'How will we know the design works?',
  ],
  decision: [
    'What decision do we need to make, and why now?',
    'What options and trade-offs should we consider?',
    'What outcome or follow-up should we require?',
  ],
}));

const threadLimit = 100;
// Reject edits at the source-record budgets instead of evicting a source that
// could still support an open proposal or an approved requirement.
const interviewLimit = 12;
const answerVersionsPerQuestion = 24;
const answerVersionsPerActor = 8;
const selectionLimit = 4;
const recapVersionsPerInterview = 8;
const recapLimit = 12000;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;

// Use as part of runDomain's authorize callback, before durable receipt replay.
export function authorizeConversation(ctx) {
  const {actor, params, method, body} = ctx;
  if (!actor?.projectId || !actor.workspaceId || params?.projectId !== actor.projectId) fail(404, 'not_found');
  if (actor.actorType !== 'human' || !actor.actorId || !readers.has(actor.role)) fail(403, 'human_session_required');
  if (!Array.isArray(actor.scopes) || !actor.scopes.includes('workspace:read')) fail(403, 'scope_required');
  if (method === 'POST') {
    if (['plan', 'rejectGraphPlan'].includes(body?.kind) && actor.role !== 'owner') fail(403, 'owner_required');
    if (!posters.has(actor.role)) fail(403, 'editor_required');
    if (facilitated.has(body?.kind) && !facilitators.has(actor.role)) fail(403, 'facilitator_required');
  }
}

const invalid = () => fail(422, 'invalid_fields');
function text(value, limit) {
  if (typeof value !== 'string' || value.length > limit || !value.trim() ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\uD800-\uDFFF]/u.test(value)) invalid();
  return value.trim();
}
function identifier(value) {
  if (typeof value !== 'string' || !idPattern.test(value)) invalid();
  return value;
}
function parse(body) {
  let fields = shapes.get(body?.kind);
  if (body?.kind === 'plan' && isGraphPlanInput(body)) {
    fields = ['text', 'artifactIds', 'expectedGraphRevision', ...(Object.hasOwn(body, 'repairProposalId') ? ['repairProposalId'] : [])];
  }
  if (['ask','plan'].includes(body?.kind) && Object.hasOwn(body,'expectedConfigRevision')) {
    if (!Number.isSafeInteger(body.expectedConfigRevision) || body.expectedConfigRevision < 1) invalid();
    fields = [...fields, 'expectedConfigRevision'];
  }
  if (!fields || typeof body !== 'object' || Array.isArray(body) || !Object.hasOwn(body, 'kind') ||
      Object.keys(body).length !== fields.length + 1 || !fields.every(key => Object.hasOwn(body, key))) invalid();
  const {kind} = body;
  if (fields.includes('expectedRevision') && (!Number.isSafeInteger(body.expectedRevision) ||
      body.expectedRevision < (kind === 'answer' ? 0 : 1))) invalid();
  switch (kind) {
    case 'post': return {kind, text: text(body.text, 4000)};
    case 'ask': return {kind, text: text(body.text, 2048)};
    case 'plan': return {...body}; // strict source ref validation happens at admission
    case 'rejectGraphPlan': return {...body, proposalId: identifier(body.proposalId), reason: graphPlanRejectionReason(body.reason)};
    case 'cancel': return {kind, turnId: identifier(body.turnId)};
    case 'start':
      if (!templates.has(body.template)) invalid();
      return {kind, template: body.template, topic: text(body.topic, 256)};
    case 'answer':
      return {...body, questionId: identifier(body.questionId), text: text(body.text, 800)};
    case 'advance': {
      if (!Array.isArray(body.answerIds) || !body.answerIds.length || body.answerIds.length > selectionLimit) invalid();
      const answerIds = Array.from(body.answerIds, identifier);
      if (new Set(answerIds).size !== answerIds.length) invalid();
      return {...body, questionId: identifier(body.questionId), answerIds};
    }
    case 'correct': return {...body, text: text(body.text, recapLimit)};
    case 'stage': return {...body};
  }
}

const empty = () => ({revision: 1, messages: [], turn: null, interview: null, history: []});
const time = ctx => new Date(ctx.now).toISOString();
function append(ctx, c, kind, text, sourceIds = []) {
  const message = {id: randomUUID(), seq: (c.messages.at(-1)?.seq ?? 0) + 1,
    authorId: ctx.actor.actorId, authorName: ctx.actor.displayName ?? ctx.actor.actorId,
    kind, text, at: time(ctx), sourceIds: [...sourceIds]};
  c.messages.push(message);
  if (c.messages.length > threadLimit) c.messages.splice(0, c.messages.length - threadLimit);
  return message;
}

function answers(q) {
  // Each edit is a new record; the last committed record per actor is current.
  return [...new Map(q.answers.map(a => [a.actorId, a])).values()].sort((a, b) => a.message.seq - b.message.seq);
}
function interviewView(i) {
  if (!i) return null;
  const q = i.state === 'awaiting_answer' ? i.questions[i.index] : null;
  return {id: i.id, revision: i.revision, template: i.template, topic: i.topic, state: i.state, index: i.index,
    question: q ? {id: q.message.id, text: q.message.text} : null,
    answers: q ? answers(q).map(({message: {id, text, authorName}, actorId, revision}) => ({id, actorId, authorName, text, revision})) : [],
    recap: i.recaps.at(-1)?.text ?? null, sourceIds: [...i.sourceIds], proposalId: i.proposalId};
}
export function readConversation(ctx) {
  authorizeConversation(ctx);
  const c = ctx.state.conversation ?? empty();
  const turn = c.turn ? {id: c.turn.id, state: c.turn.state, reason: c.turn.reason ?? null, modelId: c.turn.modelId ?? null,
    ...(c.turn.kind === 'plan' ? {kind: 'plan', proposalId: c.turn.proposalId ?? null} : {}),
    ...(Number.isSafeInteger(c.turn.opIndex) ? {opIndex: c.turn.opIndex} : {})} : null;
  return {revision: c.revision, messages: c.messages.slice(-threadLimit), interview: interviewView(c.interview), turn,
    capabilities: {post: posters.has(ctx.actor.role), facilitate: facilitators.has(ctx.actor.role)}};
}

function openQuestion(ctx, c, i) {
  const message = append(ctx, c, 'question', templates.get(i.template)[i.index]);
  i.questions.push({message, answers: [], selection: null});
}

function currentQuestion(i, id) {
  const q = i?.questions[i.index];
  if (i?.state !== 'awaiting_answer' || q?.message.id !== id) fail(409, 'stale_question');
  return q;
}
function checkRevision(actual, expected) {
  if (actual !== expected) fail(409, 'stale_revision');
}
function writeRecap(ctx, c, i, recap) {
  if (i.recaps.length >= recapVersionsPerInterview) fail(422, 'interview_capacity');
  const sources = i.questions.flatMap(q => [q.message.id, ...q.selection.answerIds]);
  const prior = i.recaps.at(-1);
  const message = append(ctx, c, 'recap', recap, prior ? [...sources, prior.id] : sources);
  i.recaps.push(message);
  i.sourceIds = [...sources, message.id];
}
function draftRecap(i) {
  return i.questions.map(q => {
    const selected = q.selection.answerIds.map(id => q.answers.find(a => a.message.id === id));
    return [q.message.text, ...selected.map(({message: m}) => `${m.authorName}: ${m.text}`)].join('\n');
  }).join('\n\n');
}

function stageInterview(ctx, i) {
  const {state, actor} = ctx;
  state.proposals ??= {};
  if (Object.keys(state.proposals).length >= 2000) fail(422, 'proposal_capacity');
  i.state = 'complete';
  i.proposalId = randomUUID();
  i.staged = {actorId: actor.actorId, at: time(ctx), revision: i.revision};
  const sourceIds = [...i.sourceIds];
  state.proposals[i.proposalId] = {id: i.proposalId, revision: 1, state: 'open', baseRevisions: [], sourceIds,
    changes: [{type: 'add_requirement', title: i.topic, text: i.recaps.at(-1).text, sourceIds: [...sourceIds],
      sourceKind: 'interview', sourceId: i.id, sourceRevision: i.revision}]};
}

// Studio applies separately under the same project lock. Even after a new
// interview starts, the completed version remains verifiable in history.
export function verifyInterviewSource(state, proposal, change) {
  const c = state.conversation;
  const i = c?.interview?.id === change.sourceId ? c?.interview : c?.history?.find(row => row.id === change.sourceId);
  const sameSources = value => Array.isArray(value) && value.length === i.sourceIds.length &&
    i.sourceIds.every((id, index) => value[index] === id);
  if (change.sourceKind !== 'interview' || !i || i.state !== 'complete' ||
      i.revision !== change.sourceRevision || i.staged?.revision !== change.sourceRevision || i.proposalId !== proposal.id ||
      i.topic !== change.title || i.recaps.at(-1)?.text !== change.text ||
      !sameSources(change.sourceIds) || !sameSources(proposal.sourceIds)) fail(409, 'stale_interview_source');
  return i.staged;
}

export async function mutateConversation(ctx) {
  authorizeConversation(ctx);
  const action = parse(ctx.body);
  const c = ctx.state.conversation ??= empty();
  const i = c.interview;
  switch (action.kind) {
    case 'post': append(ctx, c, 'team', action.text); break;
    case 'ask': {
      const message = append(ctx, c, 'ask', action.text);
      c.turn = await admitChat(ctx, {text: action.text, sourceIds: [message.id]});
      break;
    }
    case 'plan': {
      const turn = await admitChat(ctx, action, ({paragraphText, sourceIds}) => append(ctx, c, 'team', paragraphText ??
        'Requested an OpenCode Go plan for the selected requirement and acceptance sources.', sourceIds));
      c.turn = turn;
      break;
    }
    case 'rejectGraphPlan': {
      const proposal = graphPlanProposal(ctx.state, action.proposalId);
      if (proposal?.state !== 'open') fail(409, 'stale_proposal');
      checkRevision(proposal.revision, action.expectedRevision);
      ctx.state.proposals[proposal.id] = {...proposal, state: 'rejected', revision: proposal.revision + 1,
        rejection: {reason: action.reason, actorId: ctx.actor.actorId, at: time(ctx)}};
      ctx.emit('artifact.updated', proposal.id, proposal.revision + 1);
      break;
    }
    case 'cancel':
      if (c.turn?.id !== action.turnId) fail(409, 'stale_turn');
      c.turn = await cancelChat(ctx, action.turnId);
      break;
    case 'start': {
      if (i && i.state !== 'complete') fail(409, 'interview_active');
      if (i && c.history.length + 1 >= interviewLimit) fail(422, 'interview_capacity');
      if (i) c.history.push(i);
      c.interview = {id: randomUUID(), revision: 1, template: action.template, topic: action.topic,
        state: 'awaiting_answer', index: 0, questions: [], recaps: [], sourceIds: [], proposalId: null};
      openQuestion(ctx, c, c.interview);
      break;
    }
    case 'answer': {
      const q = currentQuestion(i, action.questionId);
      const actorId = ctx.actor.actorId;
      const prior = q.answers.findLast(a => a.actorId === actorId);
      checkRevision(prior?.revision ?? 0, action.expectedRevision);
      if (q.answers.length >= answerVersionsPerQuestion || (prior?.revision ?? 0) >= answerVersionsPerActor) fail(422, 'interview_capacity');
      const message = append(ctx, c, 'answer', action.text, [q.message.id]);
      q.answers.push({message, actorId, revision: (prior?.revision ?? 0) + 1});
      i.revision++;
      break;
    }
    case 'advance': {
      const q = currentQuestion(i, action.questionId);
      checkRevision(i.revision, action.expectedRevision);
      const current = answers(q);
      if (action.answerIds.some(id => !current.some(a => a.message.id === id))) fail(409, 'stale_answer');
      q.selection = {answerIds: [...action.answerIds], actorId: ctx.actor.actorId, at: time(ctx), revision: i.revision};
      i.revision++;
      if (i.index + 1 < templates.get(i.template).length) {
        i.index++;
        openQuestion(ctx, c, i);
      } else {
        i.state = 'review_recap';
        writeRecap(ctx, c, i, draftRecap(i));
      }
      break;
    }
    case 'correct':
    case 'stage':
      if (i?.state !== 'review_recap') fail(409, 'recap_not_in_review');
      checkRevision(i.revision, action.expectedRevision);
      i.revision++;
      if (action.kind === 'correct') writeRecap(ctx, c, i, action.text);
      else stageInterview(ctx, i);
      break;
  }
  c.revision++;
  ctx.emit('artifact.updated', 'conversation', c.revision);
  return readConversation(ctx);
}
