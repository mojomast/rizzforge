import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual, promisify } from 'node:util';
import { check, expectReply, fixtureClients } from '../e2e/device-helper.mjs';

const exec = promisify(execFile);
const enrollEntry = 'packages/enroll/agent.mjs';
const cliEntry = 'packages/client/rizzforge.mjs';

// Do not attach execFile errors, output, HTTP bodies or credential contents to TAP.
async function child(step, program, args, expected = 0) {
  let result;
  try {
    result = await exec(program, args, { timeout: 20000, maxBuffer: 2 * 1024 * 1024, killSignal: 'SIGKILL' });
  } catch (err) {
    const status = Number.isInteger(err.code) ? `exit ${err.code}` : 'child failed or timed out';
    check(expected !== 0 && err.code === expected && typeof err.stdout === 'string' && typeof err.stderr === 'string',
      `${step}: expected exit ${expected}; got ${status}`);
    return { stdout: err.stdout, stderr: err.stderr };
  }
  check(expected === 0, `${step}: unexpectedly succeeded`);
  return result;
}

const json = (text, step) => {
  try { return JSON.parse(text); } catch { throw new Error(`${step}: invalid JSON`); }
};

test('A08: source enrollment and REST CLI on the production image', { timeout: 160000 }, async () => {
  const { RIZZFORGE_ORIGIN: origin, RIZZFORGE_INTEROP_DIR: dir, RIZZFORGE_INTEROP_CONTAINER: container } = process.env;
  check(dir && /^rizzforge-interop-[a-f0-9-]{36}$/.test(container), 'use bash test/interop/run.sh for a disposable fixture');
  const clients = fixtureClients(origin);
  const { anonymous, remember } = clients;
  const privateFile = async (name, text) => {
    const file = join(dir, name);
    await writeFile(file, text, { mode: 0o600, flag: 'wx' });
    return file;
  };
  const setupSecret = remember((await readFile(join(dir, 'setup-token'), 'utf8')).trim());
  const projectName = 'Synthetic interop garden';
  const setup = await anonymous.send('bootstrap owner', '/internal/setup', { setupSecret, displayName: 'Fixture owner', projectName });
  expectReply(setup, 201, 'bootstrap owner');
  const owner = clients.human(setup);
  const ownerMe = await owner.expect('identify fixture owner', 200, '/api/v1/me');
  const [project] = (await owner.expect('find owner project', 200, '/api/v1/projects')).items;
  check(project?.id, 'expected one fixture project');
  const api = `/api/v1/projects/${project.id}`, internal = `/internal/projects/${project.id}`;
  const view = () => owner.expect('owner Studio snapshot', 200, internal + '/view');
  await owner.expect('seed Studio sample', 201, internal + '/sample', {});
  const { specification: spec } = await view();
  await owner.expect('approve sample spec', 201, `${api}/specifications/${spec.id}/approve`, {
    expectedRevision: spec.revision, snapshotDigest: spec.digest,
  });
  const manifest = await owner.expect('compile approved sample', 201, internal + '/plan', {});
  const [plan] = (await owner.expect('list plans', 200, api + '/plans')).items;
  const batch = await owner.expect('release wave one', 201, `${api}/plans/${plan.id}/batches/wave_1/release`, {
    expectedRevision: plan.revision, planDigest: manifest.planDigest, wave: 1,
  });
  const { instanceFingerprint } = await anonymous.expect('read fixture enrollment protocol', 200, '/enroll/v1/protocol');
  check(/^[a-f0-9]{64}$/.test(instanceFingerprint), 'invalid fixture instance fingerprint');

  const invoke = (step, entry, args, exit) => child(step, process.execPath, [entry, ...args], exit);
  async function enroll(role) {
    const invited = await owner.expect(`invite ${role}`, 201, '/api/v1/invitations', {
      displayName: `Fixture ${role}`, role, purpose: 'agent_device', expiresAt: new Date(Date.now() + 1800000).toISOString(),
    });
    const inviteFile = await privateFile(`${role}.invite`, JSON.stringify({
      inviteId: invited.invitation.id, inviteProof: remember(invited.redeemMaterial),
    }));
    const pending = join(dir, `${role}.pending`), bearer = join(dir, `${role}.bearer`);
    const started = await invoke(`source enrollment start (${role})`, enrollEntry, ['start', origin, instanceFingerprint, inviteFile, pending]);
    const fingerprint = /^Device fingerprint: ([a-f0-9]{64})$/m.exec(started.stdout)?.[1];
    check(fingerprint && !started.stderr, `source enrollment start (${role}): expected public fingerprint`);
    const pendingState = json(await readFile(pending, 'utf8'), 'private pending state');
    remember(pendingState.key);
    remember(pendingState.challenge);
    const { items } = await owner.expect('list pending agent enrollment', 200, '/internal/enrollment-attempts');
    const match = items.find(a => a.attemptId === pendingState.attemptId && a.deviceFingerprint === fingerprint);
    check(match?.role === role && match.purpose === 'agent_device', 'approval must bind the intended fingerprint and role');
    const approval = await owner.expect(`approve ${role}`, 200, `/internal/enrollment-attempts/${match.attemptId}/approve`, { deviceFingerprint: fingerprint });
    const receipt = await privateFile(`${role}.receipt`, `${remember(approval.authorizationReceipt)}\n`);
    const confirmed = await invoke(`source enrollment confirm (${role})`, enrollEntry, ['confirm', pending, receipt, bearer]);
    const file = await lstat(bearer);
    check(file.isFile() && file.uid === process.geteuid() && file.nlink === 1 && (file.mode & 0o777) === 0o600,
      'source enrollment must create an owned mode-0600 bearer file');
    const token = (await readFile(bearer, 'utf8')).trim();
    check(/^[A-Za-z0-9_-]{43}$/.test(token), 'source enrollment must write a bearer');
    const agent = clients.agent(token);
    clients.assertNoSecrets(started.stdout + started.stderr + confirmed.stdout + confirmed.stderr);
    check(!confirmed.stderr && confirmed.stdout === 'Short-lived bearer written to the protected token file.\n', 'safe enrollment acknowledgement');
    return { bearer, agent };
  }

  const worker = await enroll('implementer');
  const reader = await enroll('observer');
  const cli = async (step, args, { bearer = worker.bearer, exit = 0, diagnostic } = {}) => {
    const { stdout, stderr } = await invoke(step, cliEntry, ['--origin', origin, '--token-file', bearer, '--json', ...args], exit);
    clients.assertNoSecrets(stdout + stderr);
    if (exit) {
      check(!stdout && diagnostic?.test(stderr), `${step}: expected empty stdout and the documented diagnostic`);
      return;
    }
    check(!stderr, `${step}: unexpected stderr`);
    return json(stdout, step); // --limit 1 must yield exactly one JSON event.
  };

  const me = await cli('whoami', ['whoami']);
  check(me.actorType === 'agent' && me.actorId !== ownerMe.actorId && me.deviceId && me.workspaceId === ownerMe.workspaceId &&
    me.protocolVersion === '1' && ['workspace:read', 'card:claim', 'card:comment'].every(s => me.scopes.includes(s)) &&
    !me.scopes.includes('tenant:invite'), 'CLI identity must have the enrolled device and implementer scopes');
  const observer = await cli('observer whoami', ['whoami'], { bearer: reader.bearer });
  check(observer.actorType === 'agent' && observer.actorId !== me.actorId && observer.deviceId !== me.deviceId &&
    observer.workspaceId === me.workspaceId && isDeepStrictEqual(observer.scopes, ['workspace:read']), 'distinct read-only agent');
  await chmod(worker.bearer, 0o644);
  try { await cli('unsafe bearer file refused', ['whoami'], { exit: 3, diagnostic: /private, owned token file/ }); }
  finally { await chmod(worker.bearer, 0o600); }

  await anonymous.expect('deny anonymous OpenAPI', 401, '/api/v1/openapi.json', undefined, { code: 'authentication_required' });
  const openapi = await cli('authenticated OpenAPI', ['openapi']);
  const c0 = json(await readFile('contracts/openapi.json', 'utf8'), 'tracked C0 contract');
  const refs = new Map();
  for (const [file, name] of [['compiler-input', 'CompilerInput'], ['compiler-output', 'CompilerOutput'], ['event', 'ProjectEvent']]) {
    c0.components.schemas[name] = json(await readFile(`contracts/${file}.schema.json`, 'utf8'), `tracked ${name} schema`);
    refs.set(`./${file}.schema.json`, `#/components/schemas/${name}`);
  }
  // The HTTP contract is self-contained; resolve only these tracked external refs.
  const bundled = JSON.parse(JSON.stringify(c0), (key, value) => key === '$ref' ? refs.get(value) ?? value : value);
  check(openapi.openapi === '3.1.1' && isDeepStrictEqual(openapi, bundled), 'live OpenAPI must match the bundled C0 document');
  const projects = await cli('projects', ['projects', '--limit', '1']);
  check(projects.items.length === 1 && projects.items[0].id === project.id && projects.nextCursor === null, 'project discovery must stay scoped');
  const projectArgs = ['--project', projects.items[0].id];
  const brief = await cli('briefing current', ['briefing', 'current', ...projectArgs]);
  check(brief.projectId === project.id && brief.kind === 'project' && brief.subjectId === project.id &&
    brief.markdown.includes(projectName) && brief.artifactIds.includes('quiet_path'), 'briefing must describe the attached fixture project');
  const ready = await cli('cards ready', ['cards', 'ready', ...projectArgs]);
  check(ready.items.length === 2 && batch.cardIds.every(id => ready.items.some(card => card.id === id)), 'ready list must match the release');
  const [card] = ready.items;
  const cardArgs = [...projectArgs, '--card', card.id];
  const { watermark: baseline } = await view();
  const claimBody = await privateFile('claim.json', JSON.stringify({ expectedRevision: card.revision }));
  const writeArgs = (body, key) => ['--body', body, '--idempotency-key', key];
  const claimCmd = ['card', 'claim', ...cardArgs, ...writeArgs(claimBody, randomUUID())];
  const commentText = 'Fixture: marker review pending.';
  const commentBody = await privateFile('comment.json', JSON.stringify({ body: commentText }));
  const commentKey = randomUUID();
  const commentCmd = ['card', 'comment', ...cardArgs, ...writeArgs(commentBody, commentKey)];
  for (const args of [claimCmd, commentCmd]) {
    await cli(`observer denied ${args[1]}`, args, { bearer: reader.bearer, exit: 3, diagnostic: /HTTP 403/ });
  }
  const attempt = await cli('claim', claimCmd);
  check(attempt.cardId === card.id && attempt.cardRevision === card.revision + 1 &&
    /^[1-9][0-9]*$/.test(attempt.fence), 'claim must issue a fenced attempt to the CLI principal');
  const claimSnapshot = await view();
  check(BigInt(claimSnapshot.watermark) === BigInt(baseline) + 1n, 'claim must emit one event');

  const cursorDir = join(dir, 'cursors');
  const watch = ['events', 'watch', ...projectArgs, '--cursor-dir', cursorDir, '--limit', '1'];
  function checkCardEvent(event, sequence) {
    check(event.schemaVersion === 1 && event.sequence === sequence && event.workspaceId === me.workspaceId &&
      event.projectId === project.id && event.actorId === me.actorId && event.subjectId === card.id &&
      event.subjectRevision === attempt.cardRevision && event.type === 'card.changed', 'expected scoped card.changed event');
  }
  const claimEvent = await cli('watch claim after fixture baseline', [...watch, '--after', baseline]);
  checkCardEvent(claimEvent, claimSnapshot.watermark);
  const cursorNames = await readdir(cursorDir);
  check(cursorNames.length === 1 && /^[a-f0-9]{64}\.cursor$/.test(cursorNames[0]), 'expected one scoped cursor');
  const cursor = join(cursorDir, cursorNames[0]);
  const stored = () => readFile(cursor, 'utf8');
  const { history } = json(await stored(), 'history-bound watch cursor');
  check(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(history), 'expected a process UUID');
  const cursorText = (sequence, binding = history) => `${JSON.stringify({ sequence, history: binding })}\n`;
  check(((await lstat(cursorDir)).mode & 0o777) === 0o700 && ((await lstat(cursor)).mode & 0o777) === 0o600 &&
    await stored() === cursorText(claimEvent.sequence), 'watch must save its delivered cursor and history privately');

  const comment = await cli('comment', commentCmd);
  check(comment.id && comment.actorId === me.actorId && comment.body === commentText, 'comment must be attributed to the CLI principal');
  const commentSnapshot = await view();
  check(BigInt(commentSnapshot.watermark) === BigInt(claimEvent.sequence) + 1n, 'comment must emit one event');
  check(isDeepStrictEqual(await cli('replay claim after comment', claimCmd), attempt), 'claim replay must return its original result');
  check(isDeepStrictEqual(await cli('replay comment', commentCmd), comment), 'comment replay must return its original result');
  const changed = await privateFile('changed-comment.json', JSON.stringify({ body: 'Changed fixture input.' }));
  await cli('reject a changed body under the same key', ['card', 'comment', ...cardArgs, ...writeArgs(changed, commentKey)],
    { exit: 4, diagnostic: /HTTP 409/ });
  check((await view()).watermark === commentSnapshot.watermark, 'replay and input conflict must not emit extra events');
  const claimed = await cli('card show after replay', ['card', 'show', ...cardArgs]);
  check(claimed.state === 'active' && claimed.activeAttemptId === attempt.id && claimed.revision === attempt.cardRevision,
    'claim replay must leave the original attempt on the card');

  const event = await cli('reconnect using stored cursor', watch);
  checkCardEvent(event, commentSnapshot.watermark);
  check(event.eventId !== claimEvent.eventId && await stored() === cursorText(event.sequence), 'reconnect must advance to the next event');
  const observerEvent = await cli('observer cursor is independent', [...watch, '--after', baseline], { bearer: reader.bearer });
  check(isDeepStrictEqual(observerEvent, claimEvent) && (await readdir(cursorDir)).length === 2 && await stored() === cursorText(event.sequence),
    'a second principal sharing the private directory must not overwrite the implementer cursor');

  const path = api + '/events';
  const badCursor = await worker.agent.request('reject malformed Last-Event-ID', path, undefined, { headers: { 'last-event-id': 'not-a-sequence' } });
  check(badCursor.status === 400 && (await badCursor.json().catch(() => null))?.code === 'invalid_parameter',
    'malformed SSE cursor must be rejected by C0 parameter validation');
  for (const [after, exit, diagnostic] of [
    ['nope', 2, /Invalid command/],
    ['9223372036854775808', 4, /HTTP 400/],
    ['9223372036854775807', 4, /HTTP 410.*Cursor unchanged/],
  ]) {
    await cli('reject bad cursor override', [...watch, '--after', after], { exit, diagnostic });
    check(await stored() === cursorText(event.sequence), 'cursor errors must leave the stored cursor intact');
  }
  // An authorized future cursor elicits a real 410 without generating more than
  // the retention window of events. Keep it unchanged until explicit acceptance.
  const future = '9223372036854775807';
  await writeFile(cursor, cursorText(future));
  await cli('watch rejects impossible stored cursor', watch, { exit: 4, diagnostic: /HTTP 410.*events resync.*Cursor unchanged/ });
  await cli('intervening comment before snapshot', ['card', 'comment', ...cardArgs, ...writeArgs(commentBody, randomUUID())]);
  const snapshotPath = `${api}/event-snapshot`;
  const resync = ['events', 'resync', ...projectArgs, '--cursor-dir', cursorDir];
  await anonymous.expect('deny anonymous snapshot', 401, snapshotPath, undefined, { code: 'authentication_required' });
  const stage = await cli('retrieve worker snapshot without moving the cursor', resync);
  const { snapshot, acceptanceDigest } = stage;
  // Event resync carries card state; the approved work text is detail-only.
  const {work: detailOnlyWork, ...claimedState} = claimed;
  check(detailOnlyWork?.goal && snapshot.cards.every(c => !Object.hasOwn(c, 'work')), 'keep approved work on the individual card read');
  const authorizedDecisions = (await worker.agent.expect('read authorized decisions for comparison', 200, api + '/decisions')).items;
  check(snapshot.workspaceId === me.workspaceId && snapshot.projectId === project.id && /^[1-9][0-9]*$/.test(snapshot.sequence) &&
    BigInt(snapshot.sequence) === BigInt(event.sequence) + 1n && snapshot.cards.length === ready.items.length &&
    snapshot.cards.some(c => isDeepStrictEqual(c, claimedState)) &&
    isDeepStrictEqual(snapshot.decisions.slice().sort((a,b) => a.id.localeCompare(b.id)), authorizedDecisions.slice().sort((a,b) => a.id.localeCompare(b.id))) &&
    /^[a-f0-9]{64}$/.test(acceptanceDigest) && await stored() === cursorText(future), 'stage authorized Card and Decision state at its atomic watermark');
  const readOnlySnapshot = await cli('read-only observer can fetch its own snapshot', resync, { bearer: reader.bearer });
  check(isDeepStrictEqual(readOnlySnapshot.snapshot, snapshot) && readOnlySnapshot.acceptanceDigest !== acceptanceDigest,
    'snapshot read scope must not share acceptance receipts between principals');
  const accept = [...resync, '--accept', acceptanceDigest];
  await cli('observer cannot accept worker snapshot', accept, { bearer: reader.bearer, exit: 4, diagnostic: /No matching snapshot/ });
  check(await stored() === cursorText(future), 'rejected acknowledgement must not move worker cursor');
  await cli('new comment after snapshot', ['card', 'comment', ...cardArgs, ...writeArgs(commentBody, randomUUID())]);
  // The fixture has applied snapshot state by checking the exact view above.
  const accepted = await cli('accept the applied worker snapshot', accept);
  check(accepted.sequence === snapshot.sequence && await stored() === cursorText(snapshot.sequence), 'accept only the applied snapshot watermark');
  const recovered = await cli('resume using acknowledged snapshot watermark', watch);
  checkCardEvent(recovered, String(BigInt(snapshot.sequence) + 1n));
  check(await stored() === cursorText(recovered.sequence), 'watch saves the event after the snapshot');

  // Restart the real API, preserving project, principals and event rows. The
  // watermark initially remains identical, then passes both old watermarks.
  const oldStage = await cli('stage one more snapshot before restart', resync);
  check(oldStage.snapshot.sequence === recovered.sequence, 'pre-restart receipt and cursor must have equal watermarks');
  const pending = () => readFile(`${cursor}.resync`, 'utf8');
  const oldPending = await pending();
  await child('restart production container with its existing volume', 'docker', ['restart', '-t', '10', container]);
  let readyAfterRestart = false;
  const readinessDeadline = Date.now() + 30_000;
  while (Date.now() < readinessDeadline) {
    const response = await anonymous.request('poll readiness after restart', '/readyz', undefined, { timeout: 1000 }).catch(() => undefined);
    if (response) await response.body?.cancel();
    if (response?.ok) { readyAfterRestart = true; break; }
    await delay(250);
  }
  check(readyAfterRestart, 'production container must become ready after restart');
  const live = await worker.agent.send('authorize snapshot after restart', snapshotPath);
  const newHistory = live.headers.get('rizzforge-event-history');
  check(live.status === 200 && live.body.sequence === oldStage.snapshot.sequence && newHistory && newHistory !== history,
    'process history must change even when the authorized watermark is identical');
  const oldAccept = [...resync, '--accept', oldStage.acceptanceDigest];
  await cli('reject the old receipt at the identical watermark', oldAccept, { exit: 4, diagnostic: /HTTP 410.*events resync.*Cursor unchanged/ });
  await cli('reject the old cursor at the identical watermark', watch, { exit: 4, diagnostic: /HTTP 410.*events resync.*Cursor unchanged/ });
  await cli('append an event beyond the old cursor and receipt', ['card', 'comment', ...cardArgs, ...writeArgs(commentBody, randomUUID())]);
  const afterRestart = await view();
  check(BigInt(afterRestart.watermark) === BigInt(recovered.sequence) + 1n, 'restart fixture must advance beyond the old watermarks');
  await cli('reject the old receipt even with a higher live watermark', oldAccept, { exit: 4, diagnostic: /HTTP 410.*Cursor unchanged/ });
  await cli('reject the old saved cursor while a following event exists', watch, { exit: 4, diagnostic: /HTTP 410.*events resync.*Cursor unchanged/ });
  check(await stored() === cursorText(recovered.sequence) && await pending() === oldPending, 'restart rejections must leave both prior files unchanged');

  for (const route of [path, snapshotPath]) {
    const options = { headers: { 'rizzforge-event-history': history } };
    const mismatch = await worker.agent.request('reject stale history for authorized principal', route, undefined, options);
    check(mismatch.status === 410 && (await mismatch.json().catch(() => null))?.code === 'resync_required', 'authorized history mismatch must return the resync problem');
    const denied = await anonymous.request('history check must follow authentication', route, undefined, options);
    check(denied.status === 401 && !denied.headers.has('rizzforge-event-history') &&
      (await denied.json().catch(() => null))?.code === 'authentication_required', 'anonymous stale history must not return continuity information');
    const missing = await worker.agent.request('history check must follow project scope', route.replace(api, `/api/v1/projects/not-${project.id}`), undefined, options);
    check(missing.status === 404 && !missing.headers.has('rizzforge-event-history'), 'wrong project with stale history must not return continuity information');
    await missing.body?.cancel();
  }

  const fresh = await cli('fetch and apply a fresh snapshot after restart', resync);
  check(isDeepStrictEqual(fresh.snapshot, { ...oldStage.snapshot, sequence: afterRestart.watermark }),
    'fresh snapshot must contain the current authorized projections and watermark');
  await cli('create the first event after the fresh snapshot', ['card', 'comment', ...cardArgs, ...writeArgs(commentBody, randomUUID())]);
  const acceptedAfterRestart = await cli('accept the fresh applied state', [...resync, '--accept', fresh.acceptanceDigest]);
  check(acceptedAfterRestart.sequence === fresh.snapshot.sequence && await stored() === cursorText(fresh.snapshot.sequence, newHistory),
    'fresh cursor must bind the applied watermark to the new process UUID');
  const resumed = await cli('resume entirely within the new history', watch);
  checkCardEvent(resumed, String(BigInt(fresh.snapshot.sequence) + 1n));
  check(await stored() === cursorText(resumed.sequence, newHistory), 'recovery must save the first event after fresh acceptance');

  const foreign = `not-${project.id}`;
  const deniedDir = join(dir, 'denied-cursors');
  await anonymous.expect('deny anonymous SSE', 401, path, undefined, { code: 'authentication_required' });
  await cli('deny SSE on a different project path', ['events', 'watch', '--project', foreign, '--cursor-dir', deniedDir, '--limit', '1'],
    { exit: 3, diagnostic: /HTTP 404/ });
  check((await readdir(deniedDir)).length === 0, 'denied SSE must not create a cursor');
  await cli('deny snapshot on a different project path', ['events', 'resync', '--project', foreign, '--cursor-dir', deniedDir],
    { exit: 3, diagnostic: /HTTP 404/ });
  check((await readdir(deniedDir)).length === 0, 'denied snapshot must not create a receipt or cursor');
  await owner.expect('revoke implementer device', 200, `/internal/devices/${me.deviceId}/revoke`, {});
  await worker.agent.expect('deny revoked bearer at SSE endpoint', 401, path, undefined, { code: 'invalid_or_revoked_credential' });
  await worker.agent.expect('deny revoked bearer at snapshot endpoint', 401, snapshotPath, undefined, { code: 'invalid_or_revoked_credential' });
  await cli('deny revoked CLI reconnect', watch, { exit: 3, diagnostic: /HTTP 401/ });
  await cli('deny access to a receipt after revocation', commentCmd, { exit: 3, diagnostic: /HTTP 401/ });
  check(await stored() === cursorText(resumed.sequence, newHistory), 'credential denial must not alter cursor');
  check((await cli('observer survives sibling revocation', ['whoami'], { bearer: reader.bearer })).actorId === observer.actorId,
    'revocation must not affect the other principal');

  const logs = await child('read disposable container logs', 'docker', ['logs', container]);
  clients.assertNoSecrets(logs.stdout + logs.stderr);
});
