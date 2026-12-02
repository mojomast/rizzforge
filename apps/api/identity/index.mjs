import { initIdentity as initBootstrap, setup } from './bootstrap.mjs';
import { fail, instanceFingerprint, json, one } from './common.mjs';
import { activateEnrollment, approveAttempt, confirmEnrollment, createInvitation, deviceChallenge, exchangeCredential, listAttempts,
  listDevices, listInvitations, protocol, revokeDevice, revokeInvitation, startEnrollment } from './enrollment.mjs';
import { authenticate, humanOwner, sessionView } from './session.mjs';
import { initRecovery, recover } from './recovery.mjs';

export { authenticate } from './session.mjs';

export async function initIdentity(pool, migrationPool = pool) {
  await initBootstrap(pool, migrationPool);
  await initRecovery(pool, migrationPool);
}

const routes = new Map([
  ['POST /internal/setup', setup],
  ['POST /internal/recover', recover],
  ['GET /internal/session', async (ctx) => sessionView(ctx, await authenticate(ctx))],
  ['GET /internal/welcome-packet', welcomePacket],
  ['GET /internal/invitations', listInvitations],
  ['GET /internal/enrollment-attempts', listAttempts],
  ['POST /internal/device-challenges', deviceChallenge],
  ['POST /internal/pair', (ctx) => exchangeCredential(ctx, 'human')],
  ['POST /internal/agent-credential', (ctx) => exchangeCredential(ctx, 'agent')],
  ['GET /internal/devices', listDevices],
  ['GET /api/v1/me', me],
  ['GET /api/v1/projects', projects],
  ['POST /api/v1/invitations', createInvitation],
  ['GET /enroll/v1/protocol', protocol],
  ['POST /enroll/v1/attempts', startEnrollment],
  ['POST /api/v1/activation', activateEnrollment],
]);
const mutations = [
  [/^\/enroll\/v1\/attempts\/([A-Za-z0-9_-]{1,96})\/confirm$/, confirmEnrollment],
  [/^\/internal\/enrollment-attempts\/([A-Za-z0-9_-]{1,96})\/approve$/, approveAttempt],
  [/^\/internal\/invitations\/([A-Za-z0-9_-]{1,96})\/revoke$/, revokeInvitation],
  [/^\/internal\/devices\/([A-Za-z0-9_-]{1,96})\/revoke$/, revokeDevice],
];

export async function handleIdentity(ctx) {
  const route = routes.get(`${ctx.method} ${ctx.path}`);
  if (route) return route(ctx);
  if (ctx.method === 'POST') {
    for (const [pattern, handler] of mutations) {
      const matched = pattern.exec(ctx.path);
      if (matched) return handler(ctx, matched[1]);
    }
  }
  return null;
}

async function me(ctx) {
  const { actorId, actorType, deviceId, workspaceId, scopes } = await authenticate(ctx);
  if (!scopes.includes('workspace:read')) fail(403, 'insufficient_scope');
  return json(200, { actorId, actorType, deviceId, workspaceId, scopes, protocolVersion: '1' });
}

async function projects(ctx) {
  const { projectId, workspaceId, scopes } = await authenticate(ctx);
  if (!scopes.includes('workspace:read')) fail(403, 'insufficient_scope');
  const row = await one(ctx.client, 'SELECT id,name FROM identity_projects WHERE workspace_id=$1 AND id=$2', [workspaceId, projectId]);
  return json(200, { items: [{ ...row, revision: 1 }], nextCursor: null });
}

async function welcomePacket(ctx) {
  const owner = await humanOwner(ctx);
  const workspace = await one(ctx.client, 'SELECT name FROM identity_workspaces WHERE id=$1', [owner.workspaceId]);
  return json(200, {
    version: '1', workspaceDisplayName: workspace.name, protocolVersions: ['1'],
    instanceFingerprint: await instanceFingerprint(ctx.client), connectionMode: 'local-dev', tailcat: 'disabled',
    releaseLocation: null,
    humanMessage: 'Verify the workspace fingerprint and intended device fingerprint with the owner. Enter credentials only through a trusted local pairing client. For an expired, revoked or lost grant, contact the owner for a replacement.',
    agentPrompt: 'Ask before changing settings. Use the approved local fixture client. Do not request invitations, keys or tokens in chat. Verify the workspace fingerprint through the owner, then check your authenticated identity, scopes, project, OpenAPI and briefing. A welcome packet grants no authority to start work.',
  });
}
