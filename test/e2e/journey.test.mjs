import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual, promisify } from 'node:util';
import test from 'node:test';
import { check, enrollDevice, expectReply, fixtureClients } from './device-helper.mjs';

async function docker(args, step, timeout = 12000) {
  try {
    return await promisify(execFile)('docker', args, { timeout, maxBuffer: 2 * 1024 * 1024 });
  } catch {
    // Child-process errors include stdout/stderr, which must not reach TAP.
    throw new Error(`${step}: Docker command failed`);
  }
}

async function fixtureContainer(origin) {
  const name = process.env.RIZZFORGE_TEST_CONTAINER;
  check(/^rizzforge-e2e-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(name), 'expected the disposable e2e runner container');
  const { stdout } = await docker(['inspect', '--type', 'container', '--format', '{{.Id}}\n{{json .Mounts}}\n{{json .NetworkSettings.Ports}}', name], 'inspect runner fixture');
  const [id, mountJson, portJson] = stdout.trim().split('\n');
  let mounts, ports;
  try { mounts = JSON.parse(mountJson); ports = JSON.parse(portJson); } catch { throw new Error('invalid Docker fixture metadata'); }
  const port = ports?.['7410/tcp'];
  // The PostgreSQL parent image declares a separate anonymous volume, unused
  // by this entry point (PGDATA points inside /data).
  const data = mounts?.find(mount => mount.Destination === '/data');
  check(/^[a-f0-9]{64}$/.test(id) && data?.Type === 'volume' && data.Name === name && port?.length === 1 &&
    port[0].HostIp === '127.0.0.1' && port[0].HostPort === new URL(origin).port,
  'refusing to restart a container without the runner volume and loopback binding');
  return id;
}

async function until(step, ms, probe, interval = 500) {
  const deadline = performance.now() + ms;
  do {
    if (await probe()) return;
    await delay(interval);
  } while (performance.now() < deadline);
  throw new Error(`${step}: timed out`);
}

// Read until the last committed event from the Studio watermark, then cancel.
// Do not wait on a live stream for EOF, or inspect the database to fake replay.
async function replay(client, path, after, through) {
  const response = await client.request('open event replay', path, undefined, { headers: { 'last-event-id': after } });
  const reader = response.body?.getReader();
  const events = [];
  try {
    check(response.status === 200 && response.headers.get('content-type')?.startsWith('text/event-stream') && reader,
      'expected authenticated event stream');
    let buffer = '';
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      check(!done, 'event stream closed before reaching watermark');
      buffer += decoder.decode(value, { stream: true });
      check(buffer.length < 128 * 1024, 'invalid event stream framing');
      for (let end; (end = buffer.indexOf('\n\n')) !== -1;) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (frame.startsWith(':')) continue;
        const [, id, type, data] = /^id: (\d+)\nevent: ([\w.]+)\ndata: (.+)$/.exec(frame) ?? [];
        check(id && type && data, 'invalid event frame');
        let event;
        try { event = JSON.parse(data); } catch { throw new Error('invalid event JSON'); }
        check(event.sequence === id && event.type === type, 'event envelope must match its SSE frame');
        events.push(event);
        if (id === through) return events;
      }
    }
  } finally {
    await reader?.cancel().catch(() => {});
  }
}

const leaseOf = (attempt, expectedRevision = attempt.cardRevision) => ({ expectedRevision, attemptId: attempt.id, fence: attempt.fence });

async function journey(clients, container, t) {
  const { anonymous, remember } = clients;
  const observePi = process.env.RIZZFORGE_A06_PI === '1';
  const checkPi = async (boots, step) => {
    if (!observePi) return;
    const { stdout } = await docker(['exec', container, 'cat', '/data/.a06-pi-observations'], `read Pi ledger ${step}`);
    check(stdout === 'api boot\npi prompt\ncontrol transport completed\n'.repeat(boots),
      `${step}: expected exactly one positive-control Pi invocation per API boot and no others`);
  };
  let secret;
  try { secret = (await readFile(`${process.env.RIZZFORGE_DATA}/setup-token`, 'utf8')).trim(); }
  catch { throw new Error('could not read the disposable setup token'); }
  const setup = { setupSecret: remember(secret), displayName: 'Garden director', projectName: 'Night garden' };
  const setupRace = await Promise.all([0, 1].map(() => anonymous.send('redeem setup', '/internal/setup', setup)));
  check(setupRace.filter(r => r.status === 201).length === 1 && setupRace.filter(r => r.status === 409).length === 1,
    'concurrent setup must create exactly one owner');
  const owner = clients.human(setupRace.find(r => r.status === 201));
  const me = await owner.expect('identify owner', 200, '/api/v1/me');
  check(me.actorType === 'human' && me.scopes.includes('spec:approve') && me.scopes.includes('merge:authorize'), 'owner scopes');
  check((await owner.expect('read OpenAPI', 200, '/api/v1/openapi.json')).openapi === '3.1.1', 'OpenAPI version');
  const { instanceFingerprint } = await anonymous.expect('read enrollment protocol', 200, '/enroll/v1/protocol');
  check(/^[a-f0-9]{64}$/.test(instanceFingerprint), 'local instance fingerprint format');
  const [project] = (await owner.expect('list owner projects', 200, '/api/v1/projects')).items;
  const base = `/internal/projects/${project.id}`, api = `/api/v1/projects/${project.id}`;
  const view = () => owner.expect('read Studio view', 200, base + '/view');
  await owner.expect('reject cross-project read', 404, '/internal/projects/other/view');
  await owner.expect('seed sample workspace', 201, base + '/sample', {});
  let v = await view();
  check(v.edges.some(e => e.type === 'depends_on'), 'Studio fixture has dependencies');
  const key = randomUUID(), note = { expectedRevision: v.revision, title: 'Ranger observation', text: 'Markers should be legible after sunset.' };
  const created = await owner.expect('write Studio note', 201, base + '/notes', note, { key });
  const replayed = await owner.expect('replay Studio note', 201, base + '/notes', note, { key });
  check(replayed.id === created.id, 'note replay returns the same artifact');
  await owner.expect('reject changed note under same key', 409, base + '/notes', { ...note, title: 'different' }, { key, code: 'idempotency_conflict' });
  v = await view();
  const proposal = await owner.expect('propose requirement', 201, base + '/propose', { artifactId: created.id, expectedRevision: v.revision });
  const applied = await owner.expect('apply requirement', 201, `${api}/proposals/${proposal.id}/apply`, {
    expectedRevision: proposal.revision, baseRevisions: proposal.baseRevisions,
  });
  check(applied.state === 'accepted', 'proposal must be accepted');
  const { specification: spec } = await view();
  await owner.expect('approve specification', 201, `${api}/specifications/${spec.id}/approve`, { expectedRevision: spec.revision, snapshotDigest: spec.digest });
  const manifest = await owner.expect('compile Studio plan', 201, base + '/plan', {});
  check(manifest.waves.length === 2, 'fixture must compile into two waves');
  const [plan] = (await owner.expect('list plans', 200, api + '/plans')).items;
  const release = (wave, status, code) => owner.expect(`release wave ${wave}`, status, `${api}/plans/${plan.id}/batches/wave_${wave}/release`, {
    expectedRevision: plan.revision, planDigest: manifest.planDigest, wave,
  }, { code });
  await release(2, 409, 'wave_blocked');
  const [batch, repeat] = await Promise.all([release(1, 201), release(1, 201)]);
  check(batch.cardIds.length === 2 && new Set(batch.cardIds).size === 2 && isDeepStrictEqual(repeat, batch),
    'parallel releases with independent keys must return one materialized card set');
  const [cardId, independentId] = batch.cardIds;
  const ready = () => owner.expect('read ready cards', 200, api + '/cards/ready');
  const initial = (await ready()).items;
  check(initial.length === 2 && batch.cardIds.every(id => initial.some(card => card.id === id)), 'only wave-one cards start ready');

  const enroll = (displayName, purpose, role) => enrollDevice(clients, owner, instanceFingerprint, { displayName, purpose, role });
  const agents = [await enroll('Garden implementer one', 'agent_device', 'implementer'), await enroll('Garden implementer two', 'agent_device', 'implementer')];
  const reviewer = await enroll('Garden reviewer', 'human_device', 'reviewer');
  const principals = [me, ...agents.map(a => a.me), reviewer.me];
  check(new Set(principals.map(p => p.actorId)).size === 4 && new Set(principals.map(p => p.deviceId)).size === 4 &&
    principals.every(p => p.workspaceId === me.workspaceId), 'expected four distinct principals/devices in one workspace');
  check(agents.every(a => a.me.actorType === 'agent' && a.me.scopes.includes('card:claim')) &&
    reviewer.me.actorType === 'human' && reviewer.me.scopes.includes('card:review'), 'roles must come from enrollment');

  const cardPath = `${api}/cards/${cardId}`, workPath = `${base}/cards/${cardId}`, independentPath = `${api}/cards/${independentId}`;
  const claim = { expectedRevision: initial.find(card => card.id === cardId).revision };
  const race = await Promise.all(agents.map(a => a.client.send('race claim', cardPath + '/claim', claim)));
  const won = race.findIndex(r => r.status === 201);
  check(won !== -1 && race.filter(r => r.status === 201).length === 1, 'one enrolled agent must win the concurrent claim');
  const [winner, loser] = [agents[won], agents[1 - won]];
  expectReply(race[1 - won], 409, 'losing claim', 'revision_conflict');
  const attempt = race[won].body;
  const independentClaim = { expectedRevision: initial.find(card => card.id === independentId).revision };
  await winner.client.expect('deny a second active claim before park', 409, independentPath + '/claim', independentClaim, { code: 'capacity_exhausted' });
  await loser.client.expect('deny checkpoint by other agent', 403, workPath + '/checkpoint', {
    ...leaseOf(attempt), text: 'Synthetic foreign checkpoint',
  }, { code: 'attempt_required' });
  const { checkpointId } = await winner.client.expect('write fenced checkpoint', 200, workPath + '/checkpoint', {
    ...leaseOf(attempt), text: 'Synthetic dusk-route observation: use the matte marker for the trial.',
  });
  const text = { kind: 'clarification', title: 'Confirm the marker finish', context: 'Use the staged dusk-route observations to choose the test marker.',
    affected: [], blockingCardIds: [cardId], evidenceIds: [checkpointId], ownerRole: 'owner',
    options: [{ id: 'matte', label: 'Use the matte marker', consequence: 'Continue the controlled fixture trial.' }] };
  await checkPi(1, 'before requesting the blocker');
  const decision = await winner.client.expect('request a blocking human decision', 201, api + '/decisions', text);
  const card = () => owner.expect('read card', 200, cardPath);
  const beforePark = (await view()).watermark;
  const parked = await winner.client.expect('park with durable checkpoint', 200, cardPath + '/park', {
    ...leaseOf(attempt, (await card()).revision), checkpointId, decisionId: decision.id,
  });
  check(parked.state === 'parked' && parked.activeAttemptId === attempt.id, 'park must retain the attempt reservation');
  const independent = await winner.client.expect('claim independent work in freed slot', 201, independentPath + '/claim', independentClaim);
  const afterPark = (await view()).watermark;
  const eventsPath = api + '/events';
  const parkedEvents = await replay(owner, eventsPath, beforePark, afterPark);
  check(parkedEvents.length === 2 && parkedEvents[0].subjectId === cardId && parkedEvents[0].subjectRevision === parked.revision &&
    parkedEvents[1].subjectId === independentId && parkedEvents.every(e => e.type === 'card.changed' && e.actorId === winner.me.actorId),
  'stream must contain the committed park and independent claim');
  check(Date.parse(independent.leaseExpiresAt) - Date.parse(parkedEvents[1].occurredAt) === 120000, 'lease is anchored to the database event clock');

  const inboxPath = `${base}/decision-inbox`;
  const decisionPath = `${inboxPath}/${decision.id}`;
  const inboxItem = async () => (await owner.expect('read decision inbox', 200, inboxPath)).groups
    .flatMap(group => group.items).find(item => item.decision.id === decision.id);
  const snoozed = await owner.expect('snooze the parked blocker', 200, decisionPath + '/snooze', {
    expectedRevision: decision.revision, until: new Date(Date.now() + 10000).toISOString(),
  });
  const beforeRestart = (await view()).watermark;
  const waitingEvents = [...parkedEvents, ...await replay(owner, eventsPath, afterPark, beforeRestart)];
  check(snoozed.state === 'snoozed', 'blocker should be snoozed before restart');
  await checkPi(1, 'after park and snooze');
  await docker(['restart', container], 'restart parked fixture', 75000);
  await until('fixture readiness after restart', 30000, async () => {
    try { await anonymous.expect('probe readiness', 200, '/readyz'); return true; } catch { return false; }
  });
  await anonymous.expect('deny setup replay after restart', 409, '/internal/setup', setup);
  const persisted = await view();
  check(persisted.project.id === project.id && persisted.specification.state === 'approved' && persisted.specification.digest === spec.digest,
    'owner session and approved snapshot must survive restart');
  check((await card()).state === 'parked' && (await card()).activeAttemptId === attempt.id, 'parked reservation must survive restart');
  const survived = (await owner.expect('read durable decisions', 200, api + '/decisions')).items.find(d => d.id === decision.id);
  check(survived?.state === 'snoozed' && survived.revision === snoozed.revision && survived.request.evidenceIds.includes(checkpointId),
    'unanswered decision and its checkpoint must survive restart');
  const restartEvents = await replay(owner, eventsPath, beforePark, beforeRestart);
  check(isDeepStrictEqual(restartEvents, waitingEvents), 'committed events must replay identically after restart');
  await checkPi(2, 'after restart while still unanswered');
  const resumePath = cardPath + '/claim';
  const reservation = async () => ({ expectedRevision: (await card()).revision, resumeAttemptId: attempt.id });
  await winner.client.expect('deny resume before decision', 409, resumePath, await reservation(), { code: 'decision_pending' });
  await until('server clock reaches snooze deadline', 15000, async () => (await inboxItem())?.reopenDue);
  const reopened = await owner.expect('reopen the due, unanswered blocker', 200, decisionPath + '/reopen', { expectedRevision: snoozed.revision });
  check(reopened.state === 'open', 'due reopen must not answer the blocker');

  const headSha = '1'.repeat(40);
  // Both sample wave-one packages implement quiet_path. This same project
  // artifact, frozen requirement and exact-head payload later pass live submit.
  const evidence = { repositoryId: '987654321', baseRef: 'main', pullNumber: 12, headSha, artifactIds: [checkpointId],
    requirements: ['quiet_path'], tests: [{ command: 'fixture dusk-route marker inspection', outcome: 'passed', artifactId: checkpointId }],
    risks: ['Synthetic report; no verified provider evidence.'] };
  const independentCard = () => owner.expect('read independent lease state', 200, independentPath);
  // Wait on the actual server projection, leaving the blocker unanswered
  // throughout. No fake clock, SQL ageing or reassignment before stale submit.
  await until('independent lease expiry', 145000, async () => (await independentCard()).state === 'ready', 1000);
  const expired = await independentCard();
  const beforeStale = (await view()).watermark;
  check(expired.state === 'ready' && expired.activeAttemptId === null && expired.revision === independent.cardRevision,
    'expired card should project as ready without a new revision or replacement lease');
  await winner.client.expect('deny renewal of expired lease', 409, independentPath + '/heartbeat', leaseOf(independent), { code: 'stale_lease' });
  await winner.client.expect('deny valid evidence from expired lease before reassignment', 409, independentPath + '/submit',
    { ...leaseOf(independent), evidence }, { code: 'stale_lease' });
  check(isDeepStrictEqual(await independentCard(), expired) && (await view()).watermark === beforeStale,
    'stale renewal and submit must not change card state or append an event');
  t.diagnostic('A06: expired lease renewal and valid submission denied before reassignment; card and event watermark unchanged');
  await winner.client.expect('still deny resume after unanswered wait', 409, resumePath, await reservation(), { code: 'decision_pending' });
  await checkPi(2, 'after snooze expiry, reopen and unanswered lease-length wait');
  if (observePi) t.diagnostic('A06: two Pi controls reached SDK transport (one per API boot); zero other Pi invocations through the unanswered wait');

  const answerPath = `${api}/decisions/${decision.id}/answer`;
  const answer = { expectedRevision: reopened.revision, choiceId: 'matte', scope: 'attempt' };
  await reviewer.client.expect('deny reviewer answering owner decision', 403, answerPath, answer, { code: 'scope_required' });
  await owner.expect('deny implicit project-wide answer', 422, answerPath, { ...answer, scope: 'project' }, { code: 'scope_promotion_required' });
  const answerKey = randomUUID();
  const answered = await owner.expect('answer the parked decision', 201, answerPath, answer, { key: answerKey });
  const answerReplay = await owner.expect('retry the same answer', 201, answerPath, answer, { key: answerKey });
  check(answered.state === 'answered' && answered.revision === reopened.revision + 1 && isDeepStrictEqual(answerReplay, answered),
    'answer retry must return the original committed decision');
  await owner.expect('reject a second answer under a fresh key', 409, answerPath, answer, { code: 'revision_conflict' });
  const answerEvents = await replay(owner, eventsPath, beforeStale, (await view()).watermark);
  const decisionEvents = answerEvents.filter(e => e.type === 'decision.changed');
  check(decisionEvents.length === 1 && decisionEvents[0].subjectId === decision.id && decisionEvents[0].actorId === me.actorId &&
    decisionEvents[0].subjectRevision === answered.revision, 'one human answer must emit exactly one decision event');
  await loser.client.expect('deny other agent taking parked reservation', 403, resumePath, await reservation(), { code: 'forbidden' });

  const resumed = await winner.client.expect('resume the parked attempt', 201, resumePath, await reservation());
  check(resumed.id === attempt.id && resumed.cardId === cardId && /^\d+$/.test(resumed.fence) && /^\d+$/.test(attempt.fence) &&
    BigInt(resumed.fence) > BigInt(attempt.fence), 'resume must retain attempt ID and advance the fence');
  await winner.client.expect('deny renewal with pre-park fence', 409, cardPath + '/heartbeat', leaseOf(attempt, resumed.cardRevision), { code: 'stale_lease' });

  await winner.client.expect('deny submit with pre-park fence', 409, cardPath + '/submit', { ...leaseOf(attempt, resumed.cardRevision), evidence }, { code: 'stale_lease' });
  const submitted = await winner.client.expect('submit exact-head fixture evidence', 200, cardPath + '/submit', { ...leaseOf(resumed), evidence });
  check(submitted.state === 'review', 'fixture submission must require human review');
  await reviewer.client.expect('deny review projection before assignment', 403, workPath + '/review', undefined, { code: 'forbidden' });
  await owner.expect('deny assigning the submitter as a human reviewer', 404, workPath + '/assign-review', { reviewerId: winner.me.actorId }, { code: 'not_found' });
  await owner.expect('assign the distinct human reviewer', 200, workPath + '/assign-review', { reviewerId: reviewer.me.actorId });
  const projection = await reviewer.client.expect('read exact review target', 200, workPath + '/review');
  check(projection.cardId === cardId && projection.expectedRevision === submitted.revision && projection.headSha === headSha &&
    /^[a-f0-9]{64}$/.test(projection.evidenceDigest) && projection.evidence.artifactIds.includes(checkpointId) &&
    projection.evidence.repositoryId === evidence.repositoryId && projection.evidence.baseRef === evidence.baseRef &&
    projection.evidence.pullNumber === evidence.pullNumber, 'review target must bind submitted revision, head, artifact and fixture repository tuple');
  const review = { expectedRevision: projection.expectedRevision, headSha, evidenceDigest: projection.evidenceDigest, verdict: 'accept', findings: [] };
  await winner.client.expect('deny review by submitter', 403, cardPath + '/reviews', review, { code: 'scope_required' });
  await owner.expect('deny review by unassigned owner', 403, cardPath + '/reviews', review, { code: 'forbidden' });
  await reviewer.client.expect('deny approval of a different head', 409, cardPath + '/reviews', { ...review, headSha: '2'.repeat(40) }, { code: 'submission_mismatch' });
  const wrongDigest = (projection.evidenceDigest[0] === '0' ? '1' : '0') + projection.evidenceDigest.slice(1);
  await reviewer.client.expect('deny approval of a different evidence digest', 409, cardPath + '/reviews', { ...review, evidenceDigest: wrongDigest }, { code: 'submission_mismatch' });
  const reviewed = await reviewer.client.expect('accept exact-head review', 201, cardPath + '/reviews', review);
  check(reviewed.state === 'merge_eligible', 'repository fixture may become eligible but not integrated after board review');

  const merge = { repositoryId: evidence.repositoryId, pullNumber: evidence.pullNumber, targetRef: evidence.baseRef, headSha,
    verifiedBaseSha: '3'.repeat(40), evidenceDigest: projection.evidenceDigest, policyVersion: 1, method: 'squash',
    expiresAt: new Date(Date.now() + 5 * 60000).toISOString() };
  const beforeMerge = (await view()).watermark;
  await owner.expect('deny merge of unverified fixture tuple', 501, api + '/merge-intents', merge, { code: 'capability_unavailable' });
  check((await card()).state === 'merge_eligible' && (await view()).watermark === beforeMerge,
    'fallback merge denial must not integrate the card or emit an event');
  await release(2, 409, 'wave_blocked');
  const windowPath=api+'/windows';
  const limits={startsAt:new Date(Date.now()-1000).toISOString(),endsAt:new Date(Date.now()+300000).toISOString(),agentIds:[winner.me.actorId],batchIds:[batch.batchId],repositoryIds:[],maxClaims:1,mergeMode:'none',policyVersion:1};
  await owner.expect('no unregistered repository scope',403,windowPath,{...limits,repositoryIds:['31']});
  const grant=await owner.expect('open local bounded window',201,windowPath,limits);
  const remaining=await owner.expect('read expired independent reservation',200,independentPath);
  const claimBody={expectedRevision:remaining.revision},claimKey=randomUUID();
  await loser.client.expect('unlisted agent denied during window',403,independentPath+'/claim',claimBody);
  const counted=await winner.client.expect('count a fresh window claim',201,independentPath+'/claim',claimBody,{key:claimKey});
  check(isDeepStrictEqual(counted,await winner.client.expect('replay counted claim',201,independentPath+'/claim',claimBody,{key:claimKey})),'window replay changed lease');
  const reportPath=`${base}/windows/${grant.id}`;
  const report=await owner.expect('read window handover',200,reportPath+'/handover');
  check(report.claims.length===1&&report.claims[0].attemptId===counted.id,'handover must contain one counted attempt');
  await owner.expect('pause without canceling the in-flight attempt',200,`${windowPath}/${grant.id}/pause`,{expectedRevision:report.window.revision});
  await winner.client.expect('paused window denies new claims',403,independentPath+'/claim',claimBody,{code:'window_not_active'});

  const retirePath = `${base}/cards/${independentId}/retire`;
  const retirement = { expectedRevision: counted.cardRevision, reason: 'The approved specification changed.' };
  await owner.expect('keep the current-plan reservation', 409, retirePath, retirement, { code: 'plan_not_superseded' });
  const prior = await view();
  await owner.expect('revise the specification', 201, base + '/notes', {
    expectedRevision: prior.revision, title: 'Revised field scope', text: 'Document the updated planting boundary.',
  });
  const revised = (await view()).specification;
  await owner.expect('approve the revised specification', 201, `${api}/specifications/${revised.id}/approve`, {
    expectedRevision: revised.revision, snapshotDigest: revised.digest,
  });
  const nextManifest = await owner.expect('compile the revised plan', 201, base + '/plan', {});
  const nextPlan = (await owner.expect('find the revised plan', 200, api + '/plans')).items
    .find(plan => plan.manifest.planDigest === nextManifest.planDigest);
  check(nextPlan?.specificationDigest === revised.digest, 'expected a plan for the revised specification');
  const nextPath = `${api}/plans/${nextPlan.id}/batches/revised_wave_1/release`;
  const nextWave = { expectedRevision: nextPlan.revision, planDigest: nextManifest.planDigest, wave: 1 };
  await owner.expect('preserve the outstanding old reservation', 409, nextPath, nextWave, { code: 'prior_work_reserved' });
  await reviewer.client.expect('deny retirement by reviewer', 403, retirePath, retirement, { code: 'scope_required' });
  const beforeRetire = (await view()).watermark;
  const retireKey = randomUUID();
  const retired = await owner.expect('retire the superseded reservation', 200, retirePath, retirement, { key: retireKey });
  check(retired.state === 'canceled' && retired.activeAttemptId === null, 'retirement must release the slot without settling the card');
  const stable = await owner.expect('replay the retirement', 200, retirePath, retirement, { key: retireKey });
  check(isDeepStrictEqual(stable, retired), 'retirement must replay its original receipt');
  const retireEvents = await replay(owner, eventsPath, beforeRetire, (await view()).watermark);
  check(retireEvents.length === 1 && retireEvents[0].subjectId === independentId && retireEvents[0].type === 'card.changed',
    'retirement must publish exactly one committed event');
  await winner.client.expect('deny the retired lease', 409, independentPath + '/heartbeat', leaseOf(counted, retired.revision),
    { code: 'stale_lease' });
  await owner.expect('release the revised plan', 201, nextPath, nextWave);
}

test('shipped container: approved plan to parked recovery and exact-head fixture review', { timeout: 270000 }, async t => {
  const origin = process.env.RIZZFORGE_ORIGIN;
  const clients = fixtureClients(origin);
  const container = await fixtureContainer(origin);
  try {
    await journey(clients, container, t);
  } finally {
    const { stdout, stderr } = await docker(['logs', container], 'capture fixture logs privately');
    clients.assertNoSecrets(stdout + stderr);
  }
});
