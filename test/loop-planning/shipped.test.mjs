import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { fixtureClients, check } from '../e2e/device-helper.mjs';

const { RF_PLAN_NAME: name, RF_PLAN_ORIGIN: origin } = process.env;
const poll = async fn => {
  for (let i = 0; i < 160; i++) {
    const value = await fn();
    if (value) return value;
    await sleep(50);
  }
  assert.fail('fixture condition not reached');
};

test('shipped API + Go worker + real broker policy, offline synthetic upstream: stage, review, apply, stale and canceled',
  { skip: !name, timeout: 95_000 }, async () => {
    check(/^rizzforge-plan-fixture-[a-f0-9-]{36}$/.test(name || ''), 'dedicated fixture required');
    const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 20_000 });
    assert.equal(docker('inspect', '-f', '{{.HostConfig.NetworkMode}}', `${name}-broker`).trim(), 'none');
    assert.equal(docker('inspect', '-f', '{{.HostConfig.NetworkMode}}', `${name}-worker`).trim(), 'none');
    const clients = fixtureClients(origin);
    const token = clients.remember(docker('exec', name, 'cat', '/data/setup-token').trim());
    const setup = await clients.anonymous.send('setup', '/internal/setup', {
      setupSecret: token, displayName: 'Synthetic owner', projectName: 'Garden',
    });
    assert.equal(setup.status, 201);
    const owner = clients.human(setup), { projectId, workspaceId, actorId } = setup.body.actor;
    const base = `/internal/projects/${projectId}`, pi = `${base}/pi`, conv = `${base}/conversation`;
    const post = (label, path, body, status = 200, code) => owner.expect(label, status, path, body, { code });
    const view = () => owner.expect('view Studio', 200, `${base}/view`);
    const action = (label, body, status = 200, code) => post(label, `${conv}/action`, body, status, code);
    const status = () => owner.expect('conversation', 200, conv);
    const terminal = () => poll(async () => { const c = await status(); return c.turn?.state !== 'queued' && c; });
    const src = { kind: 'plan', requirement: { id: 'quiet_path', revision: 1 }, acceptance: [{ id: 'field_check', revision: 1 }] };
    const resultText = 'Provide an unlit route whose markers are visible to first-time visitors.';
    const write = (file, text) => execFileSync('docker', ['exec', '-i', `${name}-broker`, 'sh', '-c',
      'umask 077; cat >"/test-control/$1.tmp"; mv "/test-control/$1.tmp" "/test-control/$1"', 'write', file],
    { input: text, timeout: 5000 });
    const waitCall = n => poll(async () => {
      const text = docker('exec', `${name}-broker`, 'sh', '-c', 'if test -f "$1"; then cat "$1"; fi', 'read', `/test-control/call-${n}`);
      if (text) return JSON.parse(text);
    });
    const countProposals = async n => assert.equal((await view()).proposals.length, n);
    const edit = async (artifactId, text) => {
      const v = await view(), a = v.artifacts.find(a => a.id === artifactId);
      return post('revise artifact', `${base}/graph`, { action: 'updateArtifact', artifactId, expectedRevision: v.revision, title: a.title, text }, 201);
    };
    const apply = (p, status, code) => post('explicit apply', `/api/v1/projects/${projectId}/proposals/${p.id}/apply`,
      { expectedRevision: p.revision, baseRevisions: p.baseRevisions }, status, code);

    await post('seed project', `${base}/sample`, {}, 201);
    const baseline = await view();
    const approved = await post('approve baseline', `/api/v1/projects/${projectId}/specifications/brief/approve`, {
      expectedRevision: baseline.specification.revision, snapshotDigest: baseline.specification.digest,
    }, 201);
    const exported = () => owner.expect('read immutable snapshot', 200, `${base}/snapshots/${approved.digest}`);
    const snapshot = await exported();
    await action('demo never falls back', src, 409, 'pi_go_required');
    assert.equal((await status()).turn, null);
    const saved = await post('save Go profile', `${pi}/profiles`, { expectedRevision: 1, providerId: 'opencode-go', modelId: 'deepseek-v4.1-flash' });
    const profile = saved.profiles[0];
    const selectGo = expectedRevision => post('activate Go', `${pi}/selection`, { expectedRevision, mode: 'go', profileId: profile.id, profileRevision: profile.revision });
    const disabled = expectedRevision => post('disable Go', `${pi}/selection`, { expectedRevision, mode: 'disabled' });
    const bind = config => {
      const grantId = `synthetic-${config.revision}`;
      write('binding.json', JSON.stringify({grantId,workspaceId,projectId,actorId,profileId:profile.id,
        profileRevision:profile.revision,configRevision:config.revision}));
      docker('run','--rm','--network','none','--user','0:0','--entrypoint','sh','-v',`${name}-selector:/selector`,process.env.RF_PLAN_IMAGE,
        '-ceu','printf "%s\\n" "$1" >/selector/next; chmod 444 /selector/next; mv /selector/next /selector/current','publish',grantId);
    };
    const config = await selectGo(saved.revision);
    await bind(config);
    await action('stale source cannot queue', { ...src, requirement: { ...src.requirement, revision: 2 } }, 409, 'stale_revision');
    await action('raw source text cannot be submitted', { ...src, text: 'raw prompt' }, 422, 'invalid_fields');
    const replayKey = randomUUID();
    const send = label => owner.expect(label, 200, `${conv}/action`, src, { key: replayKey });
    const queued = await send('explicit plan');
    assert.equal(queued.turn.kind, 'plan');
    assert.equal(queued.turn.proposalId, null);
    assert.deepEqual(await send('idempotent retry'), queued);
    const call = await waitCall(1);
    assert.equal(call.hasTools, false);
    assert.match(call.text, /preserve night vision/);
    assert.match(call.text, /find every marker/);
    assert.doesNotMatch(call.text, /pollinator beds|garden after dusk/i);
    await countProposals(0);
    await write('answer-1', resultText);
    const complete = await terminal();
    assert.equal(complete.turn.state, 'completed');
    assert.equal(complete.messages.at(-1).text, resultText);
    assert.deepEqual(complete.messages.at(-1).sourceIds, ['quiet_path', 'field_check']);
    const staged = await view();
    assert.deepEqual(staged.artifacts, baseline.artifacts);
    assert.equal(staged.specification.digest, approved.digest);
    assert.equal(staged.specification.state, 'approved');
    const proposal = staged.proposals.find(p => p.id === complete.turn.proposalId);
    assert.equal(proposal.state, 'open');
    assert.equal(proposal.changes[0].provenance.mode, 'go');
    assert.deepEqual(proposal.changes[0].value, { statement: resultText, acceptanceIds: ['field_check'] });
    assert.equal((await apply(proposal, 201)).state, 'accepted');
    const applied = await view();
    assert.equal(applied.artifacts.find(a => a.id === src.requirement.id).content.text, resultText);
    assert.equal(applied.specification.state, 'draft');
    assert.deepEqual(await exported(), snapshot);

    const src2 = { ...src, requirement: { ...src.requirement, revision: 2 } };
    await action('request another plan', src2);
    await waitCall(2);
    await edit('field_check', 'A visitor finds every marker with no map.');
    await write('answer-2', resultText);
    const staleSource = await terminal();
    assert.equal(staleSource.turn.reason, 'stale_revision');
    assert.equal(staleSource.turn.proposalId, null);
    await countProposals(1);

    // The inherited uncertain-charge busy window may still hold the slot.
    const expireBusy = () => docker('exec', '-e', `PGOPTIONS=-c rf.workspace=${workspaceId} -c rf.project=${projectId}`, name,
      'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', '-h', '/run/rizzforge-pg', '-U', 'rizzforge_admin', '-d', 'rizzforge',
      '-c', "UPDATE rf_pi_go_allowance SET busy_until=clock_timestamp()-interval '1 second' WHERE phase='uncertain'");
    expireBusy();
    const src3 = { ...src2, acceptance: [{ ...src.acceptance[0], revision: 2 }] };
    await action('stage for apply-source CAS', src3);
    await waitCall(3);
    await write('answer-3', resultText);
    const afterThird = await terminal();
    const open = (await view()).proposals.find(p => p.id === afterThird.turn.proposalId);
    await edit('field_check', 'A visitor finds every marker two nights in a row.');
    await apply(open, 409, 'stale_revision');
    const changed = await disabled(config.revision);
    await apply(open, 409, 'pi_config_changed');
    const active = await selectGo(changed.revision);
    await bind(active);
    const src4 = { ...src3, acceptance: [{ ...src.acceptance[0], revision: 3 }] };
    const cancelable = await action('queue a cancelable turn', src4);
    await waitCall(4);
    const canceled = await action('cancel permitted plan', { kind: 'cancel', turnId: cancelable.turn.id });
    assert.equal(canceled.turn.state, 'canceled');
    assert.equal(canceled.turn.proposalId, null);
    await write('answer-4', resultText);
    await countProposals(2);
    expireBusy();

    await action('queue plan before restart', src4);
    await waitCall(5);
    docker('restart', name);
    await poll(async () => { try { return (await fetch(`${origin}/readyz`)).ok; } catch { return false; } });
    const restarted = await terminal();
    assert.equal(restarted.turn.reason, 'worker_restarted');
    assert.equal(restarted.turn.proposalId, null);
    await countProposals(2);
    assert.deepEqual(await exported(), snapshot);
    expireBusy();

    await action('queue plan before config changes', src4);
    await waitCall(6);
    await disabled(active.revision);
    await write('answer-6', resultText);
    assert.equal((await terminal()).turn.reason, 'pi_config_changed');
    await countProposals(2);
  });
