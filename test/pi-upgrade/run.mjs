// Run only against disposable local Docker. No ports, host mounts, or external network.
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { isDeepStrictEqual as equal } from 'node:util';

const origin = 'http://127.0.0.1:7410';
const initial = JSON.parse(readFileSync(new URL('../../contracts/examples/pi-settings.json', import.meta.url)));
const prefix = `rizzforge-pi-upgrade-${randomUUID()}`;
const containers = [], volumes = [], secrets = [];
const data = `${prefix}-data`, sockets = `${prefix}-sockets`;
const socketDir = '/run/rizzforge-pi';
const allocationLabel = 'org.rizzforge.pi-upgrade.allocation';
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
function image(name) {
  const ref = process.env[name];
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

function seed(source) {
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
  return { actor, base, api, spec, snapshot, history, proposal, pending };
}

function assertUpgrade(id, old) {
  const { base, api, spec, snapshot, history, proposal, pending } = old;
  const { actor } = get(id, 'reuse original session without login or setup', '/internal/session');
  need(equal(actor, old.actor), 'session principal changed');
  const settings = get(id, 'read implicit demo settings before any Pi write', `${base}/pi/settings`);
  need(equal(settings, initial), 'old volume did not start in implicit demo');
  const view = get(id, 'compare upgraded approved specification and open proposal', `${base}/view`);
  need(equal(view.pi, { mode: 'demo', revision: initial.revision, providerId: null, modelId: null }) &&
    equal(view.specification, spec) && view.revision === pending.revision && equal(view.proposals, [proposal]) &&
    equal(view.artifacts, pending.artifacts) && equal(view.edges, pending.edges), 'upgrade changed persisted project baseline');
  need(equal(get(id, 'reopen old approved digest after upgrade', history), snapshot), 'snapshot changed on upgrade');
  need(equal(get(id, 'legacy fixture did not backfill a configured job', `${base}/pi/invocations`), { items: [] }), 'unexpected configured job history');
  const applied = post(id, 'human applies the identical pre-upgrade fixture proposal', `${api}/proposals/${proposal.id}/apply`, {
    expectedRevision: proposal.revision, baseRevisions: proposal.baseRevisions,
  });
  need(equal(applied, { ...proposal, state: 'accepted', revision: proposal.revision + 1 }), 'legacy proposal was not accepted unchanged');
  const changed = get(id, 'read legacy apply result on upgraded preview', `${base}/view`);
  const derived = changed.artifacts.find(item => item.type === 'requirement' && equal(item.provenanceIds, proposal.sourceIds));
  need(changed.specification.state === 'draft' && changed.specification.digest !== spec.digest && derived &&
    changed.edges.some(edge => edge.from === derived.id && edge.to === 'field_note' && edge.type === 'derived_from'), 'legacy proposal did not derive a sourced requirement');
  need(equal(get(id, 'reopen old digest after applying old proposal', history), snapshot), 'legacy apply mutated history');
  console.log('PASS: existing owner, implicit demo, approved baseline, and original open proposal survived the same-volume upgrade');
  return changed;
}

async function assertConfiguredJobs(id, old, view) {
  const base = `${old.base}/pi`;
  const selected = ['quiet_path', 'field_check'].map(id => ({ id, revision: view.artifacts.find(a => a.id === id)?.revision }));
  need(selected.every(item => Number.isInteger(item.revision)), 'missing sample requirement or criterion');
  const prompt = 'Clarify how visitors can find each path marker at dusk.';
  const jobs = [];
  for (const [providerId, modelId] of [['atlas-test', 'atlas-small-v1'], ['cedar-test', 'cedar-planner-v1']]) {
    const settings = get(id, 'read current owner Pi configuration', `${base}/settings`);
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
      equal(testProposal.sourceIds, ['quiet_path']) && equal(testProposal.baseRevisions,selected) &&
      equal(testProposal.changes[0].value.acceptanceIds,['field_check']) && equal(updated.specification, view.specification),
    'configured proposal was not distinguishable from a legacy fixture or automatically edited the draft');
    jobs.push(finished);
  }
  const list = get(id, 'distinguish both configured jobs from the legacy proposal', `${base}/invocations`);
  need(jobs[0].id !== jobs[1].id && jobs[0].proposalId !== jobs[1].proposalId && equal(list.items, jobs.toReversed()), 'job history lost a pinned model binding or included the demo');
  need(equal(get(id, 'reopen historical snapshot after both configured jobs', old.history), old.snapshot), 'configured jobs mutated old snapshot');
  console.log('PASS: two configured jobs settled with distinct pinned model provenance; legacy proposal was not job history');
}

async function assertGoSettings(id, { base }) {
  const path = `${base}/pi`;
  const prior = get(id, 'read active test configuration before saving Go', `${path}/settings`);
  const list = get(id, 'read existing test job history before selecting Go', `${path}/invocations`);
  const pair = { providerId: 'opencode-go', modelId: 'kimi-k3' };
  const input = { expectedRevision: prior.revision, ...pair };
  const rejected = post(id, 'reject any credential field at the Go HTTP boundary', `${path}/profiles`,
    { ...input, credential: { action: 'unchanged' } }, 422);
  need(rejected.code === 'invalid_fields', 'Go profile did not reject credential input');
  const saved = post(id, 'save Go without a credential over HTTP', `${path}/profiles`, input, 200);
  const profile = saved.profiles.find(p => p.providerId === pair.providerId);
  const profileId = scopedId(profile?.id);
  need(profileId && saved.revision === prior.revision + 1 && saved.mode === prior.mode && saved.activeProfileId === prior.activeProfileId &&
    equal(profile, { id: profileId, revision: 1, ...pair, credentialState: 'broker_managed', credentialVersion: 0,
      checkState: 'unchecked', entitlementState: 'not_verified' }), 'Go save changed selection or returned unexpected profile fields');
  const binding = { expectedRevision: saved.revision, profileRevision: profile.revision };
  // The check limiter is shared with the preceding test-profile checks.
  await pause(1050);
  const checked = post(id, 'check Go locally over HTTP', `${path}/profiles/${profileId}/check`, binding, 200);
  need(equal(checked, { ...saved, profiles: saved.profiles.map(p => p.id === profileId ? { ...p, checkState: 'local_only' } : p) }),
    'Go check did not report local-only readiness');
  const activated = post(id, 'select Go over HTTP without provider access', `${path}/selection`, { ...binding, mode: 'go', profileId }, 200);
  need(equal(activated, { ...checked, mode: 'go', revision: checked.revision + 1, activeProfileId: profileId }), 'unexpected Go selection response');
  const studio = get(id, 'read safe Go projection in Studio', `${base}/view`);
  need(equal(studio.pi, { mode: 'go', revision: activated.revision, ...pair }) && studio.capabilities.pi === 'go',
    'Studio did not report the active Go model');
  const denied = post(id, 'refuse legacy planning in Go mode', `${path}/invocations`,
    { expectedRevision: activated.revision, selected: list.items[0].selected, prompt: 'Synthetic test planning request.' }, 409);
  need(['pi_live_not_approved', 'pi_go_legacy_job'].includes(denied.code) &&
    equal(get(id, 'compare legacy history after Go activation', `${path}/invocations`), list), 'Go changed legacy job history');
  const conversation = `${base}/conversation`;
  const before = get(id, 'read conversation before Go Ask without access', conversation);
  const ask = post(id, 'refuse Go Ask without operator access rather than falling back', `${conversation}/action`,
    { kind: 'ask', text: 'What should the team review next?' }, 503);
  need(ask.code === 'pi_go_grant_unavailable' && equal(get(id, 'confirm failed Ask published no turn or message', conversation), before),
    'unprovisioned Go Ask did not fail closed');
  console.log('PASS: credential-free Go save, local check, explicit activation and safe Studio view through the networkless production API; legacy job and unprovisioned Ask refused');
  return activated;
}

async function main() {
  const sourceOnly = process.argv[2] === '--source-only';
  need(process.argv.length === (sourceOnly ? 3 : 2), 'usage: node test/pi-upgrade/run.mjs [--source-only]');
  const sourceImage = image('RIZZFORGE_OLD_IMAGE');
  const newImage = sourceOnly ? null : image('RIZZFORGE_NEW_IMAGE');
  need(newImage !== sourceImage, 'candidate must differ from old preview');
  const workerImage = !sourceOnly && process.env.RIZZFORGE_PI_WORKER_IMAGE ? image('RIZZFORGE_PI_WORKER_IMAGE') : newImage;
  step = 'allocate pristine data and start the shipped source runtime';
  volume(data);
  const source = await runtime(`${prefix}-old`, sourceImage);
  const old = seed(source);
  step = 'stop source and check PostgreSQL shutdown';
  stopClean(source);
  checkClusterStopped(sourceImage);
  auditLogs(source);
  console.log('PASS: old preview setup, sample, approval, open proposal and clean PostgreSQL stop');
  if (sourceOnly) return console.log('SOURCE ONLY: candidate checks were not run');

  step = 'start a networkless worker on a private socket volume';
  volume(sockets);
  const init = create(`${prefix}-socket-init`, ['--user', '0:0', '--cap-add', 'CHOWN', '--mount', mount(sockets, socketDir),
    '--entrypoint', 'sh'], newImage, ['-ec', `chown 0:0 ${socketDir}; chmod 0700 ${socketDir}; chown 999:999 ${socketDir}`]);
  docker(['start', '-a', init]);
  const worker = create(`${prefix}-worker`, ['--user', '999:999', '--read-only', '--mount', mount(sockets, socketDir),
    '--pids-limit', '64', '--memory', '384m', '--cpus', '1',
    '--entrypoint', 'node'], workerImage, ['--max-old-space-size=160', 'apps/planner/test-worker/server.mjs']);
  docker(['start', worker]);
  const wait = performance.now();
  for (;;) {
    need(docker(['inspect', '--format', '{{.State.Status}}', worker]).stdout.trim() === 'running', 'worker did not stay running');
    if (docker(['exec', worker, 'test', '-S', `${socketDir}/worker.sock`], undefined, true).status === 0) break;
    need(performance.now() - wait < 15_000, 'worker socket readiness timed out');
    await pause(250);
  }
  step = 'start candidate on the identical cleanly stopped data volume';
  const candidate = await runtime(`${prefix}-new`, newImage, true);
  const view = assertUpgrade(candidate, old);
  await assertConfiguredJobs(candidate, old, view);
  const activeGo = await assertGoSettings(candidate, old);
  step = 'restart candidate on the same data volume';
  stopClean(candidate);
  const restarted = await runtime(`${prefix}-restarted`, newImage, true);
  need(equal(get(restarted, 'verify Go selection and check survive production restart', `${old.base}/pi/settings`), activeGo), 'Go settings changed across restart');
  step = 'stop candidate and audit fixture material';
  stopClean(restarted);
  docker(['stop', worker]);
  auditLogs(source, candidate, restarted, worker);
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
  const removedContainers = containers.toReversed().map(id => docker(['rm', '-fv', id], undefined, true).status === 0);
  const removedVolumes = volumes.toReversed().map(name => docker(['volume', 'rm', name], undefined, true).status === 0);
  if (![...removedContainers, ...removedVolumes].every(Boolean)) {
    console.error(`FAIL: clean up disposable resources prefixed ${prefix}`);
    process.exitCode = 1;
  }
}
