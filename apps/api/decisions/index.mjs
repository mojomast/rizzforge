import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { authorizeBoard } from '../board/index.mjs';
import { ascii, digest } from '../../../packages/planner/index.mjs';
import { validate } from '../../../packages/planner/schema.mjs';

const idPattern = '^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$';
const id = { type: 'string', pattern: idPattern };
const revision = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const text = maxLength => ({ type: 'string', minLength: 1, maxLength });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const api = JSON.parse(readFileSync(new URL('../../../contracts/openapi.json', import.meta.url), 'utf8'));
const answer = api.paths['/api/v1/projects/{projectId}/decisions/{decisionId}/answer'].post.requestBody.content['application/json'].schema;
// Only this internal route uses an artifact scope. It is not part of the v1 contract.
const artifactAnswer = { ...answer, properties: { ...answer.properties, expectedRevision: revision, scope: { const: 'artifact' } } };
const informational = new Set(['clarification', 'product', 'technical']);
const owners = new Set(['owner', 'director']);
const routes = new Map([
  ['', { op: 'decisionInbox', method: 'GET', scope: 'workspace:read' }],
  ['snooze', { op: 'snoozeDecision', method: 'POST', scope: 'decision:answer', schema: object({ expectedRevision: revision, until: text(24) }) }],
  ['reopen', { op: 'reopenDecision', method: 'POST', scope: 'decision:answer', schema: object({ expectedRevision: revision }) }],
  ['answer', { op: 'answerArtifactDecision', method: 'POST', scope: 'decision:answer', schema: artifactAnswer }],
  ['propose-knowledge', { op: 'proposeDecisionKnowledge', method: 'POST', scope: 'decision:answer', status: 201,
    schema: object({ expectedRevision: revision, text: text(4000), supersedes: object({ id, revision }) }, ['expectedRevision', 'text']) }],
  ['approve', { op: 'approveDecisionKnowledge', method: 'POST', scope: 'proposal:apply', schema: object({ expectedRevision: revision }) }],
]);
const operations = new Map([...routes.values()].map(route => [route.op, route]));
const segment = idPattern.slice(1, -1);
const pathPattern = new RegExp(`^/internal/projects/(${segment})/decision-inbox(?:/(${segment})/(snooze|reopen|answer|propose-knowledge)|/knowledge/(${segment})/(approve))?$`);
const own = (obj, key) => obj && Object.hasOwn(obj, key) ? obj[key] : undefined;
const values = obj => Object.values(obj ?? {});
const actionable = state => state === 'open' || state === 'snoozed';

function fail(status, code) {
  throw Object.assign(new Error(code), { status, code });
}

export function resolveDecisionHttp(req, url) {
  const match = pathPattern.exec(url.pathname);
  if (!match) return undefined;
  const [, projectId, decisionId, action, knowledgeId, approval] = match;
  const { method, op, scope, schema, status = 200 } = routes.get(action ?? approval ?? '');
  if (req.method !== method) fail(405, 'method_not_allowed');
  if (url.search) fail(400, 'invalid_query');
  const params = { projectId, ...(decisionId && { decisionId }), ...(knowledgeId && { knowledgeId }) };
  return { op, params, route: { scope, status, input: schema && (body => validate(schema, body) === null) } };
}

function decision(ctx, decisionId = ctx.params.decisionId) {
  const found = own(ctx.state.board?.decisions, decisionId);
  if (!found) fail(404, 'not_found');
  return found;
}

function permission(ctx, op, params = ctx.params) {
  authorizeBoard({ ...ctx, op, params });
}

function artifactTarget(entry) {
  const { request } = entry.view;
  if (entry.gate || !informational.has(request.kind) || request.blockingCardIds.length || request.affected.length !== 1) return undefined;
  const [target] = request.affected;
  return target.type === 'artifact' ? target : undefined;
}

function visibleArtifact(ctx, target) {
  const record = own(ctx.state.artifacts, target.id);
  if (!record || (record.workspaceId !== undefined && record.workspaceId !== ctx.actor.workspaceId) ||
      (record.projectId !== undefined && record.projectId !== ctx.actor.projectId)) return undefined;
  return record;
}

function knowledge(ctx, knowledgeId = ctx.params.knowledgeId) {
  const item = own(ctx.state.decisionKnowledge, knowledgeId);
  if (!item) fail(404, 'not_found');
  return item;
}

// Run under the same live project transaction as the handler, before receipt lookup.
// Recheck permissions and object boundaries here; revisions, due times and state
// transitions belong to first execution, so they cannot invalidate a valid replay.
export function authorizeDecisionHttp(ctx) {
  const { op, actor, params } = ctx;
  const route = operations.get(op);
  if (!route) return undefined;
  if (!actor?.projectId || params.projectId !== actor.projectId) fail(404, 'not_found');
  if (!actor.actorId || !actor.workspaceId || !Array.isArray(actor.scopes) || !actor.scopes.includes(route.scope)) fail(403, 'forbidden');
  if (op === 'decisionInbox') {
    permission(ctx, 'listDecisions');
  } else if (op === 'approveDecisionKnowledge') {
    if (actor.actorType !== 'human' || !owners.has(actor.role) || !actor.scopes.includes('workspace:read')) fail(403, 'forbidden');
    decision(ctx, knowledge(ctx).source.decisionId);
  } else {
    permission(ctx, 'answerDecision');
    if (op === 'answerArtifactDecision') {
      const target = artifactTarget(decision(ctx));
      if (!target) fail(422, 'artifact_scope_unavailable');
      if (!visibleArtifact(ctx, target)) fail(404, 'not_found');
    }
  }
  return true;
}

const due = (entry, now) => entry.view.state === 'snoozed' && entry.snooze?.until <= now;
const date = ms => new Date(ms).toISOString();

function matchesAnswerAcl(ctx, decisionId) {
  try {
    permission(ctx, 'answerDecision', { projectId: ctx.params.projectId, decisionId });
    return true;
  } catch (err) {
    if (err.status === 403) return false;
    throw err;
  }
}

function projectInbox(ctx) {
  const groups = new Map();
  const { state, now, actor } = ctx;
  const blockingCounts = new Map();
  const entries = values(state.board?.decisions);
  for (const { view } of entries) {
    if (view.state !== 'answered') for (const cardId of view.request.blockingCardIds) {
      blockingCounts.set(cardId, (blockingCounts.get(cardId) ?? 0) + 1);
    }
  }
  for (const entry of entries) {
    const { view, answer, createdAt, sourceActorId, snooze } = entry;
    const { request } = view;
    const reopenDue = due(entry, now);
    const target = artifactTarget(entry);
    const record = target && visibleArtifact(ctx, target);
    const canAnswer = actionable(view.state) && matchesAnswerAcl(ctx, view.id);
    const canAnswerArtifact = Boolean(canAnswer && record && record.revision === target.revision);
    const item = { decision: { ...view, state: reopenDue ? 'open' : view.state }, persistedState: view.state, reopenDue,
      createdAt: date(createdAt), sourceActorId, answer: answer ?? null, snooze: snooze ?? null,
      canSnooze: canAnswer, canAnswerArtifact,
      blockingCardIds: view.state === 'answered' ? [] : request.blockingCardIds,
      // This is a blocker count only; releasing the last decision does not imply readiness.
      otherBlockers: view.state === 'answered' ? [] : request.blockingCardIds.map(cardId => ({ cardId, count: blockingCounts.get(cardId) - 1 })),
    };
    const targets = request.affected.length ? request.affected.map(t => [t.type, t.id, t.revision]).sort((a, b) => ascii(a[0], b[0]) || ascii(a[1], b[1]) || a[2] - b[2])
      : [...request.blockingCardIds].sort(ascii).map(cardId => ['blocking_card', cardId]);
    const groupId = `group_${digest([actor.workspaceId, actor.projectId, request.kind, targets])}`;
    if (!groups.has(groupId)) groups.set(groupId, { id: groupId, kind: request.kind, items: [] });
    groups.get(groupId).items.push(item);
  }
  const rank = ({ decision: { state } }) => state === 'open' ? 0 : state === 'snoozed' ? 1 : 2;
  const deadline = ({ decision: { request } }) => request.deadline ? Date.parse(request.deadline) : Infinity;
  const compare = (a, b) => rank(a) - rank(b) || deadline(a) - deadline(b) || ascii(a.createdAt, b.createdAt) || ascii(a.decision.id, b.decision.id);
  const sorted = [...groups.values()];
  for (const group of sorted) group.items.sort(compare);
  sorted.sort((a, b) => compare(a.items[0], b.items[0]));
  return { groups: sorted, knowledge: values(state.decisionKnowledge).sort((a, b) => a.proposedAt - b.proposedAt || ascii(a.id, b.id)) };
}

function checkRevision(expected, actual) {
  if (expected !== actual) fail(409, 'revision_conflict');
}

function changed(ctx, entry, state) {
  entry.view.state = state;
  entry.view.revision++;
  ctx.emit('decision.changed', entry.view.id, entry.view.revision);
  return entry.view;
}

function snoozeDecision(ctx, entry) {
  if (!actionable(entry.view.state)) fail(409, 'decision_closed');
  const until = Date.parse(ctx.body.until);
  if (!Number.isFinite(until) || date(until) !== ctx.body.until || until <= ctx.now) fail(422, 'invalid_snooze_until');
  entry.snooze = { until, at: ctx.now, actorId: ctx.actor.actorId };
  return changed(ctx, entry, 'snoozed');
}

function reopenDecision(ctx, entry) {
  if (!due(entry, ctx.now)) fail(409, 'snooze_not_due');
  entry.snooze.reopenedAt = ctx.now;
  return changed(ctx, entry, 'open');
}

function answerArtifactDecision(ctx, entry) {
  if (!actionable(entry.view.state)) fail(409, 'decision_closed');
  const target = artifactTarget(entry); // Shape and project visibility already checked in ACL.
  checkRevision(target.revision, visibleArtifact(ctx, target).revision);
  if (!entry.view.request.options.some(option => option.id === ctx.body.choiceId)) fail(422, 'unknown_choice');
  entry.answer = { ...ctx.body, target: structuredClone(target), actorId: ctx.actor.actorId, at: ctx.now };
  return changed(ctx, entry, 'answered');
}

function proposeDecisionKnowledge(ctx, entry) {
  const { view, answer } = entry;
  if (view.state !== 'answered' || !answer || !informational.has(view.request.kind)) fail(409, 'knowledge_source_unavailable');
  const text = ctx.body.text.trim();
  if (!text) fail(422, 'invalid_knowledge_text');
  const supersedes = ctx.body.supersedes;
  if (supersedes) checkPredecessor(ctx, supersedes);
  const item = { id: `knowledge_${randomUUID()}`, revision: 1, state: 'proposed', text,
    source: { decisionId: view.id, revision: view.revision, choiceId: answer.choiceId },
    supersedes: supersedes ?? null, proposedBy: ctx.actor.actorId, proposedAt: ctx.now };
  (ctx.state.decisionKnowledge ??= {})[item.id] = item;
  return item;
}

function checkPredecessor(ctx, ref) {
  const prior = knowledge(ctx, ref.id);
  checkRevision(ref.revision, prior.revision);
  if (prior.state !== 'approved') fail(409, 'knowledge_predecessor_not_approved');
  return prior;
}

function approveKnowledge(ctx) {
  const item = knowledge(ctx);
  checkRevision(ctx.body.expectedRevision, item.revision);
  if (item.state !== 'proposed') fail(409, 'knowledge_not_proposed');
  const { view, answer } = decision(ctx, item.source.decisionId);
  checkRevision(item.source.revision, view.revision);
  if (view.state !== 'answered' || answer?.choiceId !== item.source.choiceId) fail(409, 'knowledge_source_unavailable');
  if (item.supersedes) {
    const prior = checkPredecessor(ctx, item.supersedes);
    prior.state = 'superseded';
    prior.revision++;
    prior.supersededBy = item.id;
    prior.supersededAt = ctx.now;
  }
  item.state = 'approved';
  item.revision++;
  item.approvedBy = ctx.actor.actorId;
  item.approvedAt = ctx.now;
  return item;
}

export function decisionHttp(ctx) {
  if (!authorizeDecisionHttp(ctx)) return undefined;
  const { op, body } = ctx;
  const { schema } = operations.get(op);
  if (schema && validate(schema, body) !== null) fail(422, 'invalid_input');
  if (op === 'decisionInbox') return structuredClone(projectInbox(ctx));
  if (op === 'approveDecisionKnowledge') return structuredClone(approveKnowledge(ctx));
  const entry = decision(ctx);
  checkRevision(body.expectedRevision, entry.view.revision);
  const handle = { snoozeDecision, reopenDecision, answerArtifactDecision, proposeDecisionKnowledge }[op];
  return structuredClone(handle(ctx, entry));
}
