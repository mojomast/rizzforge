import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { transaction } from '../store.mjs';
import { audit, fail, fields, hash, id, one, secret, tokenFormat } from './common.mjs';
import { authenticate, issueCredential } from './session.mjs';

export async function initRecovery(pool, migrationPool) {
  await transaction(migrationPool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(1938483827, 1)');
    await client.query(`CREATE TABLE IF NOT EXISTS identity_owner_recovery (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      id text NOT NULL,
      grant_hash text NOT NULL,
      workspace_id text NOT NULL,
      owner_id text NOT NULL,
      expires_at timestamptz NOT NULL,
      FOREIGN KEY (workspace_id, owner_id) REFERENCES identity_actors(workspace_id, id)
    )`);
    if (migrationPool !== pool) {
      const { role } = await one(pool, 'SELECT current_user AS role');
      const { grantee } = await one(client, 'SELECT quote_ident($1) AS grantee', [role]);
      // The API may consume a grant, but only the local admin role can create one.
      await client.query(`GRANT SELECT,DELETE ON identity_owner_recovery TO ${grantee}`);
    }
  });
}

async function lockOwner(client) {
  // Serialize setup, mint, and redemption against the installation, then pin
  // the authoritative actor and tenant without taking an exclusive actor lock.
  const installation = await one(client, 'SELECT owner_id FROM identity_installation FOR UPDATE');
  if (!installation?.owner_id) return;
  return one(client, `SELECT a.id AS "actorId", a.workspace_id AS "workspaceId", a.project_id AS "projectId",
    a.actor_type AS "actorType", a.role FROM identity_actors a
    JOIN identity_projects p ON p.id=a.project_id AND p.workspace_id=a.workspace_id
    WHERE a.id=$1 AND a.actor_type='human' AND a.role='owner' AND a.revoked_at IS NULL
    FOR SHARE OF a,p`, [installation.owner_id]);
}

async function mint(pool) {
  return transaction(pool, async (client) => {
    const owner = await lockOwner(client);
    if (!owner) fail(409, 'owner_recovery_unavailable');
    const grant = secret();
    const grantId = id();
    await client.query('DELETE FROM identity_owner_recovery');
    await client.query(`INSERT INTO identity_owner_recovery (id,grant_hash,workspace_id,owner_id,expires_at)
      VALUES ($1,$2,$3,$4,clock_timestamp()+interval '5 minutes')`, [grantId, hash(grant), owner.workspaceId, owner.actorId]);
    await audit(client, owner.workspaceId, owner.actorId, 'owner.recovery.mint', grantId);
    return grant;
  });
}

const liveGrant = 'grant_hash=$1 AND expires_at > clock_timestamp()';
const boundOwner = 'owner_id=$2 AND workspace_id=$3';

export async function recover(ctx) {
  const { client, req } = ctx;
  if (!ctx.origin || req.headers.origin !== ctx.origin) fail(403, 'origin_mismatch');
  if (req.headers.authorization !== undefined) fail(403, 'browser_recovery_required');
  const { recoveryGrant } = fields(ctx.body, ['recoveryGrant']);
  if (!tokenFormat.test(recoveryGrant)) fail(401, 'invalid_recovery_grant');
  const digest = hash(recoveryGrant);
  // Reject random/replayed grants without contending on the installation lock.
  if (!await one(client, `SELECT 1 FROM identity_owner_recovery WHERE ${liveGrant}`, [digest])) fail(401, 'invalid_recovery_grant');
  const owner = await lockOwner(client);
  if (!owner) fail(401, 'invalid_recovery_grant');
  const binding = [digest, owner.actorId, owner.workspaceId];
  if (!await one(client, `SELECT 1 FROM identity_owner_recovery WHERE ${liveGrant} AND ${boundOwner}`, binding)) {
    fail(401, 'invalid_recovery_grant');
  }

  // Read any existing browser session without CSRF: origin plus the grant
  // authorize this mutation. Stale cookies are expected during owner recovery.
  const current = await authenticate({ ...ctx, method: 'GET' }).catch((error) => {
    if (error.status !== 401 || error.code === 'ambiguous_credentials') throw error;
    return null;
  });
  if (current && (current.actorId !== owner.actorId || current.workspaceId !== owner.workspaceId || current.role !== owner.role)) {
    fail(403, 'separate_recovery_browser_required');
  }

  // Revocation waits for transactions authorized under the old device(s).
  // No device or actor is reused from the caller; enrolled participants are untouched.
  await client.query(`UPDATE identity_devices SET revoked_at=clock_timestamp()
    WHERE workspace_id=$1 AND actor_id=$2 AND revoked_at IS NULL`, [owner.workspaceId, owner.actorId]);
  // Recheck expiration after lock waits; on failure the revocations roll back too.
  const used = await one(client, `DELETE FROM identity_owner_recovery WHERE ${liveGrant} AND ${boundOwner} RETURNING id`, binding);
  if (!used) fail(401, 'invalid_recovery_grant');
  const deviceId = id();
  await client.query(`INSERT INTO identity_devices (id,workspace_id,actor_id,activated_at) VALUES ($1,$2,$3,clock_timestamp())`,
    [deviceId, owner.workspaceId, owner.actorId]);
  await audit(client, owner.workspaceId, owner.actorId, 'owner.recovery.redeem', used.id);
  return issueCredential(ctx, { ...owner, deviceId });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== 'mint' || !process.stdout.isTTY) {
    console.error('Usage: docker exec -it <container> node /app/apps/api/identity/recovery.mjs mint');
    process.exitCode = 1;
  } else {
    // docker exec does not inherit the entrypoint's exports. Pin the local
    // peer-authenticated admin socket; accept no request, token or target input.
    const pool = new pg.Pool({ connectionString: 'postgresql://rizzforge_admin@localhost/rizzforge?host=%2Frun%2Frizzforge-pg',
      max: 1, connectionTimeoutMillis: 4000 });
    try {
      const grant = await mint(pool);
      process.stdout.write(`${grant}\n`);
    } catch (error) {
      console.error(error.code === 'owner_recovery_unavailable'
        ? 'rizzforge: no active owner; complete setup or contact the administrator'
        : 'rizzforge: owner recovery could not be prepared');
      process.exitCode = 1;
    } finally {
      await pool.end();
    }
  }
}
