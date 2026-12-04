import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, rmdir, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { authorizeConversation, mutateConversation, readConversation } from '../../apps/api/contributor/conversation.mjs';
import { hash, one, secret, transcript } from '../../apps/api/identity/common.mjs';
import { authenticate } from '../../apps/api/identity/session.mjs';
import { goResult, goText } from '../../apps/api/pi/go-client.mjs';
import { initChatTurns, startChatScheduler } from '../../apps/api/pi/chat-turns.mjs';
import { initPiJobs, piJobs } from '../../apps/api/pi/jobs.mjs';
import { initPiSettings, piSettings } from '../../apps/api/pi/settings.mjs';
import { initStore, runDomain, scope, transaction } from '../../apps/api/store.mjs';
import { frames } from '../../apps/planner/restricted-process/protocol.mjs';

const path = '/run/rizzforge-go/worker.sock';
const dir = '/run/rizzforge-go';
const reply = { type: 'go_result', text: 'A synthetic suggestion.', inputTokens: 120, outputTokens: 20, billingSource: 'go', allowance: 0.001 };
const askText = 'What would validate the paper model?';
const ask = { kind: 'ask', text: askText };
const timeout = async fn => {
  for (let i = 0; i < 120; i++) { const value = await fn(); if (value) return value; await sleep(25); }
  assert.fail('fixture condition did not arrive');
};

test('Go API independently bounds plain responses and accepts only an exact typed canvas suggestion', () => {
  assert.deepEqual(goResult(reply, askText), { text: reply.text, inputTokens: 120, outputTokens: 20, billingSource:'go', allowance:0.001 });
  assert.ok(goText('📝'.repeat(256)));
  assert.ok(!goText('📝'.repeat(257)));
  for (const result of [{ ...reply, inputTokens: 2049 }, { ...reply, outputTokens: 513 }, { ...reply, outputTokens: 0 }]) {
    assert.throws(() => goResult(result, askText), {code: 'budget_exceeded'});
  }
  for (const result of [{ ...reply, billingSource: 'balance' }, { ...reply, allowance: 0 }, { ...reply, text: 'a\u202Eb' },
    { ...reply, text: '📝'.repeat(513) }, { ...reply, credential: 'not-a-credential' }, { ...reply, canvasRequest: 'arrange map' }]) {
    assert.throws(() => goResult(result, askText), {code: 'invalid_output'});
  }
  assert.equal(goResult({ ...reply, canvasRequest: 'arrange map' }, 'arrange map').canvasRequest, 'arrange map');
});

const url = process.env.RF_GO_TURNS_TEST_DATABASE_URL;
test('disposable PostgreSQL and synthetic Unix peer: explicit Ask, workspace slot, durable permit and no late publish',
  { skip: !url, timeout: 30_000 }, async t => {
    await assert.rejects(stat(path), { code: 'ENOENT' }); // never replace a running socket
    const schema = `go_${randomUUID().replaceAll('-', '')}`;
    const account = new pg.Pool({ connectionString: url });
    const migrations = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
    const runtime = new pg.Pool({ connectionString: url, options: `-c search_path=${schema} -c role=rizzforge` });
    const sockets = new Set();
    const messages = [];
    let stop, server, madeDirectory;
    const env = { ...process.env };
    t.after(async () => {
      stop?.();
      for (const socket of sockets) socket.destroy();
      if (server?.listening) await new Promise(resolve => server.close(resolve));
      if (madeDirectory) await rmdir(dir).catch(() => {});
      await runtime.end();
      await migrations.end();
      await account.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await account.end();
      for (const key of ['RIZZFORGE_GO_GRANT_ID', 'RIZZFORGE_PI_WORKER', 'MIGRATION_DATABASE_URL']) {
        if (env[key] === undefined) delete process.env[key]; else process.env[key] = env[key];
      }
    });
    process.env.MIGRATION_DATABASE_URL = 'synthetic-migrations';
    process.env.RIZZFORGE_PI_WORKER = 'socket'; // live still uses only the distinct Go socket
    delete process.env.RIZZFORGE_GO_GRANT_ID;
    await account.query(`DO $$ BEGIN CREATE ROLE rizzforge NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    await account.query(`CREATE SCHEMA ${schema}; GRANT USAGE ON SCHEMA ${schema} TO rizzforge`);
    await migrations.query(await readFile(new URL('../../apps/api/identity/schema.sql', import.meta.url), 'utf8'));
    await migrations.query('GRANT SELECT,UPDATE ON identity_installation,identity_projects,identity_actors,identity_devices,identity_credentials TO rizzforge');
    await initStore(migrations);
    await initPiSettings(migrations);
    await initPiJobs(migrations);
    await initChatTurns(migrations);
    // Simulate the unnamed historical checks on either supported upgrade
    // path. CREATE TABLE / ADD COLUMN IF NOT EXISTS alone never replaces them.
    await migrations.query(`ALTER TABLE rf_pi_chat_turn DROP CONSTRAINT rf_pi_chat_go_binding_v2`);
    for (const model of ['kimi-k3','deepseek-v4.1-flash']) {
      await migrations.query(`ALTER TABLE rf_pi_chat_turn ADD CHECK (go_grant_id IS NULL OR
        (profile IS NOT NULL AND profile->>3='opencode-go' AND model_id='${model}'))`);
    }
    await initChatTurns(migrations);
    const checks = await migrations.query(`SELECT pg_get_constraintdef(oid) AS rule FROM pg_constraint
      WHERE conrelid='rf_pi_chat_turn'::regclass AND contype='c'`);
    assert.ok(checks.rows.every(r => !/kimi-k3|deepseek-v4/.test(r.rule)));
    await initChatTurns(migrations);
    const w = 'paper-workspace';
    const actors = { owner: ['first', secret()], peer: ['first', secret()], other: ['second', secret()] };
    await migrations.query(`INSERT INTO identity_workspaces VALUES($1,'Paper');`, [w]);
    await migrations.query(`INSERT INTO identity_projects VALUES('first',$1,'First'),('second',$1,'Second');`, [w]);
    for (const [id, [p, token]] of Object.entries(actors)) {
      await migrations.query(`INSERT INTO identity_actors VALUES($1,$2,$3,$1,'human',$4)`, [id, w, p, id === 'owner' ? 'owner' : 'contributor']);
      await migrations.query(`INSERT INTO identity_devices(id,workspace_id,actor_id,activated_at) VALUES($1,$2,$3,now())`, [id + '-device', w, id]);
      await migrations.query(`INSERT INTO identity_credentials VALUES($1,$2,$3,'human',now()+interval '1 hour')`, [hash(token), w, id + '-device']);
    }
    await migrations.query(`INSERT INTO identity_installation(fingerprint,owner_id) VALUES('fixture','owner')`);
    const scoped = (fn, p = 'first') => transaction(runtime, async client => {
      await scope({ client, actor: {workspaceId: w, projectId: p}, params: {} });
      return fn(client);
    });
    const request = (id, body, fn, options = {}) => transaction(runtime, async client => {
      const [projectId, token] = actors[id];
      const ctx = { client, method: body ? 'POST' : 'GET', params: {projectId}, path: options.op ?? '/conversation/action',
        op: options.op, body, requestId: randomUUID(), req: {headers: {cookie: `rizzforge_session=${token}`,
          'x-csrf-token': hash(transcript('rizzforge-local-csrf-v1', token)), 'idempotency-key': options.key ?? randomUUID()}} };
      ctx.actor = await authenticate(ctx);
      return runDomain(ctx, fn, options.conversation ? authorizeConversation : undefined);
    });
    const conv = (body, id = 'owner', key) => request(id, body, body ? mutateConversation : readConversation, { conversation: true, key });
    const settings = (op, body) => request('owner', body, piSettings, {op});
    const receipt = grant => scoped(c => one(c, 'SELECT * FROM rf_pi_go_allowance WHERE grant_id=$1', [grant]));
    const terminal = () => timeout(async () => { const c = await conv(); return c.turn?.state !== 'queued' && c; });
    const grant = id => process.env.RIZZFORGE_GO_GRANT_ID = id;
    const select = (mode, version, profileId, profileRevision) => settings('piSelect', {
      expectedRevision: version, mode, ...(profileId && {profileId, profileRevision}),
    });
    const submit = () => conv(ask);

    const saveGo = { expectedRevision: 1, providerId: 'opencode-go', modelId: 'kimi-k3' };
    await assert.rejects(settings('piSaveProfile', saveGo), {code:'pi_go_not_enabled'});
    grant('local-synthetic-setup');
    const saved = await settings('piSaveProfile', saveGo);
    const profile = saved.profiles[0];
    const active = await select('go', saved.revision, profile.id, profile.revision);
    delete process.env.RIZZFORGE_GO_GRANT_ID;
    await assert.rejects(submit(), {code: 'pi_go_grant_unavailable'});
    grant('local-synthetic-a');
    await assert.rejects(conv({kind: 'ask', text: 'é'.repeat(513)}), {code: 'pi_budget_exceeded'});
    await assert.rejects(request('owner', {expectedRevision: active.revision, selected: [], prompt: askText}, piJobs,
      {op: 'piCreateJob'}));
    assert.equal(await receipt('local-synthetic-a'), undefined);
    await conv({kind: 'post', text: askText});
    assert.equal((await conv()).turn, null);

    const key = randomUUID();
    const first = await conv(ask, 'owner', key);
    assert.equal(first.turn.modelId, 'kimi-k3');
    assert.deepEqual(await conv(ask, 'owner', key), first);
    const reserved = await receipt('local-synthetic-a');
    assert.deepEqual([reserved.phase, reserved.charged_input, reserved.charged_output], ['reserved', 2048, 512]);
    assert.deepEqual(reserved.source_ids, [first.messages.at(-1).id]);
    assert.equal((await runtime.query('SELECT * FROM rf_pi_go_allowance')).rowCount, 0);
    grant('local-synthetic-b');
    await assert.rejects(conv(ask, 'other'), { code: 'rate_limited' });
    await assert.rejects(conv({kind: 'cancel', turnId: first.turn.id}, 'peer'), {code: 'turn_cancel_forbidden'});
    await conv({kind: 'cancel', turnId: first.turn.id});
    assert.equal(await receipt('local-synthetic-a'), undefined);

    // There is no mock-provider path in the coordinator. This explicitly
    // installed synthetic peer on its separate IPC path never opens a network.
    madeDirectory = await mkdir(dir, { recursive: true });
    server = createServer(socket => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});
      const send = value => socket.write(`${JSON.stringify(value)}\n`);
      void (async () => {
        try {
          for await (const frame of frames(socket, 12 * 1024)) messages.push({ frame, socket, send });
        } catch {} // destroyed connection is expected on cancellation
      })();
    });
    server.listen(path);
    await once(server, 'listening');
    const invocation = (index, type = 'go_chat') => timeout(() => messages.filter(x => x.frame.type === type)[index]);
    const nonce = 'a'.repeat(32);
    const permit = peer => peer.send({type: 'before_turn', turn: 1, nonce});
    const result = peer => peer.socket.end(`${JSON.stringify(reply)}\n`);

    const second = await submit();
    stop = startChatScheduler(runtime);
    const wire = await invocation(0);
    assert.deepEqual(wire.frame, {type: 'go_chat', providerId: 'opencode-go', modelId: 'kimi-k3', text: askText,
      workspaceId: w, projectId: 'first', actorId: 'owner', turnId: second.turn.id, configRevision: active.revision,
      profileId: profile.id, profileRevision: profile.revision, grantId: 'local-synthetic-b'});
    assert.equal((await receipt('local-synthetic-b')).phase, 'reserved');
    permit(wire);
    assert.deepEqual((await invocation(0, 'permit')).frame, {type: 'permit', turn: 1, nonce});
    assert.equal((await receipt('local-synthetic-b')).phase, 'uncertain');
    result(wire);
    const completed = await terminal();
    assert.equal(completed.turn.state, 'completed');
    assert.equal(completed.messages.at(-1).authorName, 'Pi · OpenCode Go');
    assert.deepEqual(completed.messages.at(-1).sourceIds, [second.messages.at(-1).id]);
    const settled = await receipt('local-synthetic-b');
    assert.deepEqual([settled.phase, settled.charged_input, settled.charged_output], ['settled', 120, 20]);
    assert.equal(settled.billing_source, 'go'); assert.equal(Number(settled.used_allowance_usd), 0.001);
    assert.deepEqual([settled.profile_id, settled.profile_revision, settled.config_revision, settled.model_id],
      [profile.id, String(profile.revision), String(active.revision), 'kimi-k3']);
    // API deduplicates the submitted turn. Broker policy owns the number
    // of *new* turns admitted under this grant ID.
    assert.deepEqual(await conv(ask, 'owner', key), first);

    grant('local-synthetic-c');
    const third = await submit();
    const canceledPeer = await invocation(1);
    permit(canceledPeer);
    await invocation(1, 'permit');
    const closed = new Promise(resolve => canceledPeer.socket.once('close', resolve));
    assert.equal((await conv({kind: 'cancel', turnId: third.turn.id})).turn.state, 'canceled');
    result(canceledPeer); // outcome racing with the committed cancellation
    await closed;
    assert.equal((await terminal()).messages.filter(m => m.kind === 'pi').length, 1);
    const uncertain = await receipt('local-synthetic-c');
    assert.deepEqual([uncertain.phase, uncertain.charged_input, uncertain.charged_output], ['uncertain', 2048, 512]);
    await assert.rejects(submit(), { code: 'rate_limited' });
    grant('local-synthetic-d');
    await assert.rejects(conv(ask, 'other'), { code: 'rate_limited' });
    await scoped(c => c.query(`UPDATE rf_pi_go_allowance SET busy_until=clock_timestamp()-interval '1 second' WHERE phase='uncertain'`));

    await submit();
    const restartedPeer = await invocation(2);
    permit(restartedPeer);
    await invocation(2, 'permit');
    stop();
    stop = startChatScheduler(runtime);
    assert.equal((await terminal()).turn.reason, 'worker_restarted');
    assert.equal(messages.filter(m => m.frame.type === 'go_chat').length, 3);
    assert.equal((await receipt('local-synthetic-d')).phase, 'uncertain');
    await scoped(c => c.query(`UPDATE rf_pi_go_allowance SET busy_until=clock_timestamp()-interval '1 second' WHERE phase='uncertain'`));

    grant('local-synthetic-e');
    await submit();
    const changedPeer = await invocation(3);
    await select('disabled', active.revision);
    permit(changedPeer);
    assert.equal((await terminal()).turn.reason, 'pi_config_changed');
    assert.equal(messages.filter(m => m.frame.type === 'permit').length, 3);
    assert.equal(await receipt('local-synthetic-e'), undefined);
    assert.equal((await conv()).messages.filter(m => m.kind === 'pi').length, 1);
    assert.equal(await scoped(c => one(c, 'SELECT * FROM rf_pi_test_wallet')), undefined);

    const reactivated = await select('go', active.revision + 1, profile.id, profile.revision);
    grant('local-synthetic-f');
    await conv(ask, 'peer');
    const revokedPeer = await invocation(4);
    permit(revokedPeer);
    await invocation(3, 'permit');
    await migrations.query(`UPDATE identity_credentials SET expires_at=clock_timestamp() WHERE token_hash=$1`, [hash(actors.peer[1])]);
    result(revokedPeer);
    assert.equal((await terminal()).turn.reason, 'authority_changed');
    assert.equal((await receipt('local-synthetic-f')).phase, 'uncertain');
    assert.equal((await conv()).messages.filter(m => m.kind === 'pi').length, 1);
    await scoped(c => c.query(`UPDATE rf_pi_go_allowance SET busy_until=clock_timestamp()-interval '1 second' WHERE phase='uncertain'`));

    await new Promise(resolve => server.close(resolve));
    grant('local-synthetic-g');
    await submit();
    assert.equal((await terminal()).turn.reason, 'go_unavailable');
    assert.equal(await receipt('local-synthetic-g'), undefined);
    assert.equal((await conv()).messages.filter(m => m.kind === 'pi').length, 1);
    assert.equal(reactivated.mode, 'go');
  });
