import { day, fail, future, has, hash, json, live, minute, one, secret, tokenFormat, transcript } from './common.mjs';
import {requireContributorActor} from '../transport/contributor.mjs';

const read = ['workspace:read'];
const contribute = [...read, 'card:comment', 'decision:request'];
const implement = [...contribute, 'card:claim', 'card:submit'];
const review = [...contribute, 'card:review'];
const direct = [...review, 'spec:approve', 'proposal:apply', 'plan:edit', 'batch:release', 'decision:answer', 'merge:authorize', 'window:authorize'];
const roles = {
  human: new Map(Object.entries({ owner: [...direct, 'tenant:invite'], director: direct, contributor: contribute, reviewer: review, observer: read })),
  agent: new Map(Object.entries({ implementer: implement, contributor: implement, reviewer: review, planner: contribute, observer: read })),
};
const cookieName = 'rizzforge_session';
const csrf = (token) => hash(transcript('rizzforge-local-csrf-v1', token));
export const canInviteRole = (actorType, role) => role !== 'owner' && roles[actorType]?.has(role);
const actorScopes = (actorType, role) => roles[actorType]?.get(role)?.slice() ?? [];

function presented(req) {
  const authorization = req.headers.authorization;
  const cookies = (typeof req.headers.cookie === 'string' ? req.headers.cookie : '').split(';')
    .map((part) => part.trim()).filter((part) => part.startsWith(`${cookieName}=`));
  if (cookies.length > 1 || (cookies.length && authorization !== undefined)) fail(401, 'ambiguous_credentials');
  const kind = cookies.length ? 'human' : 'agent';
  const token = cookies.length ? cookies[0].slice(cookieName.length + 1) : /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization ?? '')?.[1];
  if (!token || !tokenFormat.test(token)) fail(401, 'authentication_required');
  return { kind, token };
}

export async function authenticate(ctx) {
  const { client } = ctx;
  const { kind, token } = presented(ctx.req);
  const row = await one(client, `SELECT a.id AS actor_id, a.display_name, a.actor_type, a.role, a.project_id, a.workspace_id,
    d.id AS device_id, d.transport_only, c.expires_at FROM identity_credentials c
    JOIN identity_devices d ON d.id=c.device_id AND d.workspace_id=c.workspace_id
    JOIN identity_actors a ON a.id=d.actor_id AND a.workspace_id=d.workspace_id
    JOIN identity_projects p ON p.id=a.project_id AND p.workspace_id=a.workspace_id
    WHERE c.token_hash=$1 AND c.kind=$2 AND a.actor_type=$2 AND d.activated_at IS NOT NULL
      AND d.revoked_at IS NULL AND a.revoked_at IS NULL
    FOR SHARE OF c,d,a,p`, [hash(token), kind]);
  if (!row || !live(row.expires_at)) fail(401, 'invalid_or_revoked_credential');
  const { actor_id: actorId, actor_type: actorType, role, workspace_id: workspaceId, project_id: projectId, device_id: deviceId } = row;
  const scope = ctx.op?.['x-required-scope'];
  const scopes = actorScopes(actorType, role);
  const requestedProject = ctx.params?.projectId ?? /^\/api\/v1\/projects\/([^/]+)/.exec(ctx.path)?.[1];
  if (requestedProject !== undefined && requestedProject !== projectId) fail(404, 'project_not_found');
  if (scope && !scopes.includes(scope)) fail(403, 'insufficient_scope');
  if (kind === 'human' && !['GET', 'HEAD', 'OPTIONS'].includes(ctx.method) &&
      !has(ctx.req.headers['x-csrf-token'], csrf(token))) fail(403, 'invalid_csrf');
  return requireContributorActor(ctx,{ actorId, actorType, deviceId, workspaceId, projectId, scopes, role, displayName:row.display_name },row.transport_only);
}

export async function humanOwner(ctx) {
  const actor = await authenticate(ctx);
  if (actor.actorType !== 'human' || actor.role !== 'owner') fail(403, 'owner_required');
  return actor;
}

export function sessionView(ctx, actor) {
  if (actor.actorType !== 'human') fail(403, 'human_session_required');
  return json(200, { actor, csrf: csrf(presented(ctx.req).token) });
}

export async function issueCredential(ctx, actor, status = 200) {
  const token = secret();
  const ttl = actor.actorType === 'human' ? 7 * day : 15 * minute;
  const expiresAt = future(ttl);
  await ctx.client.query(`INSERT INTO identity_credentials (token_hash,workspace_id,device_id,kind,expires_at) VALUES ($1,$2,$3,$4,$5)`,
    [hash(token), actor.workspaceId, actor.deviceId, actor.actorType, expiresAt]);
  if (actor.actorType === 'agent') return json(status, { accessToken: token, tokenType: 'Bearer', expiresAt: expiresAt.toISOString() });
  const secure = typeof ctx.origin === 'string' && ctx.origin.startsWith('https:') ? '; Secure' : '';
  return json(status, { actor: { ...actor, scopes: actorScopes(actor.actorType, actor.role) }, csrf: csrf(token) },
    { 'Set-Cookie': `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${ttl / 1000}${secure}` });
}
