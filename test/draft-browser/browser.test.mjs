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

test('two Chromium sessions merge, retry an ACK, restart, and stop on lost access', {skip:!testConfigured, timeout:90000}, async t => {
  const owner = auth(await ok('/internal/setup', {setupSecret:(await readFile(setupFile,'utf8')).trim(), displayName:'Synthetic owner', projectName:'Synthetic draft project'}));
  const {projectId} = owner.actor;
  const peer = await enroll(owner, 'contributor');
  const observer = await enroll(owner, 'observer');
  assert.ok(owner.actor.actorId !== peer.actor.actorId && owner.actor.deviceId !== peer.actor.deviceId);
  const studio = `/internal/projects/${projectId}`;
  const api = `${studio}/artifacts/field_note/draft`;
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
  for (const page of [a,b]) page.on('pageerror', () => errors++);
  let vectors = 0, eventRequests = 0;
  a.on('request', r => {
    if (r.url().startsWith(origin + api + '?stateVector=')) vectors++;
    if (r.resourceType() === 'eventsource') eventRequests++;
  });
  const textbox = page => page.getByRole('textbox', {name:'Draft text'});
  const state = page => page.getByRole('status').textContent();
  const synced = page => until(async () => await state(page) === 'Draft up to date.', 'draft did not sync');
  await Promise.all([a.goto(url), b.goto(url)]);
  await Promise.all([synced(a), synced(b)]);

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
  await a.keyboard.insertText('seed');
  assert.equal(await textbox(a).inputValue(), 'seed');
  await synced(a);
  assert.equal((await ok(api, undefined, owner)).body.sequence, 1);
  await until(async () => (await textbox(b).inputValue()) === 'seed', 'peer missed online edit');
  assert.ok(vectors && eventRequests, 'incremental GET and event stream must both be used');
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
  assert.equal((await ok(api, undefined, owner)).body.sequence, 3);
  const merged = await textbox(a).inputValue();
  assert.equal(await a.locator('main b').count(), 0);
  assert.equal(await a.evaluate(() => localStorage.length + sessionStorage.length), 0);

  if (container) {
    execFileSync('docker', ['restart', '--time', '60', container], {stdio:'ignore'});
    await until(async () => (await fetch(origin+'/readyz').catch(() => null))?.ok, 'server did not restart', 15000);
  }
  await a.reload();
  await synced(a);
  assert.equal(await textbox(a).inputValue(), merged);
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

  await bob.setOffline(true);
  await textbox(b).press('End'); await textbox(b).pressSequentially('PRIVATE');
  assert.ok((await textbox(b).inputValue()).includes('PRIVATE'));
  await ok(`/internal/devices/${peer.actor.deviceId}/revoke`, {}, owner);
  await bob.setOffline(false);
  await until(async () => (await state(b)).includes('access was lost'), 'revoked editor did not stop');
  assert.ok(await textbox(b).isDisabled());
  assert.equal(await textbox(b).inputValue(), '');
  assert.equal((await ok(api, undefined, owner)).body.sequence, 3);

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
  assert.equal((await ok(api, undefined, owner)).body.sequence, 3);
  assert.equal(errors, 0);
});
