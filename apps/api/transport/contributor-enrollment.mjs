import {createPublicKey, verify} from 'node:crypto';
import {audit, fail, fields, has, hash, id, instanceFingerprint, json, one, requestKey, secret, transcript} from '../identity/common.mjs';
import {canInviteRole} from '../identity/session.mjs';

export const nodeKey = /^nodekey:(?!0{64}$)[a-f0-9]{64}$/;
export const ident = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const token = /^[a-zA-Z0-9_-]{43}$/;
const active = value => value instanceof Date && value.getTime() > Date.now();
const pending = row => row && !row.revoked_at && !row.redeemed_at && active(row.expires_at);
function appKey(encoded) {
  if (!/^[A-Za-z0-9_-]{59}$/.test(encoded ?? '')) return null;
  try {
    const key = createPublicKey({key:Buffer.from(encoded,'base64url'),type:'spki',format:'der'});
    if (key.asymmetricKeyType === 'ed25519' && key.export({type:'spki',format:'der'}).toString('base64url') === encoded) return key;
  } catch { /* invalid key */ }
  return null;
}
function proves(encoded, challenge, signature) {
  const key = appKey(encoded);
  if (!key || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return false;
  const bytes = Buffer.from(signature,'base64url');
  return bytes.toString('base64url') === signature && verify(null, Buffer.from(challenge), key, bytes);
}
const lockInvite = (client, workspace, invite) => one(client,
  'SELECT * FROM identity_invites WHERE id=$1 AND workspace_id=$2 FOR UPDATE', [invite,workspace]);
const challengeView = row => json(201,{attemptId:row.id,challenge:row.challenge,expiresAt:row.expires_at.toISOString()});

// transport is created only by the certificate-pinned, Unix-socket listener.
export async function startContributorEnrollment(ctx, transport) {
  const {peer,workspace} = transport;
  const {inviteId,inviteProof,applicationPublicKey} = fields(ctx.body,['inviteId','inviteProof','applicationPublicKey']);
  const key = appKey(applicationPublicKey);
  if (!key || !ident.test(inviteId) || !token.test(inviteProof)) fail(400,'invalid_contributor_input');
  const invite = await lockInvite(ctx.client,workspace,inviteId);
  if (!pending(invite) || !has(hash(inviteProof),invite.proof_hash)) fail(401,'invalid_invitation_proof');
  const request = requestKey(ctx);
  const previous = await one(ctx.client,'SELECT * FROM identity_attempts WHERE invite_id=$1 AND request_key=$2',[inviteId,request]);
  if (previous) {
    if (!active(previous.expires_at) || previous.application_key !== applicationPublicKey || previous.transport_key !== peer) fail(409,'enrollment_request_already_used');
    return challengeView(previous);
  }
  const {n} = await one(ctx.client,'SELECT count(*)::integer AS n FROM identity_attempts WHERE invite_id=$1',[inviteId]);
  if (n >= 8) fail(429,'invitation_attempt_limit');
  const attemptId = id();
  const expiresAt = new Date(Math.min(invite.expires_at.getTime(),Date.now()+600_000));
  const challenge = transcript('rizzforge-tailcat-enrollment-v1',await instanceFingerprint(ctx.client),workspace,invite.project_id,
    invite.id,attemptId,invite.display_name,invite.role,invite.purpose,peer,applicationPublicKey,secret());
  const row = await one(ctx.client,`INSERT INTO identity_attempts
    (id,invite_id,request_key,application_key,transport_key,device_fingerprint,challenge,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[attemptId,invite.id,request,applicationPublicKey,peer,
    hash(key.export({type:'spki',format:'der'})),challenge,expiresAt]);
  return challengeView(row);
}

export async function confirmContributorEnrollment(ctx, transport, attemptId) {
  const {peer,workspace} = transport;
  const {possessionProof,authorizationReceipt} = fields(ctx.body,['possessionProof','authorizationReceipt']);
  requestKey(ctx);
  const {client} = ctx;
  // Match the existing owner approval/recovery lock order and generation fence.
  const installation = await one(client,'SELECT owner_id,owner_generation FROM identity_installation FOR SHARE');
  const mapping = await one(client,'SELECT invite_id FROM identity_attempts WHERE id=$1',[attemptId]);
  const invite = mapping && await lockInvite(client,workspace,mapping.invite_id);
  const attempt = invite && await one(client,'SELECT * FROM identity_attempts WHERE id=$1 FOR UPDATE',[attemptId]);
  if (!pending(invite) || !active(attempt?.expires_at) || !active(attempt.receipt_expires_at) || attempt.transport_key !== peer ||
      !token.test(authorizationReceipt) || !has(hash(authorizationReceipt),attempt.receipt_hash) ||
      !proves(attempt.application_key,attempt.challenge,possessionProof) ||
      installation?.owner_id !== attempt.approval_owner_id || installation?.owner_generation !== attempt.approval_owner_generation) fail(401,'invalid_enrollment_proof');
  const approver = await one(client,`SELECT 1 FROM identity_actors a JOIN identity_devices d
    ON d.actor_id=a.id AND d.workspace_id=a.workspace_id
    WHERE a.workspace_id=$1 AND a.project_id=$2 AND a.id=$3 AND d.id=$4 AND a.authority_generation=$5 AND d.authority_generation=$6
      AND a.actor_type='human' AND a.role='owner' AND a.revoked_at IS NULL AND d.activated_at IS NOT NULL AND d.revoked_at IS NULL
    FOR SHARE OF a,d`,[workspace,invite.project_id,attempt.approval_owner_id,attempt.approval_device_id,
    attempt.approval_actor_generation,attempt.approval_device_generation]);
  const kind = {human_device:'human',agent_device:'agent'}[invite.purpose];
  if (!approver || !canInviteRole(kind,invite.role) || !pending(invite) || !active(attempt.expires_at) || !active(attempt.receipt_expires_at)) fail(401,'invalid_enrollment_proof');
  const actorId = id(), deviceId = id();
  await client.query(`INSERT INTO identity_actors (id,workspace_id,project_id,display_name,actor_type,role) VALUES ($1,$2,$3,$4,$5,$6)`,
    [actorId,workspace,invite.project_id,invite.display_name,kind,invite.role]);
  const device = await one(client,`INSERT INTO identity_devices (id,workspace_id,actor_id,application_key,application_fingerprint,activated_at,transport_only)
    VALUES ($1,$2,$3,$4,$5,clock_timestamp(),true) ON CONFLICT (workspace_id,application_fingerprint) DO NOTHING RETURNING id`,
    [deviceId,workspace,actorId,attempt.application_key,attempt.device_fingerprint]);
  if (!device) fail(409,'device_key_already_registered');
  const binding = await one(client,`INSERT INTO identity_contributor_bindings (node_key,workspace_id,device_id,application_key,approval_attempt_id)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT (node_key) DO NOTHING RETURNING device_id`,[peer,workspace,deviceId,attempt.application_key,attemptId]);
  if (!binding) fail(409,'transport_key_already_registered');
  await client.query('UPDATE identity_invites SET redeemed_at=clock_timestamp() WHERE id=$1',[invite.id]);
  await client.query('UPDATE identity_attempts SET receipt_hash=NULL,receipt_expires_at=NULL WHERE id=$1',[attemptId]);
  await audit(client,workspace,actorId,'enrollment.redeem',invite.id);
  await audit(client,workspace,attempt.approval_owner_id,'contributor.bind',deviceId);
  await audit(client,workspace,actorId,'device.activate',deviceId);
  return json(201,{deviceId,actorId,projectId:invite.project_id,actorType:kind});
}
