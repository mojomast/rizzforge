import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { get } from 'node:http';
import { createRequire } from 'node:module';
import { check, enrollDevice, expectReply, fixtureClients } from '../e2e/device-helper.mjs';
import { containsKnownMaterial, fingerprint } from './scan.mjs';
import { issueCredential } from '/app/apps/api/identity/session.mjs';
import { transaction } from '/app/apps/api/store.mjs';

const { Pool } = createRequire('/app/package.json')('pg');
const origin = 'http://127.0.0.1:7410';
const clients = fixtureClients(origin);
const inventory = new Map();
const remember = (value) => {
  const material = /^[A-Za-z0-9_-]+$/.test(value) ? value : JSON.parse(value).at(-1);
  check(typeof material === 'string' && /^[A-Za-z0-9_-]+$/.test(material) && [43, 64, 86].includes(material.length), 'known fixture material format');
  const digest = fingerprint(material);
  inventory.set(digest, { digest, size: material.length });
  return value;
};
const human = reply => {
  const client = clients.human(reply);
  remember(reply.headers.getSetCookie()[0].split(';', 1)[0].split('=')[1]);
  remember(reply.body.csrf);
  return client;
};
const agent = token => clients.agent(remember(token));
const { anonymous } = clients;
const db = user => new Pool({ host: '/run/rizzforge-pg', database: 'rizzforge', user, max: 1,
  application_name: `rizzforge-a09-probe-${user}`, connectionTimeoutMillis: 4000 });
const runtime = db('rizzforge'), admin = db('rizzforge_admin');
const report = message => console.error(`PASS: ${message}`);
const clean = (label, value) => check(!containsKnownMaterial(JSON.stringify(value), [...inventory.values()]), label);

// There is one installation owner slot. A proves setup and full enrollment;
// B starts with synthetic identity rows, not a second setup/installation.
async function provisionB() {
  const owner = { actorId: randomUUID(), deviceId: randomUUID(), workspaceId: randomUUID(), projectId: randomUUID(),
    displayName: 'Fixture B owner', actorType: 'human', role: 'owner' };
  const observer = { actorId: randomUUID(), deviceId: randomUUID(), actorType: 'agent', role: 'observer', displayName: 'Fixture B observer' };
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const der = publicKey.export({ format: 'der', type: 'spki' });
  const { workspaceId, projectId } = owner;
  const name = 'Fixture B project';
  const issued = await transaction(admin, async client => {
    await client.query('INSERT INTO identity_workspaces(id,name) VALUES ($1,$2)', [workspaceId, 'Fixture B workspace']);
    await client.query('INSERT INTO identity_projects(id,workspace_id,name) VALUES ($1,$2,$3)', [projectId, workspaceId, name]);
    for (const item of [owner, observer]) {
      await client.query(`INSERT INTO identity_actors(id,workspace_id,project_id,display_name,actor_type,role)
        VALUES ($1,$2,$3,$4,$5,$6)`, [item.actorId, workspaceId, projectId, item.displayName, item.actorType, item.role]);
    }
    await client.query(`INSERT INTO identity_devices(id,workspace_id,actor_id,activated_at,application_key,application_fingerprint)
      VALUES ($1,$2,$3,clock_timestamp(),NULL,NULL),($4,$2,$5,clock_timestamp(),$6,$7)`,
    [owner.deviceId, workspaceId, owner.actorId, observer.deviceId, observer.actorId, der.toString('base64url'), fingerprint(der)]);
    return issueCredential({ client }, owner);
  });
  const challenge = async () => {
    const { challenge } = await anonymous.expect('B device challenge', 200, '/internal/device-challenges', { deviceId: observer.deviceId });
    return { deviceId: observer.deviceId, possessionProof: remember(sign(null, Buffer.from(remember(challenge)), privateKey).toString('base64url')) };
  };
  return { ...owner, name, owner: human({ body: issued.body, headers: new Headers(issued.headers) }), observer, challenge };
}

const stageTenant = (data, owner) => ({ ...data, owner, api: `/api/v1/projects/${data.projectId}`, internal: `/internal/projects/${data.projectId}` });
const view = t => t.owner.expect('Studio view', 200, `${t.internal}/view`);
const note = (t, value, key) => t.owner.expect('create note', 201, `${t.internal}/notes`, value, { key });
const revoke = (t, deviceId, status, code) => t.owner.expect('device revoke', status, `/internal/devices/${deviceId}/revoke`, {}, { code });
const backendIDs = async () => (await admin.query(`SELECT pid,usename FROM pg_stat_activity
  WHERE application_name='rizzforge-a09-http' ORDER BY pid`)).rows;

async function openStream(client, t, after) {
  const res = await client.request('open event stream', `${t.api}/events`, undefined, { headers: { 'last-event-id': after }, timeout: 15000 });
  check(res.status === 200 && res.headers.get('content-type') === 'text/event-stream', 'expected SSE response');
  const reader = res.body.getReader(), decode = new TextDecoder();
  let data = '';
  async function frame() {
    while (!data.includes('\n\n')) {
      const { done, value } = await reader.read();
      if (done) { check(data.length === 0, 'SSE closed within a frame'); return null; }
      data += decode.decode(value, { stream: true });
      check(data.length <= 64 * 1024, 'SSE frame exceeds fixture limit');
    }
    const end = data.indexOf('\n\n');
    const line = data.slice(0, end);
    data = data.slice(end + 2);
    if (line === ': heartbeat') return 'heartbeat';
    const match = /^id: (\d+)\nevent: ([\w.]+)\ndata: (.+)$/.exec(line);
    check(Boolean(match), 'SSE frame format');
    const event = JSON.parse(match[3]);
    check(match[1] === event.sequence && match[2] === event.type, 'SSE envelope consistency');
    check(event.workspaceId === t.workspaceId && event.projectId === t.projectId, 'SSE event belongs to requested scope');
    return event;
  }
  return { frame, async next() {
    let value;
    do { value = await frame(); } while (value === 'heartbeat');
    return value;
  }, close: () => reader.cancel().catch(() => {}) };
}

let phase;
const opened = [];
try {
  phase = 'runtime and migration SQL roles';
  const roles = (await admin.query(`SELECT rolname,rolsuper,rolbypassrls FROM pg_roles
    WHERE rolname IN ('rizzforge','rizzforge_admin') ORDER BY rolname`)).rows;
  check(roles.length === 2 && roles.every(r => !r.rolsuper && !r.rolbypassrls), 'production SQL roles are constrained');
  const { rows: [grants] } = await runtime.query(`SELECT current_user AS role,
    pg_has_role('rizzforge_admin','MEMBER') AS admin_membership,
    has_schema_privilege('public','CREATE') AS schema_create,
    has_table_privilege('identity_audit','SELECT') AS audit_read,
    has_table_privilege('identity_audit','INSERT') AS audit_insert,
    has_table_privilege('identity_owner_recovery','INSERT') AS recovery_insert`);
  check(grants.role === 'rizzforge' && !grants.admin_membership && !grants.schema_create &&
    !grants.audit_read && grants.audit_insert && !grants.recovery_insert, 'runtime SQL grants');
  const owned = (await admin.query(`SELECT relname,pg_get_userbyid(relowner) AS owner,relrowsecurity,relforcerowsecurity
    FROM pg_class WHERE relnamespace='public'::regnamespace AND relname IN ('rf_project','rf_event','rf_receipt')`)).rows;
  check(owned.length === 3 && owned.every(r => r.owner === 'rizzforge_admin' && r.relrowsecurity && r.relforcerowsecurity), 'migration ownership and forced RLS');
  report(phase);

  phase = 'provisioning and switched credential issuance';
  const setupBody = {
    setupSecret: remember((await readFile('/data/setup-token', 'utf8')).trim()), displayName: 'Fixture A owner', projectName: 'Fixture A project',
  };
  const setup = await anonymous.send('image setup', '/internal/setup', setupBody);
  expectReply(setup, 201, 'image setup');
  await anonymous.expect('setup credential is spent', 409, '/internal/setup', setupBody, { code: 'setup_already_completed' });
  const a = stageTenant({ ...setup.body.actor, name: 'Fixture A project' }, human(setup));
  const bSeed = await provisionB();
  const b = stageTenant(bSeed, bSeed.owner);
  const original = await backendIDs();
  check(original.length === 1 && original[0].usename === 'rizzforge', 'one runtime HTTP backend before serial switch');
  const { instanceFingerprint } = await anonymous.expect('enrollment protocol', 200, '/enroll/v1/protocol');
  const design = { purpose: 'agent_device', role: 'observer', displayName: 'Scoped A observer' };
  const bProof = await b.challenge();
  const aAgent = await enrollDevice({ ...clients, agent, human, remember }, a.owner, instanceFingerprint, design);
  const bToken = (await anonymous.expect('exchange B proof', 200, '/internal/agent-credential', bProof)).accessToken;
  const bAgent = agent(bToken);
  const bMe = await bAgent.expect('identify B credential', 200, '/api/v1/me');
  check(aAgent.me.workspaceId === a.workspaceId && bMe.workspaceId === b.workspaceId &&
    bMe.deviceId === b.observer.deviceId && bMe.actorId === b.observer.actorId, 'each credential is bound to its fixture');
  check([aAgent.me, bMe].every(me => me.actorType === 'agent' && me.scopes.join() === 'workspace:read'), 'observer credentials are read-only');
  report(phase);

  phase = 'alternating REST, same artifact ID and idempotency key';
  await a.owner.expect('seed A', 201, `${a.internal}/sample`, {});
  await b.owner.expect('seed B', 201, `${b.internal}/sample`, {});
  const av = await view(a), bv = await view(b);
  const nv = (v, suffix) => ({ expectedRevision: v.revision, title: 'Synthetic note', text: `Fixture ${suffix} note body` });
  const ax = nv(av, 'A'), bx = nv(bv, 'B'), key = randomUUID();
  const an = await note(a, ax, key), bn = await note(b, bx, key);
  check(an.id !== bn.id && (await note(a, ax, key)).id === an.id && (await note(b, bx, key)).id === bn.id, 'receipts are independent and replay locally');
  const pairs = [[a, aAgent.client, b, bn], [b, bAgent, a, an], [a, aAgent.client, b, bn]];
  for (const [t, reader, other, foreign] of pairs) {
    const { actor } = await t.owner.expect('read current browser session', 200, '/internal/session');
    check(actor.actorId === t.actorId && actor.workspaceId === t.workspaceId && actor.projectId === t.projectId, 'active cookie resolves to its scoped owner');
    const projects = await reader.expect('list scoped projects', 200, '/api/v1/projects');
    check(projects.items.length === 1 && projects.items[0].id === t.projectId && projects.items[0].name === t.name, 'project list belongs to active credential');
    const marker = await reader.expect('read same marker ID locally', 200, `${t.api}/artifacts/marker`);
    check(marker.id === 'marker' && marker.content.author === t.actorId, 'shared marker identifier resolves locally');
    await reader.expect('deny foreign project artifact read', 404, `${other.api}/artifacts/marker`, undefined, { code: 'project_not_found' });
    await reader.expect('deny foreign artifact ID under own project', 404, `${t.api}/artifacts/${foreign.id}`, undefined, { code: 'not_found' });
    await reader.expect('observer cannot invite', 403, '/api/v1/invitations', {
      ...design, expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    }, { code: 'owner_required' });
    await reader.expect('deny foreign event stream', 404, `${other.api}/events`, undefined, { code: 'project_not_found' });
  }
  for (const [t, mine, theirs] of [[a, aAgent.me, bMe], [b, bMe, aAgent.me]]) {
    const { items } = await t.owner.expect('list devices in current tenant', 200, '/internal/devices');
    check(items.some(x => x.deviceId === mine.deviceId) && !items.some(x => x.deviceId === theirs.deviceId), 'device list stays tenant-scoped');
    await revoke(t, theirs.deviceId, 404, 'device_not_found');
  }
  const current = await backendIDs();
  check(current.length === 1 && current[0].pid === original[0].pid && current[0].usename === 'rizzforge', 'serial requests reused the same runtime PG backend');
  report(phase);

  phase = 'RLS on one runtime connection across scopes, commit, and rollback';
  let previous;
  const rollback = Symbol('rollback fixture');
  for (const [w, p, allowed, failTxn] of [[a.workspaceId, a.projectId, true], [b.workspaceId, b.projectId, true],
    [a.workspaceId, a.projectId, true, true], [null, null, false], [a.workspaceId, b.projectId, false],
    [b.workspaceId, a.projectId, false], [b.workspaceId, b.projectId, true]]) {
    try {
      await transaction(runtime, async client => {
        const { rows: [state] } = await client.query(`SELECT pg_backend_pid() AS pid,
          nullif(current_setting('rf.workspace',true),'') IS NULL AND nullif(current_setting('rf.project',true),'') IS NULL AS clean`);
        previous ??= state.pid;
        check(state.pid === previous && state.clean, 'runtime connection reused without inherited scope');
        if (w) await client.query("SELECT set_config('rf.workspace',$1,true),set_config('rf.project',$2,true)", [w, p]);
        for (const table of ['rf_project', 'rf_receipt', 'rf_event']) {
          const { rows } = await client.query(`SELECT DISTINCT w,p FROM ${table}`);
          check(allowed ? rows.length === 1 && rows[0].w === w && rows[0].p === p : rows.length === 0, 'forced RLS scopes read-only fixture query');
        }
        if (failTxn) throw rollback;
      });
    } catch (err) { if (err !== rollback || !failTxn) throw err; }
  }
  report(phase);

  phase = 'benign Host, Origin, and CSRF denials';
  const host = await new Promise((resolve, reject) => {
    get(`${origin}/readyz`, { headers: { host: 'fixture.invalid' }, signal: AbortSignal.timeout(3000) }, res => {
      res.resume(); resolve(res.statusCode);
    }).once('error', reject);
  });
  check(host === 403, 'noncanonical Host denied');
  const wrongOrigin = await a.owner.request('wrong Origin', `${a.internal}/notes`, ax, { headers: { origin: 'http://fixture.invalid' } });
  check(wrongOrigin.status === 403 && (await wrongOrigin.json()).code === 'origin_mismatch', 'wrong Origin denied');
  const noCsrf = await anonymous.request('missing CSRF', `${a.internal}/notes`, ax, { headers: { cookie: setup.headers.getSetCookie()[0].split(';', 1)[0] } });
  check(noCsrf.status === 403 && (await noCsrf.json()).code === 'invalid_csrf', 'missing CSRF denied');
  report(phase);

  phase = 'two live SSE streams, revocation and post-revocation issuance denial';
  const as = await openStream(aAgent.client, a, av.watermark); opened.push(as);
  const bs = await openStream(bAgent, b, bv.watermark); opened.push(bs);
  const firstA = await as.next(), firstB = await bs.next();
  check(firstA?.type === 'artifact.updated' && firstB?.type === 'artifact.updated' &&
    firstA.subjectId === an.id && firstB.subjectId === bn.id && firstA.sequence === firstB.sequence, 'same cursor yields only local events');
  const outstanding = await b.challenge();
  await revoke(b, bMe.deviceId, 200);
  await bAgent.expect('deny revoked B credential', 401, '/api/v1/me', undefined, { code: 'invalid_or_revoked_credential' });
  await anonymous.expect('deny B pre-revocation proof after revocation', 401, '/internal/agent-credential', outstanding, { code: 'device_not_active' });
  const laterA = await note(a, nv(await view(a), 'A after B revoke'));
  await note(b, nv(await view(b), 'B after B revoke'));
  check(await bs.next() === null, 'revoked B stream ends without forwarding the post-revocation B event');
  check((await as.next())?.subjectId === laterA.id, 'A stream stays live and receives its own new event');
  await revoke(a, aAgent.me.deviceId, 200);
  await aAgent.client.expect('deny revoked A credential', 401, `${a.api}/artifacts/marker`, undefined, { code: 'invalid_or_revoked_credential' });
  await anonymous.expect('deny new A challenge after revocation', 401, '/internal/device-challenges', { deviceId: aAgent.me.deviceId }, { code: 'device_not_active' });
  check(await as.next() === null, 'revoked A stream ends');
  report(phase);

  phase = 'scoped audit rows and known fixture material scan';
  const { rows: audit } = await admin.query('SELECT * FROM identity_audit ORDER BY id');
  for (const [t, me] of [[a, aAgent.me], [b, bMe]]) {
    const issued = audit.filter(r => r.action === 'credential.issue' && r.workspace_id === t.workspaceId);
    const revoked = audit.filter(r => r.action === 'device.revoke' && r.workspace_id === t.workspaceId);
    check(issued.length === 1 && issued[0].actor_id === me.actorId && issued[0].subject_id === me.deviceId, 'one matching issuance audit per fixture');
    check(revoked.length === 1 && revoked[0].actor_id === t.actorId && revoked[0].subject_id === me.deviceId, 'one matching revocation audit per fixture');
  }
  check(audit.some(r => r.action === 'enrollment.approve' && r.workspace_id === a.workspaceId), 'full A enrollment audit present');
  clean('known credentials absent from identity audit rows', audit);
  const canary = 'A'.repeat(43);
  check(containsKnownMaterial(`prefix${canary}suffix`, [{ size: 43, digest: fingerprint(canary) }]), 'diagnostic scanner positive control');
  report(phase);
} catch (err) {
  console.error(`FAIL: ${phase}${err?.code === 'ERR_ASSERTION' && typeof err.message === 'string' ? ` (${err.message})` : ''}`);
  process.exitCode = 1;
} finally {
  process.stdout.write(JSON.stringify([...inventory.values()]));
  await Promise.all([...opened.map(stream => stream.close()), runtime.end(), admin.end()]);
}
