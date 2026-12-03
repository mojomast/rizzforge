import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { enrollDevice } from '../e2e/device-helper.mjs';
import { enabled, workflow } from './fixture.mjs';

test('HTTP proposal promotion and semantic graph revisions preserve the approved snapshot', { skip: !enabled }, async t => {
  const f = await workflow(t);
  const { owner, internal, api, view } = f;
  await f.seed();
  const author = await owner.expect('create note source', 201, `${internal}/notes`, {
    expectedRevision: (await view()).revision, title: 'Synthetic accessibility observation', text: 'Use raised lettering.',
  });
  const proposalBody = { expectedRevision: (await view()).revision, artifactId: author.id };
  const proposalKey = randomUUID();
  const propose = () => owner.expect('propose requirement', 201, `${internal}/propose`, proposalBody, { key: proposalKey });
  const proposal = await propose();
  const { instanceFingerprint } = await f.clients.anonymous.expect('read local protocol', 200, '/enroll/v1/protocol');
  const contributor = (await enrollDevice(f.clients, owner, instanceFingerprint, {
    displayName: 'Contributing gardener', purpose: 'human_device', role: 'contributor',
  })).client;
  const applyPath = `${api}/proposals/${proposal.id}/apply`;
  const body = { expectedRevision: proposal.revision, baseRevisions: proposal.baseRevisions };
  const key = randomUUID();
  await contributor.expect('promotion requires separate approval grant', 403, applyPath, body, { key, code: 'scope_required' });
  const applied = await owner.expect('apply approved promotion', 201, applyPath, body, { key });
  assert.equal(applied.state, 'accepted');
  assert.deepEqual(await propose(), proposal, 'generation replay is historical even after acceptance');
  const promoted = (await view()).artifacts.filter(a => a.type === 'requirement' && a.provenanceIds.includes(author.id));
  assert.equal(promoted.length, 1);
  const inboxPath = `${internal}/decision-inbox`;
  const inbox = () => owner.expect('read knowledge and decisions', 200, inboxPath);
  const artifactDecision = (await inbox()).groups[0].items[0].decision;
  const artifactBefore = (await view()).artifacts.find(a => a.id === 'marker');
  const resolved = await owner.expect('record narrowly scoped artifact answer', 200, `${inboxPath}/${artifactDecision.id}/answer`, {
    expectedRevision: artifactDecision.revision, choiceId: 'matte', scope: 'artifact',
  });
  assert.equal(resolved.state, 'answered');
  assert.deepEqual((await inbox()).knowledge, [], 'an answer does not silently become reusable guidance');
  const proposeKnowledge = (text, supersedes) => owner.expect('propose guidance from exact answered revision', 201,
    `${inboxPath}/${artifactDecision.id}/propose-knowledge`, { expectedRevision: resolved.revision, text, ...(supersedes && { supersedes }) });
  const guidance = await proposeKnowledge('Inspect low-glare lettering at dusk.');
  assert.deepEqual(guidance.source, { decisionId: artifactDecision.id, revision: resolved.revision, choiceId: 'matte' });
  const approvalPath = `${inboxPath}/knowledge/${guidance.id}/approve`;
  const knowledgeBody = { expectedRevision: guidance.revision };
  await contributor.expect('guidance approval requires separate ACL', 403, approvalPath, knowledgeBody, { code: 'scope_required' });
  const guidanceKey = randomUUID();
  const approveKnowledge = () => owner.expect('explicitly approve guidance', 200, approvalPath, knowledgeBody, { key: guidanceKey });
  const accepted = await approveKnowledge();
  assert.equal(accepted.state, 'approved');
  const replacement = await proposeKnowledge('Inspect low-glare lettering at two distances.', { id: accepted.id, revision: accepted.revision });
  const next = await owner.expect('approve proposed replacement', 200, `${inboxPath}/knowledge/${replacement.id}/approve`, { expectedRevision: replacement.revision });
  const knowledge = (await inbox()).knowledge;
  assert.deepEqual(knowledge.find(k => k.id === accepted.id), { ...accepted, state: 'superseded', revision: accepted.revision + 1,
    supersededBy: next.id, supersededAt: next.approvedAt });
  assert.deepEqual((await view()).artifacts.find(a => a.id === 'marker'), artifactBefore, 'guidance does not edit the artifact');
  const approved = await f.approve();
  const plan = await f.compile();
  const snapshotPath = `${internal}/snapshots/${approved}`;
  const history = await owner.expect('read approved snapshot', 200, snapshotPath);
  assert.ok(history.edges.some(e => e.type === 'derived_from' && e.from === promoted[0].id && e.to === author.id));
  const graph = (type, from, to, expectedRevision) => ({ action: 'addEdge', type, from, to, expectedRevision });
  const beforeCycle = await view();
  await owner.expect('reject reverse prerequisite cycle', 422, `${internal}/graph`,
    graph('depends_on', 'marker', 'pilot', beforeCycle.revision), { code: 'dependency_cycle' });
  assert.deepEqual(await view(), beforeCycle);
  await owner.expect('add decorative arrow in the same direction', 201, `${internal}/graph`,
    graph('decorative', 'marker', 'pilot', beforeCycle.revision));
  await f.approve();
  const after = await f.compile();
  assert.deepEqual(after.waves, plan.waves, 'decorative arrow must not affect waves');
  await f.restart();
  assert.deepEqual(await approveKnowledge(), accepted, 'approval replay returns the original receipt, not current knowledge state');
  assert.deepEqual((await inbox()).knowledge, knowledge);
  const replay = await owner.expect('replay exact accepted promotion after restart', 201, applyPath, body, { key });
  assert.deepEqual(replay, applied);
  await owner.expect('new key cannot apply promotion again', 409, applyPath, body, { code: 'stale_proposal' });
  assert.deepEqual((await view()).artifacts.filter(a => a.provenanceIds.includes(author.id)), promoted);
  assert.deepEqual(await owner.expect('read original approval after restart', 200, snapshotPath), history);
});
