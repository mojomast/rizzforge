import { createPublicKey, verify } from 'node:crypto';
import { audit, day, fail, fields, future, has, hash, id, instanceFingerprint, json, live, minute, name, one, requestKey, secret, transcript } from './common.mjs';
import { canInviteRole, humanOwner, issueCredential } from './session.mjs';

function applicationKey(encoded) {
  try {
    if (!/^[A-Za-z0-9_-]{59}$/.test(encoded)) return null;
    const key = createPublicKey({ key: Buffer.from(encoded, 'base64url'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ed25519' && key.export({ format: 'der', type: 'spki' }).toString('base64url') === encoded ? key : null;
  } catch {
    return null;
  }
}

function proves(key, challenge, proof) {
  if (!key || !/^[A-Za-z0-9_-]{86}$/.test(proof)) return false;
  const signature = Buffer.from(proof, 'base64url');
  return signature.toString('base64url') === proof && verify(null, Buffer.from(challenge), key, signature);
}

const invitation = (row) => ({ id: row.id, expiresAt: row.expires_at.toISOString(),
  state: row.revoked_at ? 'revoked' : row.redeemed_at ? 'redeemed' : live(row.expires_at) ? 'pending' : 'expired' });

export async function createInvitation(ctx) {
  const owner = await humanOwner(ctx);
  const body = fields(ctx.body, ['displayName', 'role', 'purpose', 'expiresAt']);
  const displayName = name(body.displayName);
  const expiresAt = new Date(body.expiresAt);
  const actorType = { human_device: 'human', agent_device: 'agent' }[body.purpose];
  if (!canInviteRole(actorType, body.role) || !live(expiresAt) || expiresAt > future(day)) fail(400, 'invalid_invitation');
  const redeemMaterial = secret();
  const row = await one(ctx.client, `INSERT INTO identity_invites
    (id,workspace_id,project_id,issuer_id,request_key,proof_hash,display_name,role,purpose,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (workspace_id,issuer_id,request_key) DO NOTHING RETURNING *`,
  [id(), owner.workspaceId, owner.projectId, owner.actorId, requestKey(ctx), hash(redeemMaterial), displayName, body.role, body.purpose, expiresAt]);
  if (!row) fail(409, 'invitation_request_already_used');
  await audit(ctx.client, owner.workspaceId, owner.actorId, 'invite.create', row.id);
  return json(201, { invitation: invitation(row), redeemMaterial });
}

export async function listInvitations(ctx) {
  const owner = await humanOwner(ctx);
  const { rows } = await ctx.client.query(`SELECT id,display_name,role,purpose,expires_at,revoked_at,redeemed_at FROM identity_invites
    WHERE workspace_id=$1 ORDER BY expires_at DESC,id LIMIT 100`, [owner.workspaceId]);
  return json(200, { items: rows.map((row) => ({ ...invitation(row), displayName: row.display_name, role: row.role, purpose: row.purpose })) });
}

async function lockInvite(client, inviteId, workspaceId = null) {
  return one(client, `SELECT * FROM identity_invites WHERE id=$1 AND ($2::text IS NULL OR workspace_id=$2) FOR UPDATE`, [inviteId, workspaceId]);
}

export async function revokeInvitation(ctx, inviteId) {
  const owner = await humanOwner(ctx);
  const invite = await lockInvite(ctx.client, inviteId, owner.workspaceId);
  if (!invite) fail(404, 'invitation_not_found');
  if (invite.redeemed_at) fail(409, 'invitation_redeemed');
  if (!invite.revoked_at) {
    await ctx.client.query('UPDATE identity_invites SET revoked_at=clock_timestamp() WHERE id=$1', [inviteId]);
    await audit(ctx.client, owner.workspaceId, owner.actorId, 'invite.revoke', inviteId);
  }
  return json(200, { ...invitation(invite), state: 'revoked' });
}

const openInvite = (invite) => invite != null && invitation(invite).state === 'pending';
const challengeView = (row) => json(201, { challenge: row.challenge, attemptId: row.id, expiresAt: row.expires_at.toISOString() });

export async function protocol(ctx) {
  return json(200, { versions: ['1'], instanceFingerprint: await instanceFingerprint(ctx.client) });
}

export async function startEnrollment(ctx) {
  const body = fields(ctx.body, ['inviteId', 'inviteProof', 'transportPublicKey', 'applicationPublicKey']);
  const key = applicationKey(body.applicationPublicKey);
  // Transport is deliberately a fixture marker, never a Tailcat key or an admission credential.
  if (!key || body.transportPublicKey !== 'local-dev') fail(400, 'invalid_local_device_key');
  const invite = await lockInvite(ctx.client, body.inviteId);
  if (!openInvite(invite) || !has(hash(body.inviteProof), invite.proof_hash)) fail(401, 'invalid_invitation_proof');
  const request = requestKey(ctx);
  const previous = await one(ctx.client, 'SELECT * FROM identity_attempts WHERE invite_id=$1 AND request_key=$2', [invite.id, request]);
  if (previous) {
    if (!live(previous.expires_at) || previous.application_key !== body.applicationPublicKey) fail(409, 'enrollment_request_already_used');
    return challengeView(previous);
  }
  const count = await one(ctx.client, 'SELECT count(*)::integer AS n FROM identity_attempts WHERE invite_id=$1', [invite.id]);
  if (count.n >= 8) fail(429, 'invitation_attempt_limit');
  const attemptId = id();
  const expiresAt = new Date(Math.min(invite.expires_at.getTime(), future(10 * minute).getTime()));
  const fingerprint = hash(key.export({ format: 'der', type: 'spki' }));
  const challenge = transcript('rizzforge-local-enrollment-v1', await instanceFingerprint(ctx.client), invite.workspace_id,
    invite.project_id, invite.id, attemptId, invite.display_name, invite.role, invite.purpose, body.transportPublicKey, body.applicationPublicKey, secret());
  const row = await one(ctx.client, `INSERT INTO identity_attempts
    (id,invite_id,request_key,application_key,transport_key,device_fingerprint,challenge,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
  [attemptId, invite.id, request, body.applicationPublicKey, body.transportPublicKey, fingerprint, challenge, expiresAt]);
  return challengeView(row);
}

async function lockAttempt(client, attemptId, workspaceId) {
  const mapping = await one(client, 'SELECT invite_id FROM identity_attempts WHERE id=$1', [attemptId]);
  if (!mapping) return {};
  const invite = await lockInvite(client, mapping.invite_id, workspaceId);
  if (!invite) return {};
  const attempt = await one(client, 'SELECT * FROM identity_attempts WHERE id=$1 FOR UPDATE', [attemptId]);
  return { invite, attempt };
}

export async function listAttempts(ctx) {
  const owner = await humanOwner(ctx);
  const { rows } = await ctx.client.query(`SELECT a.id AS "attemptId", i.id AS "inviteId", i.display_name AS "displayName",
    i.role,i.purpose,a.device_fingerprint AS "deviceFingerprint",a.expires_at AS "expiresAt",
    COALESCE(a.receipt_expires_at > clock_timestamp(),false) AS approved
    FROM identity_attempts a JOIN identity_invites i ON i.id=a.invite_id WHERE i.workspace_id=$1
      AND i.expires_at > clock_timestamp() AND a.expires_at > clock_timestamp() AND i.redeemed_at IS NULL AND i.revoked_at IS NULL
    ORDER BY a.expires_at DESC,a.id LIMIT 100`, [owner.workspaceId]);
  return json(200, { items: rows.map((row) => ({ ...row, expiresAt: row.expiresAt.toISOString() })) });
}

export async function approveAttempt(ctx, attemptId) {
  const owner = await humanOwner(ctx);
  const { deviceFingerprint } = fields(ctx.body, ['deviceFingerprint']);
  const { invite, attempt } = await lockAttempt(ctx.client, attemptId, owner.workspaceId);
  if (!attempt) fail(404, 'enrollment_attempt_not_found');
  if (!openInvite(invite) || !live(attempt.expires_at) || !has(deviceFingerprint, attempt.device_fingerprint)) fail(409, 'enrollment_not_approvable');
  if (attempt.receipt_hash) fail(409, 'enrollment_already_approved');
  const authorizationReceipt = secret();
  const expiresAt = new Date(Math.min(attempt.expires_at.getTime(), future(10 * minute).getTime()));
  await ctx.client.query('UPDATE identity_attempts SET receipt_hash=$2,receipt_expires_at=$3 WHERE id=$1',
    [attempt.id, hash(authorizationReceipt), expiresAt]);
  await audit(ctx.client, owner.workspaceId, owner.actorId, 'enrollment.approve', attempt.id);
  return json(200, { authorizationReceipt, expiresAt: expiresAt.toISOString() });
}

export async function confirmEnrollment(ctx, attemptId) {
  const body = fields(ctx.body, ['possessionProof', 'authorizationReceipt']);
  requestKey(ctx);
  const { invite, attempt } = await lockAttempt(ctx.client, attemptId);
  if (!openInvite(invite) || !attempt || !live(attempt.expires_at) || !live(attempt.receipt_expires_at) ||
    !has(hash(body.authorizationReceipt), attempt.receipt_hash) ||
    !proves(applicationKey(attempt.application_key), attempt.challenge, body.possessionProof)) fail(401, 'invalid_enrollment_proof');
  const actorId = id();
  const deviceId = id();
  const actorType = invite.purpose === 'human_device' ? 'human' : 'agent';
  await ctx.client.query(`INSERT INTO identity_actors (id,workspace_id,project_id,display_name,actor_type,role)
    VALUES ($1,$2,$3,$4,$5,$6)`, [actorId, invite.workspace_id, invite.project_id, invite.display_name, actorType, invite.role]);
  const device = await one(ctx.client, `INSERT INTO identity_devices (id,workspace_id,actor_id,application_key,application_fingerprint)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT (workspace_id,application_fingerprint) DO NOTHING RETURNING id`,
  [deviceId, invite.workspace_id, actorId, attempt.application_key, attempt.device_fingerprint]);
  if (!device) fail(409, 'device_key_already_registered');
  await ctx.client.query('UPDATE identity_invites SET redeemed_at=clock_timestamp() WHERE id=$1', [invite.id]);
  await ctx.client.query('UPDATE identity_attempts SET receipt_hash=NULL,receipt_expires_at=NULL WHERE id=$1', [attempt.id]);
  const activationGrant = secret();
  const expiresAt = future(5 * minute);
  await ctx.client.query(`INSERT INTO identity_activations (grant_hash,workspace_id,device_id,attempt_id,expires_at) VALUES ($1,$2,$3,$4,$5)`,
    [hash(activationGrant), invite.workspace_id, deviceId, attempt.id, expiresAt]);
  await audit(ctx.client, invite.workspace_id, actorId, 'enrollment.redeem', invite.id);
  return json(201, { deviceId, workspaceMaterial: 'local-dev:tailcat-disabled', activationGrant, expiresAt: expiresAt.toISOString() });
}

async function lockDevice(client, deviceId) {
  return one(client, `SELECT d.id AS "deviceId",d.workspace_id AS "workspaceId",a.id AS "actorId",a.project_id AS "projectId",
    a.actor_type AS "actorType",a.role,d.activated_at,d.application_key
    FROM identity_devices d JOIN identity_actors a ON a.id=d.actor_id AND a.workspace_id=d.workspace_id
    WHERE d.id=$1 AND d.revoked_at IS NULL AND a.revoked_at IS NULL FOR UPDATE OF d FOR SHARE OF a`, [deviceId]);
}

export async function activateEnrollment(ctx) {
  const { activationGrant, possessionProof } = fields(ctx.body, ['activationGrant', 'possessionProof']);
  requestKey(ctx);
  const grant = await one(ctx.client, 'SELECT * FROM identity_activations WHERE grant_hash=$1 FOR UPDATE', [hash(activationGrant)]);
  if (!grant || grant.used_at || !live(grant.expires_at)) fail(401, 'invalid_activation_grant');
  const device = await lockDevice(ctx.client, grant.device_id);
  const challenge = transcript('rizzforge-local-activation-v1', await instanceFingerprint(ctx.client), grant.device_id, activationGrant);
  if (!device || device.workspaceId !== grant.workspace_id || device.activated_at || !live(grant.expires_at) ||
    !proves(applicationKey(device.application_key), challenge, possessionProof)) fail(401, 'invalid_activation_proof');
  await ctx.client.query('UPDATE identity_activations SET used_at=clock_timestamp() WHERE grant_hash=$1', [grant.grant_hash]);
  await ctx.client.query('UPDATE identity_devices SET activated_at=clock_timestamp() WHERE id=$1', [device.deviceId]);
  await audit(ctx.client, device.workspaceId, device.actorId, 'device.activate', device.deviceId);
  return json(200, { actorId: device.actorId, deviceId: device.deviceId,
    next: device.actorType === 'human' ? 'browser_pairing' : 'agent_credential_exchange' });
}

export async function deviceChallenge(ctx) {
  const { deviceId } = fields(ctx.body, ['deviceId']);
  const device = await lockDevice(ctx.client, deviceId);
  if (!device?.activated_at || !device.application_key) fail(401, 'device_not_active');
  let row = await one(ctx.client, 'SELECT * FROM identity_device_challenges WHERE device_id=$1', [deviceId]);
  if (!row || !live(row.expires_at)) {
    const challenge = transcript('rizzforge-local-credential-v1', await instanceFingerprint(ctx.client), device.workspaceId,
      deviceId, device.actorType, secret());
    row = await one(ctx.client, `INSERT INTO identity_device_challenges (device_id,challenge,expires_at) VALUES ($1,$2,$3)
      ON CONFLICT (device_id) DO UPDATE SET challenge=EXCLUDED.challenge,expires_at=EXCLUDED.expires_at RETURNING *`,
    [deviceId, challenge, future(2 * minute)]);
  }
  return json(200, { challenge: row.challenge, expiresAt: row.expires_at.toISOString() });
}

export async function exchangeCredential(ctx, actorType) {
  const { deviceId, possessionProof } = fields(ctx.body, ['deviceId', 'possessionProof']);
  const device = await lockDevice(ctx.client, deviceId);
  if (!device?.activated_at || !device.application_key || device.actorType !== actorType) fail(401, 'device_not_active');
  const row = await one(ctx.client, 'SELECT * FROM identity_device_challenges WHERE device_id=$1', [deviceId]);
  if (!row || !live(row.expires_at) || !proves(applicationKey(device.application_key), row.challenge, possessionProof)) fail(401, 'invalid_device_proof');
  await ctx.client.query('DELETE FROM identity_device_challenges WHERE device_id=$1', [deviceId]);
  await audit(ctx.client, device.workspaceId, device.actorId, 'credential.issue', deviceId);
  const { actorId, workspaceId, projectId, role } = device;
  return issueCredential(ctx, { actorId, actorType, deviceId, workspaceId, projectId, role });
}

export async function listDevices(ctx) {
  const owner = await humanOwner(ctx);
  const { rows } = await ctx.client.query(`SELECT d.id AS "deviceId",a.id AS "actorId",a.actor_type AS "actorType",
    a.display_name AS "displayName",a.role,d.application_fingerprint AS "deviceFingerprint",
    CASE WHEN d.revoked_at IS NOT NULL THEN 'revoked' WHEN d.activated_at IS NOT NULL THEN 'active' ELSE 'pending' END AS state
    FROM identity_devices d JOIN identity_actors a ON a.id=d.actor_id AND a.workspace_id=d.workspace_id
    WHERE d.workspace_id=$1 ORDER BY d.id LIMIT 100`, [owner.workspaceId]);
  return json(200, { items: rows });
}

export async function revokeDevice(ctx, deviceId) {
  const owner = await humanOwner(ctx);
  const device = await one(ctx.client, 'SELECT * FROM identity_devices WHERE id=$1 AND workspace_id=$2', [deviceId, owner.workspaceId]);
  if (!device) fail(404, 'device_not_found');
  if (device.actor_id === owner.actorId) fail(409, 'cannot_revoke_own_device');
  // UPDATE waits for same-transaction authorization to end before committing denial.
  const revoked = await one(ctx.client, `UPDATE identity_devices SET revoked_at=clock_timestamp()
    WHERE id=$1 AND workspace_id=$2 AND revoked_at IS NULL RETURNING id`, [deviceId, owner.workspaceId]);
  if (revoked) await audit(ctx.client, owner.workspaceId, owner.actorId, 'device.revoke', deviceId);
  return json(200, { deviceId, state: 'revoked' });
}
