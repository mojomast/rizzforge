import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {authorizeDraft, handleDraft} from '../../apps/api/draft-sync.mjs';
import {runDomain, transaction} from '../../apps/api/store.mjs';

export const Y = createRequire(new URL('../../apps/planner/package.json', import.meta.url))('yjs');
export const encode = bytes => Buffer.from(bytes).toString('base64url');
export const decode = bytes => Buffer.from(bytes, 'base64url');
export const note = {id: 'workshop_note', revision: 5, type: 'note', title: 'Workshop notes', content: {text: 'Published source.'}};
export const state = () => ({artifacts: {[note.id]: note}, revision: 9, approvedDigest: 'approved-snapshot', snapshots: {'approved-snapshot': {revision: 9}}});
export const alice = {actorId: 'alice', workspaceId: 'ws', projectId: 'proj', role: 'owner', actorType: 'human', scopes: ['workspace:read']};
export const bob = {...alice, actorId: 'bob', role: 'contributor'};
export const ctx = (op, actor = alice, params = {}) => ({op, actor, params: {projectId: 'proj', artifactId: note.id, ...params}});
export async function draftCall(pool, c, {key = randomUUID(), abort = false} = {}) {
  const method = c.op === 'studioDraftWrite' ? 'POST' : 'GET';
  authorizeDraft(c);
  return transaction(pool, async client => {
    const value = await runDomain({...c, client, method, path: `/internal/projects/${c.params.projectId}/artifacts/${c.params.artifactId}/draft`,
      requestId: randomUUID(), req: {headers: {'idempotency-key': key}}}, handleDraft);
    if (abort) throw Error('test rollback');
    return value;
  });
}
