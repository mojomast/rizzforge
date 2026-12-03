// Run only against disposable local Docker. No ports, host mounts, or external network.
// Based on test/pi-upgrade/run.mjs: keep the same production lifecycle and redaction.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { isDeepStrictEqual as equal } from 'node:util';

const origin = 'http://127.0.0.1:7410';
const pinnedSource = 'sha256:f0e8d15a55432bb2ea4cbf0a4909b7525d9dfe2818910c4c6e201febf2b9f814';
const initial = JSON.parse(readFileSync(new URL('../../contracts/examples/pi-settings.json', import.meta.url)));
const sourceInitial = JSON.parse(readFileSync(new URL('../../contracts/examples/pi-settings-pr4.json', import.meta.url)));
const prefix = `rizzforge-contributor-upgrade-${randomUUID()}`;
const containers = [], volumes = [], secrets = [];
const data = `${prefix}-data`, sockets = `${prefix}-sockets`;
const socketDir = '/run/rizzforge-pi';
const allocationLabel = 'org.rizzforge.contributor-upgrade.allocation';
const confined = ['--pull', 'never', '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges'];
const mount = (name, dst, ro = false) => `type=volume,src=${name},dst=${dst}${ro ? ',readonly' : ''}`;
let step = 'validate inputs';
let credentials, interrupted;

class ProbeFailure extends Error {}
function need(condition, message = 'assertion failed') {
  if (!condition) throw new ProbeFailure(message);
}
function docker(args, input, optional = false) {
  if (!optional) need(!interrupted, 'interrupted');
  const result = spawnSync('docker', args, { input, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 80_000 });
  if (!optional) need(result.status === 0, `Docker ${args[0]} failed`);
  return result;
}
function image(name, fallback) {
  const ref = process.env[name] ?? fallback;
  need(ref && !ref.startsWith('-'), `set ${name} to a trusted local image tag, ID or digest`);
  const meta = JSON.parse(docker(['image', 'inspect', ref]).stdout)[0];
  need(/^sha256:[0-9a-f]{64}$/.test(meta?.Id), 'could not resolve immutable image ID');
  const revision = meta.Config?.Labels?.['org.opencontainers.image.revision'];
  console.log(`${name}: ${meta.Id} ${meta.Os}/${meta.Architecture}${/^[0-9a-f]{7,64}$/.test(revision ?? '') ? ` revision=${revision}` : ''}`);
  return meta.Id;
}
function volume(name) {
  // Docker volume create reuses an existing name if present; never permit that.
  need(docker(['volume', 'ls', '--format', '{{.Name}}']).stdout.split(/\r?\n/).every(n => n !== name), 'disposable volume name already exists');
  docker(['volume', 'create', '--driver', 'local', '--label', `${allocationLabel}=${prefix}`, name]);
  need(docker(['volume', 'inspect', '--format', `{{index .Labels "${allocationLabel}"}}`, name]).stdout.trim() === prefix,
    'could not verify disposable volume ownership');
  volumes.push(name);
}
function create(name, options, imageId, command = []) {
  const id = docker(['create', '--name', name, ...confined, ...options, imageId, ...command]).stdout.trim();
  containers.push(id);
  return id;
}
async function runtime(name, imageId, withWorker = false) {
  const id = create(name, ['--stop-timeout', '60', '--mount', mount(data, '/data'),
    '-e', 'RIZZFORGE_BIND=127.0.0.1', '-e', `RIZZFORGE_ORIGIN=${origin}`,
    ...(withWorker ? ['--mount', mount(sockets, socketDir, true), '-e', 'RIZZFORGE_PI_WORKER=socket'] : [])], imageId);
  docker(['start', id]);
  const start = performance.now();
  while (performance.now() - start < 60_000) {
    const state = docker(['inspect', '--format', '{{.State.Status}}/{{.State.Health.Status}}', id]).stdout.trim();
    if (state === 'running/healthy') return id;
    need(state === 'running/starting', 'runtime did not become healthy');
    await pause(250);
  }
  throw new ProbeFailure('runtime readiness timed out');
}
function stopClean(id) {
  docker(['stop', id]);
  need(docker(['inspect', '--format', '{{.State.Status}}/{{.State.ExitCode}}/{{.State.OOMKilled}}', id]).stdout.trim() === 'exited/0/false',
    'production entrypoint did not exit cleanly');
}
function checkClusterStopped(imageId) {
  const inspect = create(`${prefix}-pg-check`, ['--mount', mount(data, '/data', true),
    '-e', 'LC_ALL=C', '--entrypoint', 'pg_controldata'], imageId, ['/data/postgres']);
  const report = docker(['start', '-a', inspect]).stdout;
  need(/^Database cluster state:\s+shut down\s*$/m.test(report), 'source PostgreSQL cluster did not shut down cleanly');
}
function auditLogs(...ids) {
  for (const id of ids) {
    const { stdout, stderr } = docker(['logs', id]);
    need(!secrets.some(secret => (stdout + stderr).includes(secret)), 'fixture credential appeared in runtime logs');
  }
}

// Send credential-bearing request arguments over stdin only. Neither the raw
// response nor stderr is printed. The exec client has container-local loopback.
const requestScript = `
  import { readFileSync } from 'node:fs';
  const { path, headers, body, method } = JSON.parse(readFileSync(0, 'utf8'));
  const r = await fetch('http://127.0.0.1:7410' + path, {
    method, headers, body, redirect: 'error', signal: AbortSignal.timeout(12000),
  });
  console.log(JSON.stringify({ status: r.status, cookies: r.headers.getSetCookie(), body: await r.text() }));
`;
function call(id, label, status, path, body, { anonymous = false } = {}) {
  step = label;
  need(/^\/(internal|api)\//.test(path), 'invalid fixture path');
  const headers = { origin };
  if (!anonymous && credentials) headers.cookie = credentials.cookie;
  if (body !== undefined) {
    headers['idempotency-key'] = randomUUID();
    headers['content-type'] = 'application/json';
    if (!anonymous && credentials) headers['x-csrf-token'] = credentials.csrf;
  }
  const { stdout } = docker(['exec', '-i', id, 'node', '--input-type=module', '-e', requestScript], JSON.stringify({
    path, headers, method: body === undefined ? 'GET' : 'POST', body: JSON.stringify(body),
  }));
  const reply = JSON.parse(stdout);
  need(reply.status === status, `expected HTTP ${status}, got ${reply.status}`);
  return { ...reply, body: JSON.parse(reply.body) };
}
const get = (id, label, path) => call(id, label, 200, path).body;
const post = (id, label, path, body, status = 201) => call(id, label, status, path, body).body;
// Mirror the snapshot digest's recursive JSON key ordering, independently of the server.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
const digest = value => createHash('sha256').update(canonical(value)).digest('hex');
const scopedId = value => (typeof value === 'string' && /^[\w-]+$/.test(value) ? value : null);

function seedProject(source) {
  step = 'read fixture setup token privately';
  const setupSecret = docker(['exec', source, 'cat', '/data/setup-token']).stdout.trim();
  need(setupSecret.length > 0, 'missing setup credential');
  secrets.push(setupSecret);
  const setup = call(source, 'redeem setup token on old preview', 201, '/internal/setup', {
    setupSecret, displayName: 'Synthetic owner', projectName: 'Synthetic dusk garden',
  }, { anonymous: true });
  const cookie = /^rizzforge_session=([A-Za-z0-9_-]{43});/.exec(setup.cookies[0]);
  const csrf = setup.body.csrf;
  need(setup.cookies.length === 1 && cookie && typeof csrf === 'string' && csrf.length > 0, 'expected setup session material');
  secrets.push(cookie[1], csrf);
  credentials = { cookie: cookie[0].slice(0, -1), csrf };
  const { actor } = get(source, 'capture original authenticated session', '/internal/session');
  const projectId = scopedId(actor.projectId);
  need(actor.role === 'owner' && projectId, 'expected original project owner');
  const base = `/internal/projects/${projectId}`, api = `/api/v1/projects/${projectId}`;
  post(source, 'seed actual sample through old preview', `${base}/sample`, {});
  const view = get(source, 'read old sample draft', `${base}/view`);
  need(view.fixture === true && view.specification.state === 'draft', 'expected unapproved sample');
  const spec = post(source, 'approve original specification in old preview', `${api}/specifications/brief/approve`, {
    expectedRevision: view.specification.revision, snapshotDigest: view.specification.digest,
  });
  need(spec.state === 'approved' && spec.digest === view.specification.digest && /^[0-9a-f]{64}$/.test(spec.digest), 'expected approved content digest');
  const history = `${base}/snapshots/${spec.digest}`;
  const snapshot = get(source, 'capture original immutable snapshot', history);
  const { approvedAt, approver, ...content } = snapshot;
  need(digest(content) === spec.digest && approver === actor.actorId && Number.isFinite(Date.parse(approvedAt)), 'snapshot did not match approval');
  const proposal = post(source, 'open real old deterministic fixture proposal', `${base}/propose`, {
    artifactId: 'field_note', expectedRevision: spec.revision,
  });
  const pending = get(source, 'capture persisted open proposal and approved baseline', `${base}/view`);
  need(scopedId(proposal.id) && proposal.state === 'open' && proposal.changes[0]?.type === 'derive_requirement' &&
    proposal.changes[0]?.provider === 'deterministic-fixture' && equal(proposal.sourceIds, ['field_note']) &&
    equal(pending.proposals, [proposal]) && equal(pending.specification, spec), 'expected persisted fixture proposal without a spec edit');
  return { actor, base, spec, snapshot, history, proposal, pending };
}

async function seedConfiguredJob(id, old) {
  const base = `${old.base}/pi`;
  const selected = ['quiet_path', 'field_check'].map(id => ({ id, revision: old.pending.artifacts.find(a => a.id === id)?.revision }));
  need(selected.every(item => Number.isInteger(item.revision)), 'missing sample requirement or criterion');
  const prompt = 'Clarify how visitors can find each path marker at dusk.';
  const providerId = 'atlas-test', modelId = 'atlas-small-v1';
  const settings = get(id, 'read current owner Pi configuration', `${base}/settings`);
  need(equal(settings, sourceInitial), 'PR #4 Pi configuration was not pristine');
  const saved = post(id, `save keyless ${providerId} profile`, `${base}/profiles`, {
    expectedRevision: settings.revision, providerId, modelId, credential: { action: 'unchanged' },
  }, 200);
  const profile = saved.profiles.find(p => p.providerId === providerId && p.modelId === modelId);
  const profileId = scopedId(profile?.id);
  need(profileId && profile.credentialState === 'none', 'profile was not a keyless sandbox');
  const checked = post(id, `locally check ${providerId}`, `${base}/profiles/${profileId}/check`, {
    expectedRevision: saved.revision, profileRevision: profile.revision,
  }, 200);
  const verified = checked.profiles.find(p => p.id === profileId);
  need(verified?.checkState === 'test_ok', 'profile did not pass synthetic check');
  const active = post(id, `select ${providerId} explicitly`, `${base}/selection`, {
    expectedRevision: checked.revision, mode: 'test', profileId, profileRevision: verified.revision,
  }, 200);
  need(active.mode === 'test' && active.activeProfileId === profileId && active.liveEnabled === false, 'wrong effective profile');
  const queued = post(id, `invoke configured ${providerId} job`, `${base}/invocations`, {
    expectedRevision: active.revision, selected, prompt,
  }, 202);
  const jobId = scopedId(queued.id);
  const binding = { mode: 'test', providerId, modelId, profileId, profileRevision: verified.revision,
    credentialVersion: verified.credentialVersion, configRevision: active.revision };
  const sameBinding = job => Object.entries(binding).every(([key, value]) => job?.[key] === value);
  need(jobId && queued.state === 'queued' && queued.accounting === 'reserved_test' && sameBinding(queued) && equal(queued.selected, selected), 'job did not reserve the selected synthetic configuration');
  const start = performance.now();
  let finished;
  while (performance.now() - start < 45_000) {
    const updated = get(id, `observe configured ${providerId} job`, `${base}/invocations/${jobId}`);
    need(sameBinding(updated) && equal(updated.selected, selected), 'job binding changed while processing');
    if (updated.state === 'proposed') { finished = updated; break; }
    need(['queued', 'running'].includes(updated.state), 'configured job ended without a proposal');
    await pause(250);
  }
  need(finished?.accounting === 'settled_test' && scopedId(finished.proposalId), 'configured job did not settle into a proposal');
  const updated = get(id, 'verify test proposal provenance and no semantic auto-apply', `${old.base}/view`);
  const testProposal = updated.proposals.find(item => item.id === finished.proposalId);
  need(testProposal?.state === 'open' && testProposal.changes.length === 1 && testProposal.changes[0].type === 'set_requirement' &&
    equal(testProposal.changes[0].provenance, { ...binding, invocationId: jobId }) &&
    equal(testProposal.sourceIds, ['quiet_path']) && equal(testProposal.baseRevisions, selected) &&
    equal(testProposal.changes[0].value.acceptanceIds, ['field_check']) && equal(updated.specification, old.spec) &&
    equal(updated.pi, { mode: 'test', revision: active.revision, providerId, modelId }) &&
    updated.proposals.length === 2 && equal(updated.proposals.find(item => item.id === old.proposal.id), old.proposal),
    'configured proposal was not distinguishable from a legacy fixture or automatically edited the draft');
  const jobs = get(id, 'capture settled job history distinct from legacy proposal', `${base}/invocations`);
  need(equal(jobs, { items: [finished] }), 'source job history differs from settled job');
  need(equal(get(id, 'capture persisted active settings revision and model', `${base}/settings`), active), 'source settings changed after the job');
  need(equal(get(id, 'reopen historical snapshot after configured job', old.history), old.snapshot), 'configured job mutated old snapshot');
  return { ...old, settings: active, job: finished, jobs, view: updated };
}

function assertPreserved(id, old, afterPost = false) {
  const { actor } = get(id, 'reuse original session without login or setup', '/internal/session');
  need(equal(actor, old.actor), 'session principal changed');
  const { base, jobs, job } = old;
  const settings = get(id, 'read preserved active settings before any Pi write', `${base}/pi/settings`);
  need(equal(settings, { ...old.settings, catalog: initial.catalog }), 'active profile, model or settings revision changed, or catalog is incorrect');
  const view = get(id, 'compare preserved specification and both open proposals', `${base}/view`);
  need(equal(view.pi, old.view.pi) && equal(view.specification, old.spec) && equal(view.proposals, old.view.proposals) &&
    equal(view.artifacts, old.view.artifacts) && equal(view.edges, old.view.edges) &&
    (afterPost || view.revision === old.view.revision), 'upgrade or conversation changed the project baseline');
  need(equal(get(id, 'reopen original approved digest', old.history), old.snapshot), 'approved snapshot changed');
  need(equal(get(id, 'reread original Pi job', `${base}/pi/invocations/${job.id}`), job), 'original job changed');
  need(equal(get(id, 'reread original Pi history', `${base}/pi/invocations`), jobs), 'original job history changed');
}

function startSharedThread(id, old) {
  const path = `${old.base}/conversation`;
  const before = get(id, 'open the shared conversation after upgrade', path);
  need(Number.isInteger(before.revision) && equal(before.messages, []) && before.interview === null && before.turn === null &&
    equal(before.capabilities, { post: true, facilitate: true }), 'expected an empty shared thread with owner capabilities');
  const text = 'Team, let’s review how visitors find the path at dusk.';
  const thread = post(id, 'start the shared thread with an ordinary team message', `${path}/action`, { kind: 'post', text }, 200);
  const message = thread.messages[0];
  need(thread.revision === before.revision + 1 && thread.messages.length === 1 && scopedId(message?.id) && message.seq === 1 &&
    message.authorId === old.actor.actorId && message.authorName === 'Synthetic owner' && message.kind === 'team' && message.text === text &&
    equal(message.sourceIds, []) && Number.isFinite(Date.parse(message.at)) && thread.turn === null && thread.interview === null,
    'plain team post had incorrect attribution, content or scheduling state');
  need(equal(get(id, 'reread persisted shared thread', path), thread), 'shared thread did not persist');
}

function initSockets(imageId) {
  const init = create(`${prefix}-socket-init`, ['--user', '0:0', '--cap-add', 'CHOWN', '--mount', mount(sockets, socketDir),
    '--entrypoint', 'sh'], imageId, ['-ec', `chown 0:0 ${socketDir}; chmod 0700 ${socketDir}; chown 999:999 ${socketDir}`]);
  docker(['start', '-a', init]);
}

async function startWorker(imageId) {
  const worker = create(`${prefix}-worker`, ['--user', '999:999', '--read-only', '--mount', mount(sockets, socketDir),
    '--pids-limit', '64', '--memory', '384m', '--cpus', '1',
    '--entrypoint', 'node'], imageId, ['--max-old-space-size=160', 'apps/planner/test-worker/server.mjs']);
  docker(['start', worker]);
  const wait = performance.now();
  for (;;) {
    need(docker(['inspect', '--format', '{{.State.Status}}', worker]).stdout.trim() === 'running', 'worker did not stay running');
    if (docker(['exec', worker, 'test', '-S', `${socketDir}/worker.sock`], undefined, true).status === 0) break;
    need(performance.now() - wait < 15_000, 'worker socket readiness timed out');
    await pause(250);
  }
  return worker;
}

async function main() {
  const sourceOnly = process.argv[2] === '--source-only';
  need(process.argv.length === (sourceOnly ? 3 : 2), 'usage: node test/contributor-upgrade/run.mjs [--source-only]');
  const sourceImage = image('RIZZFORGE_OLD_IMAGE', 'rizzforge:pi-final');
  need(sourceImage === pinnedSource, 'source image is not the recorded PR #4 image');
  const candidateImage = sourceOnly ? null : image('RIZZFORGE_NEW_IMAGE');
  need(candidateImage !== sourceImage, 'candidate must differ from PR #4 preview');

  step = 'allocate pristine volumes and start a networkless source worker';
  volume(data);
  volume(sockets);
  initSockets(sourceImage);
  const worker = await startWorker(sourceImage);
  step = 'start shipped PR #4 runtime';
  const source = await runtime(`${prefix}-old`, sourceImage, true);
  const old = await seedConfiguredJob(source, seedProject(source));
  step = 'stop source and check PostgreSQL shutdown';
  stopClean(source);
  checkClusterStopped(sourceImage);
  docker(['stop', worker]);
  auditLogs(source, worker);
  console.log('PASS: PR #4 owner, approved snapshot, open fixture proposal, selected test profile/model and settled job/proposal/history; clean PostgreSQL stop');
  console.log('PASS: no fixture credentials in PR #4 runtime or worker logs');
  if (sourceOnly) return console.log('SOURCE ONLY: candidate checks were not run');

  // No worker is needed to read persisted Pi state or post an ordinary team message.
  step = 'start candidate on the identical cleanly stopped data volume';
  const candidate = await runtime(`${prefix}-new`, candidateImage);
  assertPreserved(candidate, old);
  console.log('PASS: original session, settings revision/model, approved digest/snapshot and both proposals plus job/history survived the same-volume upgrade');
  startSharedThread(candidate, old);
  assertPreserved(candidate, old, true);
  console.log('PASS: owner started and reread the shared thread; no Pi turn or change to the pre-upgrade baseline');
  step = 'stop candidate and audit fixture material';
  stopClean(candidate);
  auditLogs(candidate);
  console.log('PASS: candidate stopped cleanly; no fixture credentials in runtime logs');
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { interrupted = true; });
try {
  await main();
} catch (error) {
  // JSON/transport errors can contain raw credential-bearing response text.
  console.error(`FAIL: ${step}${error instanceof ProbeFailure ? `: ${error.message}` : ': unexpected parse or transport failure'}`);
  process.exitCode = 1;
} finally {
  const removedContainers = containers.reverse().map(id => docker(['rm', '-fv', id], undefined, true).status === 0);
  const removedVolumes = volumes.reverse().map(name => docker(['volume', 'rm', name], undefined, true).status === 0);
  if (![...removedContainers, ...removedVolumes].every(Boolean)) {
    console.error(`FAIL: clean up disposable resources prefixed ${prefix}`);
    process.exitCode = 1;
  }
}
