// The Docker harness prepends test/e2e/device-helper.mjs in container modes.
// Audit mode also runs standalone on the host. Never print raw fixture errors.
import { execFileSync as runSql } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual as equal } from 'node:util';

let step = 'select preview probe mode';
const setupFile = '/data/setup-token';
const noteText = 'Mark the fork before the dusk walkthrough.';
const need = value => { if (!value) throw new Error('fixture assertion'); };
const ok = (client, path, body, status = body === undefined ? 200 : 201, options) =>
  client.expect(step, status, path, body, options);
const denied = (client, path, body, status, code, key) => ok(client, path, body, status, { code, key });
const lease = (attempt, expectedRevision = attempt.cardRevision) => ({ expectedRevision, attemptId: attempt.id, fence: attempt.fence });
const context = id => ({ base: `/internal/projects/${id}`, api: `/api/v1/projects/${id}` });
const humanCred = reply => ({ cookie: reply.headers.getSetCookie()[0].split(';')[0], csrf: reply.body.csrf });
const savedHuman = (clients, { cookie, csrf }) => clients.human({
  headers: new Headers({ 'set-cookie': `${cookie}; Path=/` }), body: { csrf },
});

async function replay(owner, api, through, after = '0') {
  step = 'open scoped SSE replay';
  const reply = await owner.request(step, `${api}/events`, undefined, { headers: after === '0' ? {} : { 'last-event-id': after } });
  need(reply.ok && reply.headers.get('content-type')?.startsWith('text/event-stream'));
  const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader();
  const events = [];
  let buffer = '';
  try {
    for (;;) {
      step = 'read SSE until the committed watermark';
      const { done, value } = await reader.read();
      need(!done);
      buffer += value;
      need(buffer.length < 128_000);
      for (let end; (end = buffer.indexOf('\n\n')) !== -1;) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (frame.startsWith(':')) continue;
        step = 'validate contiguous SSE frames and matching envelopes';
        const [, id, type, data] = /^id: (\d+)\nevent: ([\w.]+)\ndata: (.+)$/.exec(frame) ?? [];
        need(id && BigInt(id) === BigInt(after) + BigInt(events.length) + 1n && events.length < 100);
        const event = JSON.parse(data);
        need(event.sequence === id && event.type === type);
        events.push(event);
        if (id === through) return events;
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
}

// Compute from the historical snapshot, never from the returned card. This
// lets the source image (which lacks detail fields) and the restored candidate
// be compared without discarding fields from the integrity comparison.
function approvedWork(snapshot, digest, packageId) {
  const artifact = id => snapshot.artifacts.find(a => a.id === id);
  const {text: goal, work: pkg} = artifact(packageId).content;
  const statement = id => {
    const {revision, title, content} = artifact(id);
    return {id, revision, title, text:content.text};
  };
  return {specificationDigest:digest, goal, requirements:pkg.requirements.map(statement), acceptance:pkg.acceptance.map(statement),
    verification:pkg.verification, handoff:pkg.handoff};
}

async function capture(owner, fixture) {
  const { base, api } = context(fixture.projectId);
  const { canonical } = await import('./packages/contracts/index.mjs');
  const hash = value => createHash('sha256').update(canonical(value)).digest('hex');
  step = 'read approved snapshot and recalculate its content digest';
  const view = await ok(owner, `${base}/view`);
  const snapshot = await ok(owner, `${base}/snapshots/${fixture.digest}`);
  const { approvedAt, approver, ...content } = snapshot;
  const { actor } = await ok(owner, '/internal/session');
  need(view.specification.state === 'approved' && view.specification.digest === fixture.digest);
  need(hash(content) === fixture.digest && Number.isFinite(Date.parse(approvedAt)));
  const note = await ok(owner, `${api}/artifacts/${fixture.noteId}`);
  need(note.content.text === noteText && equal(note, content.artifacts.find(a => a.id === note.id)));

  step = 'inspect persisted checkpoint artifacts without querying credential data';
  const checkpoints = readCheckpoints(actor);
  const cards = [];
  for (const [index, reservation] of fixture.reservations.entries()) {
    const { cardId, attempt, checkpointId, decision } = reservation;
    const cp = checkpoints[checkpointId];
    need(cp?.type === 'checkpoint' && cp.revision === 1 && equal(cp.content, {
      cardId, attemptId: attempt.id, actorId: fixture.agentIds[index], fence: attempt.fence, text: checkpointText(index),
    }));
    const card = await ok(owner, `${api}/cards/${cardId}`);
    need(card.state === 'parked' && card.activeAttemptId === attempt.id && decision.request.evidenceIds.includes(checkpointId));
    // The old GET had no requirementIds field; the current GET exposes the
    // frozen package requirements. Compare both against the approved source,
    // while still hashing every historical field and checking the new value.
    const requirementIds = content.artifacts.find(a => a.id === card.packageId)?.content.work?.requirements;
    need(Array.isArray(requirementIds));
    if (Object.hasOwn(card, 'requirementIds')) need(equal(card.requirementIds, requirementIds));
    const work = approvedWork(content, fixture.digest, card.packageId);
    if (Object.hasOwn(card, 'work')) need(equal(card.work, work));
    cards.push({ ...card, requirementIds, work });
  }
  const decisions = (await ok(owner, `${api}/decisions`)).items;
  need(fixture.reservations.every(r => decisions.some(d => equal(d, r.decision))));
  need((await ok(owner, `${api}/cards/ready`)).items.length === 0);

  step = 'compare installation identity and complete scoped SSE history';
  const { actorId, actorType, deviceId, workspaceId, projectId, role, scopes } = actor;
  const { instanceFingerprint } = await ok(owner, '/internal/welcome-packet');
  need(role === 'owner' && actorType === 'human' && projectId === fixture.projectId && approver === actorId && instanceFingerprint);
  const me = await ok(owner, '/api/v1/me');
  need(me.actorId === actorId && me.deviceId === deviceId && me.workspaceId === workspaceId);
  const events = await replay(owner, api, view.watermark);
  step = 'verify tenant and actor on every committed event';
  need(events.every(e => e.projectId === projectId && e.workspaceId === workspaceId && [actorId, ...fixture.agentIds].includes(e.actorId)));
  return { principal: { actorId, actorType, deviceId, workspaceId, projectId, role, scopes, instanceFingerprint },
    snapshot: hash(snapshot), note: hash(note), checkpoints: hash(checkpoints), cards: hash(cards), decisions: hash(decisions),
    events: hash(events), watermark: view.watermark };
}

function readCheckpoints({ workspaceId, projectId }) {
  // The same tenant RLS context as HTTP; no writes or timestamp edits.
  return JSON.parse(runSql('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-h', '/run/rizzforge-pg', '-U', 'rizzforge', '-d',
    'rizzforge', '-v', `workspace=${workspaceId}`, '-v', `project=${projectId}`], {
    input: `BEGIN READ ONLY;
      SELECT set_config('rf.workspace', :'workspace', true), set_config('rf.project', :'project', true) AS project_setting \\gset
      SELECT value->'checkpoints' FROM rf_project;
      ROLLBACK;`, encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'],
  }));
}

const checkpointText = i => `Garden inspection checkpoint ${i + 1}: record the legibility of the marker.`;

async function approveAndCompile(owner, projectId, batchId) {
  const { base, api } = context(projectId);
  const { specification: spec } = await ok(owner, `${base}/view`);
  await ok(owner, `${api}/specifications/${spec.id}/approve`, { expectedRevision: spec.revision, snapshotDigest: spec.digest });
  const manifest = await ok(owner, `${base}/plan`, {});
  const plan = (await ok(owner, `${api}/plans`)).items.find(p => p.manifest.planDigest === manifest.planDigest);
  need(plan?.specificationDigest === spec.digest);
  return { digest: spec.digest, release: `${api}/plans/${plan.id}/batches/${batchId}/release`,
    wave: { expectedRevision: plan.revision, planDigest: manifest.planDigest, wave: 1 } };
}

async function seed() {
  const clients = fixtureClients('http://127.0.0.1:7410');
  const { anonymous, remember } = clients;
  step = 'redeem one setup token and materialize first wave using old preview';
  const setup = { setupSecret: remember(readFileSync(setupFile, 'utf8').trim()), displayName: 'Garden owner', projectName: 'Restore garden' };
  const race = await Promise.all([0, 1].map(() => anonymous.send(step, '/internal/setup', setup)));
  need(race.filter(r => r.status === 201).length === 1 && race.some(r => r.status === 409 && r.body.code === 'setup_already_completed'));
  const session = race.find(r => r.status === 201);
  const owner = clients.human(session), ownerCred = humanCred(session);
  const { projectId } = session.body.actor;
  const { base, api } = context(projectId);
  await ok(owner, `${base}/sample`, {});
  const { revision } = await ok(owner, `${base}/view`);
  const note = await ok(owner, `${base}/notes`, { expectedRevision: revision, title: 'Field note', text: noteText });
  const first = await approveAndCompile(owner, projectId, 'wave_1');
  const { cardIds } = await ok(owner, first.release, first.wave);
  need(cardIds.length === 2);

  step = 'enroll independent agents using local device approval and proof of possession';
  const { instanceFingerprint } = await ok(anonymous, '/enroll/v1/protocol');
  const actors = [], tokens = [], secrets = [];
  const issuingClients = { ...clients, remember: value => { secrets.push(value); return remember(value); },
    agent: token => { tokens.push(token); secrets.push(token); return clients.agent(token); } };
  for (const i of [0, 1]) actors.push(await enrollDevice(issuingClients, owner, instanceFingerprint,
    { role: 'implementer', purpose: 'agent_device', displayName: `Garden agent ${i + 1}` }));
  const agentIds = actors.map(a => a.me.actorId);
  need(new Set(agentIds).size === 2 && new Set(actors.map(a => a.me.deviceId)).size === 2);

  const reservations = [];
  for (const [i, cardId] of cardIds.entries()) {
    step = `claim, checkpoint and park reservation ${i + 1} on old preview`;
    const agent = actors[i].client, cardPath = `${api}/cards/${cardId}`;
    const card = await ok(agent, cardPath);
    const attempt = await ok(agent, `${cardPath}/claim`, { expectedRevision: card.revision });
    const { checkpointId } = await ok(agent, `${base}/cards/${cardId}/checkpoint`, { ...lease(attempt), text: checkpointText(i) }, 200);
    const request = { kind: 'clarification', title: 'Confirm the marker finish', context: 'Choose a finish for this fixture card.',
      affected: [], blockingCardIds: [cardId], evidenceIds: [checkpointId], ownerRole: 'owner',
      options: [{ id: 'matte', label: 'Use the matte marker', consequence: 'Continue the field trial.' }] };
    const decision = await ok(agent, `${api}/decisions`, request);
    const duplicate = i === 0 ? await ok(agent, `${api}/decisions`, { ...request, title: 'Confirm the alternate finish' }) : null;
    const parkKey = randomUUID();
    const parkBody = {
      ...lease(attempt, (await ok(agent, cardPath)).revision), checkpointId, decisionId: decision.id,
    };
    const parked = await ok(agent, `${cardPath}/park`, parkBody, 200, { key: parkKey });
    need(parked.state === 'parked' && parked.activeAttemptId === attempt.id);
    reservations.push({ cardId, attempt, checkpointId, decision, duplicate, parkKey, parkBody, parked });
  }
  const fixture = { setup, ownerCred, tokens, secrets, projectId, digest: first.digest, noteId: note.id, agentIds, reservations };
  fixture.baseline = await capture(owner, fixture);
  process.stdout.write(JSON.stringify(fixture));
}

async function verify(fixture, clients) {
  step = 'confirm spent setup token file is absent after restart or restore';
  need(!existsSync(setupFile));
  step = 'reject spent setup replay after restart or restore';
  await denied(clients.anonymous, '/internal/setup', fixture.setup, 409, 'setup_already_completed');
  const found = await capture(savedHuman(clients, fixture.ownerCred), fixture);
  step = 'compare stable restored state with old preview baseline';
  need(equal(found, fixture.baseline));
  console.log(`PASS: stable owner, approval, note, two checkpoints, parked cards, decisions and ${found.watermark} ordered events match`);
}

async function advance(fixture, clients, recoveryGrant) {
  const { base, api } = context(fixture.projectId);
  const previousOwner = savedHuman(clients, fixture.ownerCred);
  const [agent, rival] = fixture.tokens.map(clients.agent);
  const view = owner => ok(owner, `${base}/view`);
  const [resume, retire] = fixture.reservations;
  const answerPath = d => `${api}/decisions/${d.id}/answer`;
  const answerBody = (d, scope) => ({ expectedRevision: d.revision, choiceId: 'matte', scope });
  const answerKey = randomUUID();
  step = 'restore owner control using a replacement device, deny old owner and grant replay';
  need(/^[A-Za-z0-9_-]{43}$/.test(recoveryGrant));
  const recovery = await clients.anonymous.send(step, '/internal/recover', { recoveryGrant });
  expectReply(recovery, 200, step);
  const owner = clients.human(recovery);
  const { actor } = recovery.body, before = fixture.baseline.principal;
  need(actor.actorId === before.actorId && actor.workspaceId === before.workspaceId && actor.projectId === before.projectId &&
    actor.role === before.role && actor.deviceId !== before.deviceId);
  await denied(previousOwner, '/internal/session', undefined, 401, 'invalid_or_revoked_credential');
  await denied(clients.anonymous, '/internal/recover', { recoveryGrant }, 401, 'invalid_recovery_grant');
  need((await ok(agent, '/api/v1/me')).actorId === fixture.agentIds[0] && (await ok(rival, '/api/v1/me')).actorId === fixture.agentIds[1]);

  step = 'replay the old worker park intent without emitting an additional event';
  const replayedPark = await ok(agent, `${api}/cards/${resume.cardId}/park`, resume.parkBody, 200, { key: resume.parkKey });
  need(equal(replayedPark, resume.parked) && (await view(owner)).watermark === fixture.baseline.watermark);

  step = 'project two grouped blockers from the old preview and reject non-owner answer';
  const inbox = () => ok(owner, `${base}/decision-inbox`);
  const start = await inbox();
  const group = start.groups.find(g => g.items.some(x => x.decision.id === resume.decision.id));
  need(equal(group?.items.map(x => x.decision.id).sort(), [resume.decision.id, resume.duplicate.id].sort()));
  need(group.items.every(x => x.persistedState === 'open' && x.canSnooze && x.otherBlockers[0]?.count === 1 && x.sourceActorId === fixture.agentIds[0]));
  const cardPath = `${api}/cards/${resume.cardId}`;
  const claimBody = async () => ({ expectedRevision: (await ok(owner, cardPath)).revision, resumeAttemptId: resume.attempt.id });
  await denied(agent, `${cardPath}/claim`, await claimBody(), 409, 'decision_pending');
  await denied(agent, answerPath(resume.decision), answerBody(resume.decision, 'attempt'), 403);

  step = 'answer once; verify exact projected unblock and actor-bound receipt';
  const beforeAnswer = (await view(owner)).watermark;
  const first = answerBody(resume.decision, 'attempt');
  await denied(owner, answerPath(resume.decision), { ...first, scope: 'project' }, 422, 'scope_promotion_required');
  const answered = await ok(owner, answerPath(resume.decision), first, 201, { key: answerKey });
  need(equal(answered, await ok(owner, answerPath(resume.decision), first, 201, { key: answerKey })));
  await denied(previousOwner, answerPath(resume.decision), first, 401, 'invalid_or_revoked_credential', answerKey);
  await denied(owner, answerPath(resume.decision), first, 409, 'revision_conflict');
  const projection = (await inbox()).groups.find(g => g.id === group.id).items;
  const resolved = projection.find(x => x.decision.id === resume.decision.id);
  const pending = projection.find(x => x.decision.id === resume.duplicate.id);
  need(resolved.persistedState === 'answered' && resolved.answer.actorId === actor.actorId && resolved.answer.scope === 'attempt' &&
    resolved.answer.choiceId === 'matte' && !resolved.blockingCardIds.length && !resolved.canSnooze);
  need(pending.persistedState === 'open' && pending.otherBlockers[0]?.count === 0);
  const answerEvents = await replay(owner, api, (await view(owner)).watermark, beforeAnswer);
  need(answerEvents.length === 2 && answerEvents.every(e => e.actorId === actor.actorId) && answerEvents[0].type === 'decision.changed' &&
    answerEvents[0].subjectId === answered.id && answerEvents[0].subjectRevision === answered.revision &&
    answerEvents[1].type === 'card.changed' && answerEvents[1].subjectId === resume.cardId);
  await denied(agent, `${cardPath}/claim`, await claimBody(), 409, 'decision_pending');
  await ok(owner, answerPath(resume.duplicate), answerBody(resume.duplicate, 'card'));

  step = 'resume only the original reservation owner with an incremented fence and submit restored evidence';
  const ready = client => ok(client, `${api}/cards/ready`);
  need((await ready(agent)).items.some(c => c.id === resume.cardId && c.activeAttemptId === resume.attempt.id));
  need(!(await ready(rival)).items.some(c => c.id === resume.cardId));
  await denied(rival, `${cardPath}/claim`, await claimBody(), 403, 'forbidden');
  const renewed = await ok(agent, `${cardPath}/claim`, await claimBody());
  need(renewed.id === resume.attempt.id && BigInt(renewed.fence) > BigInt(resume.attempt.fence));
  const stale = lease(resume.attempt, renewed.cardRevision);
  const evidence = { headSha: '1'.repeat(40), artifactIds: [resume.checkpointId], requirements: ['quiet_path'],
    tests: [{ command: 'synthetic marker check', outcome: 'passed', artifactId: resume.checkpointId }], risks: [] };
  await denied(agent, `${cardPath}/heartbeat`, stale, 409, 'stale_lease');
  await denied(agent, `${cardPath}/submit`, { ...stale, evidence }, 409, 'stale_lease');
  const submitted = await ok(agent, `${cardPath}/submit`, { ...lease(renewed), evidence }, 200);
  need(submitted.state === 'review');

  step = 'keep current-plan reservation, then retire superseded work under owner authority only';
  const retireBody = { expectedRevision: (await ok(owner, `${api}/cards/${retire.cardId}`)).revision, reason: 'The approved planting boundary changed.' };
  const retirePath = `${base}/cards/${retire.cardId}/retire`, retireKey = randomUUID();
  await denied(owner, retirePath, retireBody, 409, 'plan_not_superseded');
  const { revision } = await view(owner);
  await ok(owner, `${base}/notes`, { expectedRevision: revision, title: 'Revised scope', text: 'Keep plantings inside the updated boundary.' });
  const next = await approveAndCompile(owner, fixture.projectId, 'revised_wave_1');
  need(next.digest !== fixture.digest);
  await denied(owner, next.release, next.wave, 409, 'prior_work_reserved');
  await denied(rival, retirePath, retireBody, 403, 'scope_required');
  const beforeRetire = (await view(owner)).watermark;
  const retired = await ok(owner, retirePath, retireBody, 200, { key: retireKey });
  need(retired.state === 'canceled' && retired.activeAttemptId === null);
  need(equal(retired, await ok(owner, retirePath, retireBody, 200, { key: retireKey })));
  const retireEvents = await replay(owner, api, (await view(owner)).watermark, beforeRetire);
  need(retireEvents.length === 1 && retireEvents[0].type === 'card.changed' && retireEvents[0].subjectId === retire.cardId &&
    retireEvents[0].subjectRevision === retired.revision && retireEvents[0].actorId === actor.actorId);
  await denied(rival, `${api}/cards/${retire.cardId}/heartbeat`, lease(retire.attempt, retired.revision), 409, 'stale_lease');
  const replacement = await ok(owner, next.release, next.wave);
  need(replacement.cardIds.length > 0 && replacement.cardIds.every(id => !fixture.reservations.some(r => r.cardId === id)));
  const readyAfter = (await ready(rival)).items.map(c => c.id).sort();
  const {requirementIds, work, ...retiredDetail} = await ok(owner, `${api}/cards/${retire.cardId}`);
  const original = await ok(owner, `${base}/snapshots/${fixture.digest}`);
  need(equal(requirementIds,original.artifacts.find(a=>a.id===retired.packageId).content.work.requirements));
  need(equal(work,approvedWork(original, fixture.digest, retired.packageId)));
  need(equal(readyAfter, [...replacement.cardIds].sort()) && equal(retiredDetail, retired));

  step = 'compare historical snapshot and both original checkpoints after candidate mutations';
  const { canonical } = await import('./packages/contracts/index.mjs');
  const hash = value => createHash('sha256').update(canonical(value)).digest('hex');
  need(hash(readCheckpoints(actor)) === fixture.baseline.checkpoints);
  need(hash(await ok(owner, `${base}/snapshots/${fixture.digest}`)) === fixture.baseline.snapshot);
  process.stdout.write(JSON.stringify({ recoveryGrant, ownerCred: humanCred(recovery) }));
}

function audit(dir) {
  step = 'audit Docker logs without printing fixture credentials';
  const baseline = JSON.parse(readFileSync(join(dir, 'baseline.json'), 'utf8'));
  const advanced = JSON.parse(readFileSync(join(dir, 'advanced.json'), 'utf8'));
  const secrets = [baseline.setup.setupSecret, ...baseline.secrets, advanced.recoveryGrant,
    ...[baseline.ownerCred, advanced.ownerCred].flatMap(c => [c.csrf, c.cookie.split('=')[1]])];
  for (const file of ['source.log', 'restored.log']) {
    const log = readFileSync(join(dir, file), 'utf8');
    need(log.includes('database system is shut down') && secrets.every(s => s && !log.includes(s)));
  }
  console.log('PASS: clean shutdown and no fixture credentials in source or candidate runtime logs');
}

try {
  const mode = process.argv[1];
  if (process.argv[2] === 'audit') audit(process.argv[3]);
  else if (mode === 'seed') { need(!process.stdout.isTTY); await seed(); }
  else {
    const [json, grant] = readFileSync(0, 'utf8').split('\n');
    const fixture = JSON.parse(json), clients = fixtureClients('http://127.0.0.1:7410');
    if (mode === 'verify') await verify(fixture, clients);
    else if (mode === 'advance') { need(!process.stdout.isTTY); await advance(fixture, clients, grant.trim()); }
    else need(false);
  }
} catch (error) {
  console.error(`FAIL: ${step}`);
  if (Number.isInteger(error?.actual) && Number.isInteger(error?.expected) && error.actual >= 100 && error.actual <= 599) {
    console.error(`HTTP status ${error.actual}; expected ${error.expected}`);
  }
  process.exitCode = 1;
}
