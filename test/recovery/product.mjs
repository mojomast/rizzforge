// `seed` and `verify` run inside the network-none product container via docker exec.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

let step = 'start recovery probe';
const check = condition => { if (!condition) throw new Error('check failed'); };
const tokenFile = '/data/setup-token';
const projectName = 'Restore garden';
const noteText = 'Markers should be legible after sunset.';
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
let cookie = '', csrf = '';

async function request(path, body) {
  const origin = 'http://127.0.0.1:7410';
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) Object.assign(headers, {
    'content-type': 'application/json', 'idempotency-key': randomUUID(), 'x-csrf-token': csrf,
  });
  return fetch(origin + path, {
    headers, method: body === undefined ? 'GET' : 'POST',
    body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(8000),
  });
}

async function ok(path, body) {
  const response = await request(path, body);
  check(response.ok);
  return response.json();
}

async function replay(api, watermark, actor) {
  const response = await request(`${api}/events`);
  check(response.ok && response.headers.get('content-type').startsWith('text/event-stream'));
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const events = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      check(!done);
      buffer += value;
      check(buffer.length < 64_000);
      let end;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (frame === ': heartbeat') {
          check(String(events.length) === watermark);
          check(events.some(event => event.type === 'spec.approved' && event.subjectId === 'brief'));
          check(events.some(event => event.type === 'batch.released' && event.subjectId === 'wave_1'));
          return events;
        }
        const [id, type, data, ...rest] = frame.split('\n');
        check(!rest.length && data?.startsWith('data: '));
        const event = JSON.parse(data.slice(6));
        check(id === `id: ${event.sequence}` && type === `event: ${event.type}`);
        check(event.sequence === String(events.length + 1) && events.length < 32);
        check(event.workspaceId === actor.workspaceId && event.projectId === actor.projectId && event.actorId === actor.actorId);
        events.push(event);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function capture(projectId, approvedDigest, cardIds) {
  const { canonical } = await import('./packages/contracts/index.mjs');
  const hash = value => createHash('sha256').update(canonical(value)).digest('hex');
  step = 'check committed installation and authenticated owner/device/project';
  const { actor, csrf: currentCsrf } = await ok('/internal/session');
  const me = await ok('/api/v1/me');
  const projects = (await ok('/api/v1/projects')).items;
  const { instanceFingerprint } = await ok('/internal/welcome-packet');
  const { owner_count, owner_id, setup_spent } = JSON.parse(execFileSync('psql', [
    '-XAtq', '-v', 'ON_ERROR_STOP=1', '-h', '/run/rizzforge-pg', '-U', 'rizzforge', '-d', 'rizzforge', '-c',
    `SELECT json_build_object('owner_count', (SELECT count(*) FROM identity_actors WHERE role='owner'),
      'owner_id', owner_id, 'setup_spent', setup_hash IS NULL) FROM identity_installation`,
  ], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] }));
  check(actor.role === 'owner' && actor.actorType === 'human' && actor.projectId === projectId && currentCsrf === csrf);
  check(actor.actorId === me.actorId && actor.deviceId === me.deviceId && actor.workspaceId === me.workspaceId);
  check(owner_count === 1 && owner_id === actor.actorId && setup_spent && instanceFingerprint);
  check(projects.length === 1 && projects[0].id === projectId && projects[0].name === projectName);

  step = 'compare approved snapshot content and original approval digest';
  const base = `/internal/projects/${projectId}`, api = `/api/v1/projects/${projectId}`;
  const view = await ok(`${base}/view`);
  const snapshot = await ok(`${base}/snapshots/${approvedDigest}`);
  const { approver, approvedAt, ...content } = snapshot;
  check(view.specification.state === 'approved' && view.specification.digest === approvedDigest);
  check(hash(content) === approvedDigest && approver === actor.actorId && Number.isFinite(Date.parse(approvedAt)));
  check(content.artifacts.some(artifact => artifact.content.text === noteText));

  step = 'check committed cards through the ready list';
  const cards = (await ok(`${api}/cards/ready`)).items.sort((a, b) => a.id.localeCompare(b.id, 'en'));
  check(cards.length === 2 && cards.every(card => card.state === 'ready' && card.projectId === projectId));
  check(cards.map(card => card.id).sort().join(',') === [...cardIds].sort().join(','));

  step = 'replay committed SSE sequence up to the project watermark';
  const events = await replay(api, view.watermark, actor);
  // Compare durable authority, not additive presentation fields in the internal session view.
  const {actorId,workspaceId,deviceId,role,actorType,scopes}=actor;
  return { identity: hash({actorId,workspaceId,deviceId,projectId,role,actorType,scopes,me,projects,instanceFingerprint}), snapshot: hash(snapshot), cards: hash(cards),
    events: hash(events), watermark: view.watermark };
}

async function seed() {
  step = 'redeem one setup token from two independent requests';
  const setupSecret = readFileSync(tokenFile, 'utf8').trim();
  check(tokenPattern.test(setupSecret));
  const setup = { setupSecret, displayName: 'Restore owner', projectName };
  const replies = await Promise.all([request('/internal/setup', setup), request('/internal/setup', setup)]);
  check(replies.filter(r => r.status === 201).length === 1 && replies.filter(r => r.status === 409).length === 1);
  check((await replies.find(r => r.status === 409).json()).code === 'setup_already_completed');
  const winner = replies.find(r => r.status === 201);
  cookie = winner.headers.get('set-cookie').split(';')[0];
  check(cookie.startsWith('rizzforge_session=') && tokenPattern.test(cookie.split('=')[1]));
  const session = await winner.json();
  csrf = session.csrf;
  check(/^[a-f0-9]{64}$/.test(csrf));
  const projectId = session.actor.projectId;
  const base = `/internal/projects/${projectId}`, api = `/api/v1/projects/${projectId}`;

  step = 'commit sample, note, and accepted proposal';
  await ok(`${base}/sample`, {});
  let view = await ok(`${base}/view`);
  const note = await ok(`${base}/notes`, { title: 'Restorable field note', text: noteText, expectedRevision: view.revision });
  view = await ok(`${base}/view`);
  const proposal = await ok(`${base}/propose`, { artifactId: note.id, expectedRevision: view.revision });
  const applied = await ok(`${api}/proposals/${proposal.id}/apply`, {
    expectedRevision: proposal.revision, baseRevisions: proposal.baseRevisions,
  });
  check(applied.state === 'accepted');

  step = 'approve snapshot, compile plan, and release first wave';
  const spec = (await ok(`${base}/view`)).specification;
  const approved = await ok(`${api}/specifications/${spec.id}/approve`, {
    expectedRevision: spec.revision, snapshotDigest: spec.digest,
  });
  check(approved.state === 'approved' && approved.digest === spec.digest);
  const manifest = await ok(`${base}/plan`, {});
  const plan = (await ok(`${api}/plans`)).items[0];
  const { cardIds } = await ok(`${api}/plans/${plan.id}/batches/wave_1/release`, {
    expectedRevision: plan.revision, planDigest: manifest.planDigest, wave: 1,
  });
  const state = await capture(projectId, approved.digest, cardIds);
  // stdout in seed mode is a private, short-lived file created by the shell harness.
  process.stdout.write(JSON.stringify({ setupSecret, cookie, csrf, projectId, approvedDigest: approved.digest, cardIds, state }));
}

async function verify() {
  step = 'confirm spent setup token file is absent';
  const baseline = JSON.parse(readFileSync(0, 'utf8'));
  ({ cookie, csrf } = baseline);
  check(!existsSync(tokenFile));
  const observed = await capture(baseline.projectId, baseline.approvedDigest, baseline.cardIds);
  step = 'compare committed identity, snapshot, cards, and ordered event payloads with source';
  check(JSON.stringify(observed) === JSON.stringify(baseline.state));
  console.log(`PASS: committed identity, approved snapshot, two cards and ${observed.watermark} ordered events match`);
}

function audit(dir) {
  step = 'check source and restored runtime logs for fixture credentials';
  const { setupSecret, cookie: savedCookie, csrf: savedCsrf } = JSON.parse(readFileSync(join(dir, 'baseline.json'), 'utf8'));
  const secrets = [setupSecret, savedCookie.split('=')[1], savedCsrf];
  for (const file of ['source.log', 'restored.log']) {
    const log = readFileSync(join(dir, file), 'utf8');
    check(log.includes('http://127.0.0.1:7410/setup') && log.includes('database system is shut down'));
    check(secrets.every(secret => secret && !log.includes(secret)));
  }
  console.log('PASS: setup URL and clean shutdown logged without fixture credentials');
}

try {
  if (process.argv[1] === 'seed') { check(!process.stdout.isTTY); await seed(); }
  else if (process.argv[1] === 'verify') await verify();
  else if (process.argv[2] === 'audit') audit(process.argv[3]);
  else throw new Error('unknown invocation');
} catch {
  // Avoid printing raw errors, request bodies, cookie values, database rows or file contents.
  console.error(`FAIL: ${step}`);
  process.exitCode = 1;
}
