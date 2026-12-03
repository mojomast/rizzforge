import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {createHash, generateKeyPairSync, randomUUID, sign} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';

const {RIZZFORGE_ORIGIN:origin, RIZZFORGE_SETUP_FILE:setupFile, CHROMIUM_BIN:executablePath, RIZZFORGE_TEST_CONTAINER:container} = process.env;
const testConfigured = origin && setupFile && executablePath;

async function ok(path, body, auth) {
  const headers = {origin, ...auth?.headers};
  if (body !== undefined) Object.assign(headers, {'content-type':'application/json', 'idempotency-key':randomUUID()});
  const r = await fetch(origin + path, {method:body === undefined ? 'GET':'POST', headers, body:body === undefined ? undefined : JSON.stringify(body), redirect:'error'});
  assert.ok(r.ok, `${path}: HTTP ${r.status}`);
  return {body:await r.json(), cookie:r.headers.getSetCookie()[0]?.split(';')[0]};
}

function auth({body, cookie}) {
  assert.ok(cookie && body.csrf, 'expected a human browser session');
  return {headers:{cookie, 'x-csrf-token':body.csrf}, actor:body.actor};
}

async function enroll(owner, role) {
  const keys = generateKeyPairSync('ed25519');
  const publicKey = keys.publicKey.export({format:'der',type:'spki'});
  const proof = s => sign(null, Buffer.from(s), keys.privateKey).toString('base64url');
  const {body:protocol} = await ok('/enroll/v1/protocol');
  const {body:invite} = await ok('/api/v1/invitations', {displayName:`Synthetic ${role}`, role, purpose:'human_device', expiresAt:new Date(Date.now()+3600000).toISOString()}, owner);
  const {body:attempt} = await ok('/enroll/v1/attempts', {inviteId:invite.invitation.id, inviteProof:invite.redeemMaterial, applicationPublicKey:publicKey.toString('base64url'), transportPublicKey:'local-dev'});
  const path = `/enroll/v1/attempts/${attempt.attemptId}`;
  const {body:approval} = await ok(`/internal/enrollment-attempts/${attempt.attemptId}/approve`, {deviceFingerprint:createHash('sha256').update(publicKey).digest('hex')}, owner);
  const {body:confirm} = await ok(path + '/confirm', {possessionProof:proof(attempt.challenge), authorizationReceipt:approval.authorizationReceipt});
  await ok('/api/v1/activation', {activationGrant:confirm.activationGrant, possessionProof:proof(JSON.stringify(['rizzforge-local-activation-v1', protocol.instanceFingerprint, confirm.deviceId, confirm.activationGrant]))});
  const {body:challenge} = await ok('/internal/device-challenges', {deviceId:confirm.deviceId});
  return auth(await ok('/internal/pair', {deviceId:confirm.deviceId, possessionProof:proof(challenge.challenge)}));
}

async function installCookie(context, credential) {
  try {
    await context.addCookies([{name:'rizzforge_session', value:credential.headers.cookie.split('=')[1], url:origin, httpOnly:true, sameSite:'Strict'}]);
  } catch { throw Error('Could not install test browser cookie'); }
}

async function until(fn, label, ms = 7000) {
  const deadline = Date.now() + ms;
  do { if (await fn()) return; await delay(80); } while (Date.now() < deadline);
  assert.fail(label);
}

test('two Chromium sessions merge, recover events past retention and restart, and stop on lost access', {skip:!testConfigured, timeout:150000}, async t => {
  const owner = auth(await ok('/internal/setup', {setupSecret:(await readFile(setupFile,'utf8')).trim(), displayName:'Synthetic owner', projectName:'Synthetic draft project'}));
  const {projectId} = owner.actor;
  const peer = await enroll(owner, 'contributor');
  const observer = await enroll(owner, 'observer');
  assert.ok(owner.actor.actorId !== peer.actor.actorId && owner.actor.deviceId !== peer.actor.deviceId);
  const studio = `/internal/projects/${projectId}`;
  const api = `${studio}/artifacts/field_note/draft`;
  const events = `/api/v1/projects/${projectId}`;
  const historyHeader = 'rizzforge-event-history';
  const url = `${origin}/draft?projectId=${projectId}&artifactId=field_note`;
  await ok(studio + '/sample', {}, owner);
  const {body:baseline} = await ok(studio + '/view', undefined, owner);
  const {body:spec} = await ok(`/api/v1/projects/${projectId}/specifications/brief/approve`, {expectedRevision:baseline.revision, snapshotDigest:baseline.specification.digest}, owner);
  const {body:snapshot} = await ok(studio + `/snapshots/${spec.digest}`, undefined, owner);

  const browser = await chromium.launch({executablePath, headless:true, args:['--no-sandbox', '--disable-dev-shm-usage']});
  t.after(() => browser.close());
  const [alice, bob] = await Promise.all([browser.newContext(), browser.newContext()]);
  await Promise.all([installCookie(alice, owner), installCookie(bob, peer)]);
  const [a, b] = await Promise.all([alice.newPage(), bob.newPage()]);
  let errors = 0;
  const probes = new Map();
  for (const page of [a,b]) {
    const probe = {vectors:0, snapshots:0, streams:[]};
    probes.set(page, probe);
    page.on('pageerror', () => errors++);
    page.on('request', r => { if (r.url().startsWith(origin + api + '?stateVector=')) probe.vectors++; });
    page.on('response', r => {
      if (r.url() === `${origin}${events}/event-snapshot` && r.ok()) probe.snapshots++;
      if (r.url() !== `${origin}${events}/events`) return;
      const headers = r.request().headers();
      probe.streams.push({status:r.status(), cursor:headers['last-event-id'], history:headers[historyHeader]});
    });
    // Count the real fallback timer without disabling it or changing its period.
    await page.addInitScript(() => {
      const set = window.setInterval.bind(window);
      window.draftTestPoll = {count:0, next:Infinity};
      window.setInterval = (fn, ms, ...args) => {
        if (ms !== 12000) return set(fn, ms, ...args);
        window.draftTestPoll.next = performance.now() + ms;
        return set((...actual) => {
          window.draftTestPoll.count++;
          window.draftTestPoll.next = performance.now() + ms;
          fn(...actual);
        }, ms, ...args);
      };
    });
  }
  const snap = async () => {
    const r = await fetch(origin + events + '/event-snapshot', {headers:owner.headers});
    assert.equal(r.status, 200);
    return {cursor:(await r.json()).sequence, history:r.headers.get(historyHeader)};
  };
  const connection = async (page, from, expected, status = 200) => {
    const probe = probes.get(page);
    const label = `no expected history-bound stream response (HTTP ${status}, cursor ${expected.cursor ?? 'any'})`;
    try {
      await until(() => probe.streams.slice(from)
        .some(s => s.status === status && s.history === expected.history && (expected.cursor === undefined || s.cursor === expected.cursor)), label, 25000);
    } catch {
      const observed = probe.streams.slice(from).map(s => `${s.status}/${s.cursor}/${s.history === expected.history ? 'matching' : 'other'} history`).join(', ');
      assert.fail(`${label}; successful snapshots ${probe.snapshots}, observed ${observed || 'no responses'}`);
    }
  };
  const textbox = page => page.getByRole('textbox', {name:'Draft text'});
  const state = page => page.getByRole('status').textContent();
  const synced = page => until(async () => await state(page) === 'Draft up to date.', 'draft did not sync');
  const pollCount = page => page.evaluate(() => window.draftTestPoll.count);
  const beforePollWindow = page => until(() => page.evaluate(() => window.draftTestPoll.next - performance.now() > 6000),
    'could not observe a fresh poll interval', 14000);
  async function beforePoll(page, write, expected) {
    await beforePollWindow(page);
    const count = await pollCount(page);
    const vectors = probes.get(page).vectors;
    await write();
    await until(async () => (await textbox(page).inputValue()).includes(expected), 'peer missed event-driven edit', 5000);
    assert.equal(await pollCount(page), count, 'the periodic poll, not live events, could have supplied the edit');
    assert.ok(probes.get(page).vectors > vectors, 'live update should re-read the authoritative draft diff');
  }
  const initial = await snap();
  await Promise.all([a.goto(url), b.goto(url)]);
  await Promise.all([synced(a), synced(b)]);
  await Promise.all([connection(a, 0, initial), connection(b, 0, initial)]);

  // Native focus order and Chromium's accessibility tree, not synthetic roles.
  await a.keyboard.press('Tab');
  assert.equal(await a.locator(':focus').textContent(), 'Back to Studio');
  await a.keyboard.press('Tab');
  assert.equal(await a.locator(':focus').getAttribute('id'), 'draft-text');
  const cdp = await alice.newCDPSession(a);
  const {nodes} = await cdp.send('Accessibility.getFullAXTree');
  assert.ok(nodes.some(n => n.role?.value === 'textbox' && n.name?.value === 'Draft text'));
  assert.ok(nodes.some(n => n.role?.value === 'status' && n.properties?.some(p => p.name === 'live' && p.value.value === 'polite')));

  await a.bringToFront();
  await textbox(a).focus();
  await beforePoll(b, () => a.keyboard.insertText('seed'), 'seed');
  assert.equal(await textbox(a).inputValue(), 'seed');
  await synced(a);
  assert.equal((await ok(api, undefined, owner)).body.sequence, 1);
  assert.equal(await textbox(b).inputValue(), 'seed');
  await bob.setOffline(true);
  // Both insert at the same anchor while one browser cannot see the other.
  await textbox(b).press('Home'); await b.keyboard.insertText('B:🪻 ');
  await textbox(a).press('Home'); await a.keyboard.insertText('A:<b> ');
  await until(async () => (await state(b)).includes('Connection interrupted'), 'offline status missing');
  assert.equal(await textbox(b).inputValue(), 'B:🪻 seed');
  await synced(a);
  assert.equal(await textbox(a).inputValue(), 'A:<b> seed');

  // Commit the first POST on the real server, then simulate a lost ACK.
  const posts = [];
  let lostAck = false;
  await b.route(`${origin}${api}`, async route => {
    const r = route.request();
    if (r.method() !== 'POST') return route.continue();
    posts.push({key:r.headers()['idempotency-key'], body:r.postData()});
    if (posts.length > 1) return route.continue();
    const reply = await route.fetch();
    lostAck = reply.ok();
    await route.abort();
  });
  await bob.setOffline(false);
  await until(async () => {
    const x = await textbox(a).inputValue(), y = await textbox(b).inputValue();
    return x === y && x.includes('A:<b> ') && x.includes('B:🪻 ') && x.endsWith('seed') && (await state(b)) === 'Draft up to date.';
  }, 'concurrent drafts did not converge');
  assert.ok(lostAck && posts.length === 2 && posts[0].key === posts[1].key && posts[0].body === posts[1].body, 'retry must preserve exact key and bytes');
  await b.unroute(`${origin}${api}`);
  assert.equal((await ok(api, undefined, owner)).body.sequence, 3);
  let merged = await textbox(a).inputValue();
  assert.equal(await a.locator('main b').count(), 0);
  assert.equal(await a.evaluate(() => localStorage.length + sessionStorage.length), 0);

  const other = await alice.newPage();
  await other.goto(url.replace('field_note','quiet_path'));
  await synced(other);
  assert.equal(await textbox(other).inputValue(), '');
  await other.close();
  assert.deepEqual((await ok(studio + `/snapshots/${spec.digest}`, undefined, owner)).body, snapshot);
  const {body:after} = await ok(studio + '/view', undefined, owner);
  assert.deepEqual(after.artifacts, baseline.artifacts);
  assert.deepEqual(after.edges, baseline.edges);
  assert.deepEqual(after.specification, spec);

  // Prove unrelated events advance a resumed cursor without invalidating this draft.
  const note = expectedRevision => ok(studio + '/notes', {title:'Synthetic retention note',text:'Fixture',expectedRevision}, owner);
  const aProbe = probes.get(a), bProbe = probes.get(b);
  await note(after.revision);
  const early = await snap();
  await delay(1500); // server send cycle is 700 ms
  const manual = aProbe.streams.length, snapshots = aProbe.snapshots;
  await a.getByRole('button', {name:'Sync now'}).click();
  await connection(a, manual, early);
  assert.equal(aProbe.snapshots, snapshots, 'retry should reuse the consumed cursor and fence the old reader');

  await bob.setOffline(true);
  await textbox(b).press('End'); await b.keyboard.insertText(' RETAINED');
  await until(async () => (await state(b)).includes('Connection interrupted'), 'offline status missing before retention rollover');
  for (let i = 1; i <= 1001; i++) await note(after.revision + i);
  const full = await snap();
  assert.equal(BigInt(full.cursor) - BigInt(early.cursor), 1001n);
  const unbound = await fetch(origin + events + '/events', {headers:owner.headers, signal:AbortSignal.timeout(3000)});
  assert.equal(unbound.status, 410);
  await unbound.body.cancel();

  const freshFrom = aProbe.streams.length;
  await a.reload();
  await synced(a);
  await connection(a, freshFrom, full);
  assert.equal(await textbox(a).inputValue(), merged, 'fresh page above retention must rehydrate the draft');

  // Keep the queued edit unsent while the expired browser cursor gets its real
  // 410. Release POST only after the client has proved it can subscribe again.
  let permitPost = false;
  await b.route(`${origin}${api}`, route => route.request().method() === 'POST' && !permitPost ? route.abort() : route.continue());
  const retentionFrom = bProbe.streams.length;
  await bob.setOffline(false);
  await connection(b, retentionFrom, {history:early.history}, 410);
  await connection(b, retentionFrom, full);
  assert.equal(await textbox(b).inputValue(), merged + ' RETAINED');
  assert.equal((await ok(api, undefined, owner)).body.sequence, 3);
  await beforePoll(a, async () => {
    permitPost = true;
    await b.getByRole('button', {name:'Sync now'}).click();
  }, ' RETAINED');
  await synced(b);
  await b.unroute(`${origin}${api}`);
  merged = await textbox(a).inputValue();
  let draftSequence = 4;
  assert.equal((await ok(api, undefined, owner)).body.sequence, draftSequence);

  if (container) {
    await bob.setOffline(true);
    const beforeRestart = await snap();
    const restartFrom = bProbe.streams.length;
    execFileSync('docker', ['restart', '--time', '60', container], {stdio:'ignore'});
    await until(async () => (await fetch(origin+'/readyz').catch(() => null))?.ok, 'server did not restart', 15000);
    const rebooted = await snap();
    assert.equal(rebooted.cursor, beforeRestart.cursor, 'restart fixture must keep the numeric watermark');
    assert.ok(rebooted.history !== beforeRestart.history, 'restart must rotate history');
    await bob.setOffline(false);
    await connection(b, restartFrom, {history:beforeRestart.history}, 410);
    await connection(b, restartFrom, rebooted);
    await Promise.all([synced(a), synced(b)]);
    assert.equal(await textbox(b).inputValue(), merged);
    await beforePoll(b, async () => { await textbox(a).press('End'); await a.keyboard.insertText(' RESTARTED'); }, ' RESTARTED');
    await synced(a);
    merged = await textbox(b).inputValue();
    draftSequence++;
    assert.equal((await ok(api, undefined, owner)).body.sequence, draftSequence);
  }
  assert.deepEqual((await ok(studio + `/snapshots/${spec.digest}`, undefined, owner)).body, snapshot);

  await bob.setOffline(true);
  await textbox(b).press('End'); await textbox(b).pressSequentially('PRIVATE');
  assert.ok((await textbox(b).inputValue()).includes('PRIVATE'));
  await ok(`/internal/devices/${peer.actor.deviceId}/revoke`, {}, owner);
  await bob.setOffline(false);
  await until(async () => (await state(b)).includes('access was lost'), 'revoked editor did not stop');
  assert.ok(await textbox(b).isDisabled());
  assert.equal(await textbox(b).inputValue(), '');
  assert.equal((await ok(api, undefined, owner)).body.sequence, draftSequence);

  // Same page, different cookie: old queued work must never follow the cookie.
  await alice.setOffline(true);
  await textbox(a).press('End'); await textbox(a).pressSequentially('OWNER ONLY');
  await installCookie(alice, observer);
  await alice.setOffline(false);
  await until(async () => (await state(a)).includes('access changed'), 'session replacement did not clear');
  assert.ok(await textbox(a).isDisabled());
  assert.equal(await textbox(a).inputValue(), '');
  await a.reload();
  await until(async () => (await state(a)).includes('Read-only'), 'observer not shown read-only state');
  assert.equal(await textbox(a).inputValue(), merged);
  assert.equal(await textbox(a).isEditable(), false);
  assert.equal((await ok(api, undefined, owner)).body.sequence, draftSequence);

  const observerStream = await snap();
  await connection(a, 0, observerStream);
  await beforePollWindow(a);
  const beforeRevoke = await pollCount(a);
  await ok(`/internal/devices/${observer.actor.deviceId}/revoke`, {}, owner);
  await until(async () => (await state(a)).includes('access was lost'), 'revocation did not close the live observer stream');
  assert.equal(await pollCount(a), beforeRevoke);
  assert.equal(await textbox(a).inputValue(), '');
  assert.equal(errors, 0);
});
