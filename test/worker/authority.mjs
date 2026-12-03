import assert from 'node:assert/strict';
import { generateKeyPairSync,randomUUID,sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { schemas } from '../../packages/contracts/index.mjs';
import { board } from '../../apps/api/board/index.mjs';
import { mergeEvidenceDigest } from '../../apps/api/github/broker.mjs';
import { digest, initStore, transaction } from '../../apps/api/store.mjs';
import { migrateAuthority, workerHooks } from '../../apps/workers/github/authority.mjs';
import { createWorker } from '../../apps/workers/github/worker.mjs';
import { windowHttp } from '../../apps/api/windows/http.mjs';
import {consentBytes} from '../../apps/workers/github/consent.mjs';
import { fixture, HEAD, MERGED } from '../github/fixture.mjs';

// Run only in the disposable PostgreSQL database provisioned by test/sync/run.sh.
const connectionString = process.env.SYNC_TEST_DATABASE_URL;
assert.ok(connectionString, 'SYNC_TEST_DATABASE_URL is required');
const schema = `worker_test_${randomUUID().replaceAll('-', '')}`;
const admin = new pg.Pool({ connectionString });
const newPool = () => new pg.Pool({ connectionString, options: `-c search_path=${schema}` });
const pool = newPool();
const identitySQL = await readFile(new URL('../../apps/api/identity/schema.sql', import.meta.url), 'utf8');
const compilerInput = JSON.parse(await readFile(new URL('../../contracts/examples/compiler-input.json', import.meta.url), 'utf8'));
const api = JSON.parse(await readFile(new URL('../../contracts/openapi.json', import.meta.url), 'utf8'));
const scopes = Object.values(api.paths).flatMap(Object.values).map(op => op['x-required-scope']).filter(Boolean);
const json = JSON.stringify;

async function scoped(db, { workspaceId, projectId }, fn) {
  return transaction(db, async c => {
    await c.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)", [workspaceId, projectId]);
    return fn(c, [workspaceId, projectId]);
  });
}

async function provision(name) {
  const f = fixture(); // Production GitHub adapter over in-process fake HTTP; no network sender.
  const workspaceId = `ws-${name}`, projectId = `proj-${name}`;
  const actor = (role, actorType = 'human') => ({ workspaceId, projectId, role, actorType, scopes,
    actorId: `${role}-${name}`, deviceId: `${role}-device-${name}` });
  const director = actor('director'), reviewer = actor('reviewer'), submitter = actor('implementer', 'agent');
  const ref = { workspaceId, projectId, stamp: 'private-approval' };
  const input = { ...compilerInput, projectId, packages: compilerInput.packages.slice(0, 1) };
  const report = { id: 'report', workspaceId, projectId, type: 'evidence', revision: 1, content: { text: 'Synthetic passing test' } };
  const state = { approvedDigest: input.specificationDigest, artifacts: { report } };
  const call = (op, auth, params, body) => board({ op, actor: auth, params: { projectId, ...params }, body, state, now: Date.now(), emit() {} });
  const { planDigest } = call('compilePlan', director, {}, input);
  const [plan] = call('listPlans', director).items;
  const { cardIds: [cardId] } = call('releaseBatch', director, { planId: plan.id, batchId: 'batch' },
    { planDigest, expectedRevision: plan.revision, wave: 1 });
  const card = { cardId };
  const attempt = call('claimCard', submitter, card, { expectedRevision: 1 });
  const { repositoryId, pullNumber, targetRef, policyVersion } = f.target;
  const evidence = { repositoryId, pullNumber, baseRef: targetRef, headSha: HEAD, artifactIds: ['report'], requirements: ['REQ-1'],
    tests: [{ command: 'fixture test', outcome: 'passed', artifactId: 'report' }], risks: [] };
  const submitted = call('submitCard', submitter, card, { expectedRevision: attempt.cardRevision, attemptId: attempt.id, fence: attempt.fence, evidence });
  const storedCard = state.board.cards[cardId], submission = storedCard.submissions.at(-1);
  state.reviewAssignments = { [cardId]: [reviewer.actorId] };
  assert.equal(call('reviewCard', reviewer, card, { expectedRevision: submitted.revision, headSha: HEAD,
    evidenceDigest: submission.evidenceDigest, verdict: 'accept', findings: [] }).state, 'merge_eligible');
  assert.equal(storedCard.reviews.at(-1).deviceId,reviewer.deviceId);

  // Repository windows are not publicly provisionable. Bind one synthetic
  // historical claim to the real board submission for read-side coverage.
  const windowId = 'window_fixture';
  const window = { id: windowId, authorizerId: director.actorId, revision: 2, policyVersion: 1,
    mode: 'implementation-only', status: 'paused', planDigest, packages: [{packageId: storedCard.view.packageId, repositoryId}],
    agentIds: [submitter.actorId], repositoryIds: [repositoryId], startsAt: Date.now()-60_000, expiresAt: Date.now()+60_000,
    maxClaims: 1, maxParallel: 1, claims: [{ cardId, cardRevision: attempt.cardRevision, actorId: submitter.actorId,
      attemptId: attempt.id, fence: attempt.fence, at: submission.at-1 }] };
  state.windows = {currentId: windowId, byId: { [windowId]: window }};

  const { requiredChecks } = f.s.gate;
  const rules={repositoryId,targetRef,strictChecks:true,noBypass:true,requiredIndependentReview:true,targetPinned:true,
    queueRequired:false,immutableBaseRequired:false,...f.s.gate.writer}; // Separate private host-policy record.
  f.s.maps.poll = { ...f.s.maps.poll, workspaceId, projectId };
  f.s.maps.merge = { ...f.s.maps.merge, workspaceId, projectId };
  // Adapter mappingFor projects exactly these fields for beforeSend, not the lookup scope or active bit.
  const { active, workspaceId: w, projectId: p, principalId, ...writer } = f.s.maps.merge;
  const target = { ...f.target, expiresAt: new Date(Date.now() + 600_000).toISOString() };
  target.evidenceDigest = mergeEvidenceDigest(target, { id: cardId, revision: submission.revision,
    submitterId: submitter.actorId, reviewerId: reviewer.actorId, artifactDigest: submission.evidenceDigest }, requiredChecks);
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const signature=sign(null,consentBytes({...ref,approverId:director.actorId,deviceId:director.deviceId,cardId,
    reviewerDevice:reviewer.deviceId,reviewerProvider:f.s.gate.review.reviewerProviderId,worker:principalId,writer,target}),privateKey).toString('base64url');

  await scoped(pool, ref, async (c, key) => {
    await c.query('INSERT INTO identity_workspaces(id,name) VALUES ($1,$1)', [workspaceId]);
    await c.query('INSERT INTO identity_projects(workspace_id,id,name) VALUES ($1,$2,$2)', key);
    for (const who of [director, reviewer, submitter]) {
      await c.query(`INSERT INTO identity_actors(workspace_id,project_id,id,display_name,actor_type,role)
        VALUES ($1,$2,$3,$3,$4,$5)`, [...key, who.actorId, who.actorType, who.role]);
      await c.query(`INSERT INTO identity_devices(workspace_id,id,actor_id,activated_at,application_key)
        VALUES ($1,$2,$3,clock_timestamp(),$4)`, [workspaceId, who.deviceId, who.actorId,who===director?publicKey.export({format:'der',type:'spki'}).toString('base64url'):null]);
    }
    await c.query('INSERT INTO rf_project(w,p,value) VALUES ($1,$2,$3)', [...key, state]);
    await c.query(`INSERT INTO rf_merge_policy(w,p,repo,ref,version,worker,writer,checks,rules,expires_at,enabled)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true)`, [...key, repositoryId, targetRef, policyVersion,
      principalId, writer, json(requiredChecks), rules, target.expiresAt]);
    await c.query(`INSERT INTO rf_merge_approval(w,p,stamp,target,card,approver,device,reviewer_device,reviewer_provider,device_signature)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [...key, ref.stamp, target, cardId, director.actorId,
      director.deviceId, reviewer.deviceId, f.s.gate.review.reviewerProviderId,signature]);
  });
  const revoke = () => scoped(pool, ref, (c, key) => c.query(`UPDATE rf_merge_approval SET revoked_at=clock_timestamp()
    WHERE w=$1 AND p=$2 AND stamp=$3`, [...key, ref.stamp]));
  const handover = () => scoped(pool, ref, async (client,key) => {
    const {value:state,seq:watermark} = (await client.query('SELECT value,seq FROM rf_project WHERE w=$1 AND p=$2 FOR SHARE',key)).rows[0];
    return windowHttp({client, actor:director, op:'windowHandover', params:{projectId,windowId}, state, watermark, now:Date.now()});
  });
  return { ...ref, ref, providerFixture: f, target, director, reviewer, cardId, revoke, handover,
    worker: createWorker(pool, f.provider) };
}

async function snapshot(ref) {
  return scoped(pool, ref, async (c, key) => {
    const { seq } = (await c.query('SELECT seq FROM rf_project WHERE w=$1 AND p=$2', key)).rows[0];
    const events = (await c.query('SELECT seq,value FROM rf_event WHERE w=$1 AND p=$2 ORDER BY seq', key)).rows;
    const intents = (await c.query('SELECT id,state,revision,send_at,writer FROM rf_merge_intent WHERE w=$1 AND p=$2', key)).rows;
    return { seq, events, intents };
  });
}

async function transitions(ref, intent, revisions) {
  const { seq, events, intents } = await snapshot(ref);
  assert.equal(seq, String(revisions.length));
  assert.deepEqual(events.map(e => e.value.subjectRevision), revisions);
  assert.deepEqual(events.map(e => e.seq), revisions.map(String));
  assert.equal(new Set(events.map(e => e.value.eventId)).size, revisions.length);
  for (const { seq, value } of events) {
    assert.ok(schemas.ProjectEvent(value));
    const { type, workspaceId, projectId, subjectId, correlationId, sequence, actorId } = value;
    assert.deepEqual({ type, workspaceId, projectId, subjectId, correlationId, sequence, actorId },
      { type: 'merge.changed', workspaceId: ref.workspaceId, projectId: ref.projectId,
        subjectId: intent.id, correlationId: intent.id, sequence: seq, actorId: null });
  }
  if (!revisions.length) assert.deepEqual(intents, []);
  else assert.equal(intents.length, 1);
  return intents[0];
}

// Interpose a scheduling callback, not an authorization or store stub. All SQL and commits still
// go to PostgreSQL. The two production SQL boundaries are asserted to be hit by the cases using them.
const schedule = (pattern, pause) => ({
  async connect() {
    const c = await pool.connect();
    return {
      release: () => c.release(),
      async query(text, values) {
        if (pattern.test(text)) await pause(c);
        return c.query(text, values);
      },
    };
  },
});
const beforeMarkerLock = /^SELECT .*FROM rf_merge_intent .* FOR UPDATE$/;
const beforeMarkerWrite = /^UPDATE rf_merge_intent SET send_at=/;

async function revokeBeforeSend(name, mutate) {
  const f = await provision(name);
  const intent = await f.worker.register(f.ref);
  const gate = await workerHooks(pool).loadGate({ intent });
  assert.equal(gate.review.reviewerId, f.reviewer.actorId);
  assert.deepEqual(gate.target, f.target);
  let hit = false;
  const db = schedule(beforeMarkerLock, async () => {
    if (hit) return; // finish takes the same intent-row lock.
    hit = true;
    await mutate(f);
  });
  const invalidated = await createWorker(db, f.providerFixture.provider).dispatch(intent);
  assert.equal(hit, true);
  assert.equal(invalidated.state, 'invalidated');
  assert.equal(invalidated.outcome.reason, 'dispatch_denied');
  assert.deepEqual(f.providerFixture.mergeCalls(), []);
  const row = await transitions(f, intent, [1, 2, 3]);
  assert.equal(row.send_at, null);
  assert.equal(row.writer, null);
  console.log(`ok - ${name}: revocation before send marker denies the provider write`);
}

async function rollbackAndDirectSuccess() {
  const f = await provision('rollback');
  // Fail at COMMIT, after publishLocked has incremented the watermark and inserted the event.
  await pool.query(`CREATE FUNCTION reject_transition() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic transition commit failure'; END $$;
    CREATE CONSTRAINT TRIGGER reject_transition AFTER INSERT ON rf_event
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_transition()`);
  await assert.rejects(f.worker.register(f.ref), /synthetic transition commit failure/);
  await transitions(f, null, []);
  await pool.query('DROP TRIGGER reject_transition ON rf_event');
  const intent = await f.worker.register(f.ref);
  assert.deepEqual(intent.target, f.target);
  assert.equal(await f.worker.dispatch({ ...intent, projectId: 'wrong-project' }), null);
  assert.equal(await f.worker.dispatch({ ...intent, workspaceId: 'wrong-workspace' }), null);
  const settled = (await Promise.all([f.worker.dispatch(intent), f.worker.dispatch(intent)])).filter(Boolean);
  assert.equal(settled.length, 1);
  assert.equal(settled[0].state, 'merged');
  assert.equal(settled[0].outcome.source, 'direct_response');
  assert.equal(settled[0].outcome.mergeSha, MERGED);
  const report = await f.handover();
  assert.equal(report.window.watermark, '3');
  assert.deepEqual(report.external.actions, [{id:intent.id, cardId:f.cardId, repositoryId:f.target.repositoryId, state:'merged', mergeSha:MERGED}]);
  assert.deepEqual(report.inFlight, []);
  assert.deepEqual(report.integrated, []);
  assert.deepEqual(f.providerFixture.mergeCalls().map(call => call.body), [{ sha: HEAD, merge_method: 'squash' }]);
  assert.ok((await transitions(f, intent, [1, 2, 3])).send_at instanceof Date);
  // A terminal result did not rearm this one-use stamp.
  await assert.rejects(f.worker.register(f.ref), { code: 'target_unavailable' });
  await transitions(f, intent, [1, 2, 3]);
  console.log('ok - rollback leaves no intent, event or watermark; one successful CAS and one event per transition');
}

async function sendWinsAndRestart() {
  const f = await provision('inflight');
  const rival = await provision('rival'); // Same provider PR, distinct project and approval stamp scope.
  const intent = await f.worker.register(f.ref);
  const marker = Promise.withResolvers(), continueMarker = Promise.withResolvers();
  const request = Promise.withResolvers(), respond = Promise.withResolvers();
  const db = schedule(beforeMarkerWrite, async c => {
    marker.resolve(c.processID);
    await continueMarker.promise;
  });
  f.providerFixture.s.hooks.send = async () => {
    request.resolve();
    await respond.promise;
  };
  const running = createWorker(db, f.providerFixture.provider).dispatch(intent);
  const reached = signal => Promise.race([signal.promise, running.then(() => assert.fail('dispatch ended before synchronization point'))]);
  let revoke, restartedPool;
  try {
    const senderPid = await reached(marker);
    const revoker = Promise.withResolvers();
    revoke = scoped(pool, f.ref, async (c, key) => {
      revoker.resolve(c.processID);
      const result = await c.query(`UPDATE rf_merge_approval SET revoked_at=clock_timestamp()
        WHERE w=$1 AND p=$2 AND stamp=$3`, [...key, f.stamp]);
      assert.equal(result.rowCount, 1);
    });
    const revokerPid = await Promise.race([revoker.promise, revoke.then(() => assert.fail('revoker did not start'))]);
    const deadline = Date.now() + 2_000;
    while (!(await pool.query('SELECT $1::integer = ANY(pg_blocking_pids($2)) AS blocked', [senderPid, revokerPid])).rows[0].blocked) {
      assert.ok(Date.now() < deadline, 'revoker was not blocked by the send transaction');
      await sleep(10);
    }
    continueMarker.resolve();
    await revoke;
    await reached(request);
    const marked = await transitions(f, intent, [1, 2]);
    assert.equal(marked.state, 'dispatching');
    assert.ok(marked.send_at instanceof Date);
    assert.deepEqual(marked.writer, { actorId: '32', appId: '12', installationId: '22',purpose:'merge',revision:'map-1',attribution:'dedicated',repositoryId:f.target.repositoryId });
    assert.equal(await workerHooks(pool).loadGate({ intent }), null);
    await assert.rejects(rival.worker.register(rival.ref), { code: 'target_unavailable' });
    await transitions(rival, null, []);

    restartedPool = newPool();
    const restarted = createWorker(restartedPool, f.providerFixture.provider);
    assert.equal(await restarted.fence(intent), null); // Stale preclaim revision cannot fence current work.
    assert.deepEqual(await restarted.recover(f.ref),[]); // Do not fence a recently claimed attempt.
    await scoped(pool,f.ref,(c,key)=>c.query("UPDATE rf_merge_intent SET claimed_at=clock_timestamp()-interval '3 minutes' WHERE w=$1 AND p=$2 AND id=$3",[...key,intent.id]));
    assert.deepEqual(await restarted.recover(rival.ref),[]);
    const [recovered]=await restarted.recover(f.ref);
    assert.deepEqual(recovered,{id:intent.id,state:'reconciling',revision:3});
    assert.deepEqual(await restarted.recover(f.ref),[]);
    const fenced = {...intent,...recovered};
    assert.equal(fenced.state, 'reconciling');
    assert.equal(await restarted.reconcile(fenced), null); // Request outcome not yet known.
    assert.equal(await restarted.dispatch(fenced), null);
    await assert.rejects(rival.worker.register(rival.ref), { code: 'target_unavailable' });
    await transitions(f, intent, [1, 2, 3]);

    respond.resolve();
    assert.equal(await running, null); // Late success cannot overwrite the fence.
    await transitions(f, intent, [1, 2, 3]);
    const observed = await restarted.reconcile(fenced);
    assert.equal(observed.state, 'reconciling');
    assert.equal(observed.outcome.reason, 'observed_unattributed_merge');
    assert.deepEqual(observed.outcome.observation, { mergeSha: MERGED, mergedBy: '32', matchesDisplayedTarget: true });
    assert.equal((await restarted.reconcile(observed)).revision, observed.revision);
    assert.equal(await restarted.dispatch(observed), null);
    await assert.rejects(rival.worker.register(rival.ref), { code: 'target_unavailable' });
    await transitions(f, intent, [1, 2, 3, 4]);
    const report = await f.handover();
    assert.equal(report.window.watermark, '4');
    assert.deepEqual(report.inFlight, [{id:intent.id, cardId:f.cardId, repositoryId:f.target.repositoryId, state:'reconciling'}]);
    assert.deepEqual(report.external.actions, report.inFlight);
    assert.deepEqual((await rival.handover()).external.actions, []);
    await transitions(rival, null, []);
    assert.equal(f.providerFixture.mergeCalls().length, 1);
    assert.deepEqual(rival.providerFixture.mergeCalls(), []);
    console.log('ok - send marker wins its lock race; restart fences late success and retains the PR reservation');
  } finally {
    continueMarker.resolve();
    respond.resolve();
    await Promise.allSettled([running, revoke]);
    await restartedPool?.end();
  }
}

const updateOne = async (f, text, bind) => scoped(pool, f.ref, async (c, key) => {
  const result = await c.query(text, bind(f, key));
  assert.equal(result.rowCount, 1);
});
const revokeDevice = side => f => updateOne(f, `UPDATE identity_devices SET revoked_at=clock_timestamp()
  WHERE workspace_id=$1 AND id=$2`, () => [f.workspaceId, f[side].deviceId]);

let created = false;
try {
  const { rolsuper, rolbypassrls } = (await admin.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];
  assert.equal(rolsuper || rolbypassrls, false, 'use a disposable non-bypass DB role');
  await admin.query(`CREATE SCHEMA ${schema}`);
  created = true;
  await pool.query(identitySQL);
  await initStore(pool);
  await migrateAuthority(pool);
  await rollbackAndDirectSuccess();
  await revokeBeforeSend('approval', f => f.revoke());
  await revokeBeforeSend('approver-device', revokeDevice('director'));
  await revokeBeforeSend('reviewer-device', revokeDevice('reviewer'));
  await revokeBeforeSend('reviewer-binding', f => updateOne(f, `UPDATE rf_project SET value=jsonb_set(value,ARRAY['board','cards',$3,'reviews','0','deviceId'],to_jsonb('different-device'::text)) WHERE w=$1 AND p=$2`,(_,key)=>[...key,f.cardId]));
  await revokeBeforeSend('provider-account', f => updateOne(f, `UPDATE rf_merge_approval SET reviewer_provider='999' WHERE w=$1 AND p=$2 AND stamp=$3`,(_,key)=>[...key,f.stamp]));
  await revokeBeforeSend('unsigned', f => updateOne(f, `UPDATE rf_merge_approval SET device_signature=NULL WHERE w=$1 AND p=$2 AND stamp=$3`,(_,key)=>[...key,f.stamp]));
  await revokeBeforeSend('role', f => updateOne(f, `UPDATE identity_actors SET role='observer'
    WHERE workspace_id=$1 AND project_id=$2 AND id=$3`, (_, key) => [...key, f.director.actorId]));
  await revokeBeforeSend('member', f => updateOne(f, `UPDATE identity_actors SET revoked_at=clock_timestamp()
    WHERE workspace_id=$1 AND project_id=$2 AND id=$3`, (_, key) => [...key, f.reviewer.actorId]));
  await revokeBeforeSend('assignment', f => updateOne(f, `UPDATE rf_project SET value=value #- ARRAY['reviewAssignments',$3]
    WHERE w=$1 AND p=$2`, (_, key) => [...key, f.cardId]));
  await revokeBeforeSend('evidence', f => updateOne(f, `UPDATE rf_project SET value=jsonb_set(value,'{artifacts,report,content,text}',to_jsonb('changed'::text))
    WHERE w=$1 AND p=$2`, (_, key) => key));
  await revokeBeforeSend('target-policy', f => updateOne(f, `UPDATE rf_merge_policy SET enabled=false
    WHERE w=$1 AND p=$2 AND repo=$3 AND ref=$4`, (_, key) => [...key, f.target.repositoryId, f.target.targetRef]));
  await revokeBeforeSend('writer-mapping', f => updateOne(f, `UPDATE rf_merge_policy SET writer=jsonb_set(writer,'{revision}',to_jsonb('map-2'::text))
    WHERE w=$1 AND p=$2 AND repo=$3 AND ref=$4`, (_, key) => [...key, f.target.repositoryId, f.target.targetRef]));
  // Revocation *without* a separate operator fence must still quarantine a
  // late direct success when finish reacquires the approval lock.
  const late=await provision('late-unfenced');
  const lateIntent=await late.worker.register(late.ref);
  late.providerFixture.s.hooks.send=late.revoke;
  const lateResult=await late.worker.dispatch(lateIntent);
  assert.equal(lateResult.state,'reconciling');
  assert.equal(lateResult.outcome.reason,'authority_changed_after_marker');
  assert.equal(late.providerFixture.mergeCalls().length,1);
  assert.equal(await late.worker.dispatch(lateResult),null);
  await transitions(late,lateIntent,[1,2,3]);
  // Leave that reservation intact; the next independent test needs a different DB target.
  await scoped(pool,late.ref,(c,key)=>c.query('DELETE FROM rf_merge_intent WHERE w=$1 AND p=$2',key)); // disposable test teardown
  await sendWinsAndRestart();
} finally {
  await pool.end();
  try { if (created) await admin.query(`DROP SCHEMA ${schema} CASCADE`); }
  finally { await admin.end(); }
}
