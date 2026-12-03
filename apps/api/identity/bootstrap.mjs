import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { audit, fail, fields, future, has, hash, id, json, live, minute, name, one, secret, tokenFormat } from './common.mjs';
import { issueCredential } from './session.mjs';

const schema = new URL('./schema.sql', import.meta.url);

function owned(stat) {
  return process.getuid === undefined || stat.uid === process.getuid();
}

async function readToken(path) {
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !owned(stat) || (stat.mode & 0o7777) !== 0o600 || stat.size !== 44) {
      throw new Error('setup-token must be a service-owned 0600 regular file');
    }
    const value = await file.readFile('utf8');
    if (!value.endsWith('\n') || !tokenFormat.test(value.slice(0, -1))) throw new Error('invalid setup-token file');
    return value.slice(0, -1);
  } finally {
    await file.close();
  }
}

async function persistToken(dir, path) {
  const value = secret();
  const temp = join(dir, `.setup-token-${id()}`);
  const file = await open(temp, 'wx', 0o600);
  try {
    try {
      await file.chmod(0o600);
      await file.writeFile(`${value}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
    await link(temp, path);
    const directory = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } finally {
    await unlink(temp);
  }
  return value;
}

export async function initIdentity(pool, migrationPool = pool) {
  if (!process.env.RIZZFORGE_DATA) throw new Error('RIZZFORGE_DATA is required');
  const dir = resolve(process.env.RIZZFORGE_DATA);
  await mkdir(dir, { mode: 0o700, recursive: true });
  const dirStat = await lstat(dir);
  if (!dirStat.isDirectory() || !owned(dirStat) || (dirStat.mode & 0o022)) {
    throw new Error('RIZZFORGE_DATA must be service-owned and not group/world writable');
  }
  const path = join(dir, 'setup-token');
  const client = await migrationPool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(1938483827, 1)');
    await client.query(await readFile(schema, 'utf8'));
    if (migrationPool !== pool) {
      const runtime = await one(pool, 'SELECT current_user AS role');
      const { grantee } = await one(client, 'SELECT quote_ident($1) AS grantee', [runtime.role]);
      await client.query(`GRANT SELECT,INSERT ON identity_workspaces,identity_projects,identity_actors,identity_devices,
        identity_credentials,identity_invites,identity_attempts,identity_activations,identity_device_challenges TO ${grantee};
        GRANT SELECT ON identity_installation TO ${grantee};
        GRANT INSERT ON identity_audit TO ${grantee};
        GRANT UPDATE (owner_id,setup_hash,setup_failures,setup_window_until) ON identity_installation TO ${grantee};
        GRANT UPDATE (name) ON identity_projects TO ${grantee};
        GRANT UPDATE (role) ON identity_actors TO ${grantee};
        GRANT UPDATE (expires_at) ON identity_credentials TO ${grantee};
        GRANT UPDATE (activated_at,revoked_at) ON identity_devices TO ${grantee};
        GRANT UPDATE (redeemed_at,revoked_at) ON identity_invites TO ${grantee};
        GRANT UPDATE (receipt_hash,receipt_expires_at,approval_owner_id,approval_device_id,
          approval_owner_generation,approval_actor_generation,approval_device_generation) ON identity_attempts TO ${grantee};
        GRANT UPDATE (used_at) ON identity_activations TO ${grantee};
        GRANT UPDATE (challenge,expires_at),DELETE ON identity_device_challenges TO ${grantee}`);
    }
    const instance = await one(client, 'SELECT * FROM identity_installation FOR UPDATE');
    if (!instance?.owner_id) {
      const persisted = await readToken(path);
      if (!instance) {
        const tokenHash = hash(persisted ?? await persistToken(dir, path));
        await client.query('INSERT INTO identity_installation (fingerprint,setup_hash) VALUES ($1,$2)',
          [hash(secret()), tokenHash]);
      } else if (!persisted || !has(hash(persisted), instance.setup_hash)) {
        throw new Error('setup-token file is missing or does not match this database');
      }
    } else {
      // Only remove the file after owner redemption was committed by a previous request.
      await unlink(path).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Called only after successful redemption COMMIT. A cleanup failure must
// neither lose the owner's first credential nor undo the committed setup.
// initIdentity repeats cleanup on boot after a crash or filesystem error.
export async function discardSpentSetupFile() {
  try { await unlink(join(resolve(process.env.RIZZFORGE_DATA), 'setup-token')); }
  catch (error) { if (error.code !== 'ENOENT') console.error('spent setup file cleanup deferred until restart'); }
}

export async function setup(ctx) {
  const { client } = ctx;
  const body = fields(ctx.body, ['setupSecret', 'displayName', 'projectName']);
  const displayName = name(body.displayName);
  const projectName = name(body.projectName);
  const instance = await one(client, 'SELECT * FROM identity_installation FOR UPDATE');
  if (!instance) fail(503, 'identity_not_ready');
  if (instance.owner_id) fail(409, 'setup_already_completed');
  const activeWindow = live(instance.setup_window_until);
  if (activeWindow && instance.setup_failures >= 5) {
    const delay = Math.max(1, Math.ceil((instance.setup_window_until - Date.now()) / 1000));
    return json(429, { code: 'setup_rate_limited' }, { 'Retry-After': String(delay) });
  }
  if (!has(hash(body.setupSecret), instance.setup_hash)) {
    await client.query('UPDATE identity_installation SET setup_failures=$1, setup_window_until=$2',
      [activeWindow ? instance.setup_failures + 1 : 1, activeWindow ? instance.setup_window_until : future(minute)]);
    return json(401, { code: 'invalid_setup_secret' });
  }
  const workspaceId = id();
  const projectId = id();
  const actorId = id();
  const deviceId = id();
  await client.query('INSERT INTO identity_workspaces (id,name) VALUES ($1,$2)', [workspaceId, projectName]);
  await client.query('INSERT INTO identity_projects (id,workspace_id,name) VALUES ($1,$2,$3)', [projectId, workspaceId, projectName]);
  await client.query(`INSERT INTO identity_actors (id,workspace_id,project_id,display_name,actor_type,role)
    VALUES ($1,$2,$3,$4,'human','owner')`, [actorId, workspaceId, projectId, displayName]);
  await client.query(`INSERT INTO identity_devices (id,workspace_id,actor_id,activated_at) VALUES ($1,$2,$3,clock_timestamp())`,
    [deviceId, workspaceId, actorId]);
  await client.query('UPDATE identity_installation SET owner_id=$1,setup_hash=NULL,setup_failures=0,setup_window_until=NULL', [actorId]);
  await audit(client, workspaceId, actorId, 'setup.redeem', deviceId);
  return issueCredential(ctx, { actorId, actorType: 'human', deviceId, workspaceId, projectId, role: 'owner', displayName }, 201);
}
