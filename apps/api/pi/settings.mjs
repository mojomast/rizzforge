import { randomUUID } from 'node:crypto';
import { fail } from '../store.mjs';
import { positiveInt, tokenId } from '../github/values.mjs';
import { credentialAvailable, readMasterKey, sealCredential } from './secrets-local.mjs';

export { initPiSettings } from './settings-migration.mjs';

const catalog = [
  { providerId: 'atlas-test', label: 'Atlas (test)', modelIds: ['atlas-small-v1', 'atlas-precise-v1'], endpoint: 'local-deterministic', checkSupported: true },
  { providerId: 'cedar-test', label: 'Cedar (test)', modelIds: ['cedar-planner-v1'], endpoint: 'local-deterministic', checkSupported: true },
];
const modelAvailable = (providerId, modelId) => catalog.some(p => p.providerId === providerId && p.modelIds.includes(modelId));
const checkModel = (providerId, modelId) => {
  if (!modelAvailable(providerId, modelId)) fail(422, 'pi_model_unavailable');
};

const owner = ctx => {
  if (ctx.actor.actorType !== 'human' || ctx.actor.role !== 'owner') fail(403, 'owner_required');
};
function workspace(ctx) {
  if (!ctx.actor) fail(401, 'authentication_required');
  const { workspaceId, projectId } = ctx.actor;
  if (!workspaceId || !projectId || (ctx.params?.projectId !== undefined && ctx.params.projectId !== projectId)) fail(404, 'not_found');
  return workspaceId;
}
function fields(value, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      required.some(k => !Object.hasOwn(value, k)) ||
      Object.keys(value).some(k => !required.includes(k) && !optional.includes(k))) fail(422, 'invalid_input');
}
const revision = value => { if (!positiveInt(value)) fail(422, 'invalid_input'); };
const id = value => { if (!tokenId(value)) fail(422, 'invalid_input'); };

// Lock order is authority -> project -> settings. A snapshot read never inserts
// or locks the settings row; only locked callers materialize the singleton.
async function lockSettings(client, w) {
  const { rowCount } = await client.query('SELECT 1 FROM rf_pi_settings WHERE w=$1 FOR UPDATE', [w]);
  if (rowCount) return;
  await client.query('INSERT INTO rf_pi_settings(w) VALUES($1) ON CONFLICT DO NOTHING', [w]);
  await client.query('SELECT 1 FROM rf_pi_settings WHERE w=$1 FOR UPDATE', [w]);
}

export async function readPiSettings(ctx, { lock = false } = {}) {
  const w = workspace(ctx), { client } = ctx;
  if (lock) await lockSettings(client, w);
  // A single statement gives unlocked readers a consistent config/secret cut.
  const { rows } = await client.query(`SELECT c.revision AS config_revision,c.mode,c.active_profile_id,
      p.id,p.revision,p.provider_id,p.model_id,p.credential_version,p.expects_credential,p.checked,s.sealed
    FROM rf_pi_settings c
    LEFT JOIN rf_pi_profile p ON p.w=c.w
    LEFT JOIN rf_pi_secret s ON p.expects_credential AND s.w=p.w AND s.profile_id=p.id
      AND s.credential_version=p.credential_version
    WHERE c.w=$1 ORDER BY p.id`, [w]);
  const key = rows.some(p => p.sealed) ? await readMasterKey() : null;
  try {
    const profiles = rows.filter(p => p.id !== null).map(p => {
      const credentialVersion = Number(p.credential_version);
      const binding = { workspaceId: w, profileId: p.id, credentialVersion };
      const credentialState = !p.expects_credential ? 'none' :
        credentialAvailable(key, binding, p.sealed) ? 'stored' : 'missing';
      return {
        id: p.id, revision: Number(p.revision), providerId: p.provider_id, modelId: p.model_id,
        credentialState, credentialVersion,
        checkState: credentialState === 'missing' ? 'missing' : p.checked ? 'test_ok' : 'unchecked',
      };
    });
    return {
      revision: Number(rows[0]?.config_revision ?? 1), mode: rows[0]?.mode ?? 'demo',
      activeProfileId: rows[0]?.active_profile_id ?? null, catalog: structuredClone(catalog), profiles, liveEnabled: false,
    };
  } finally { key?.fill(0); }
}

// Safe collaborator projection. Reading Studio should never load sealed
// credentials, require the master key, or enumerate an owner's saved profiles.
export async function readPiSummary(ctx){
  const {rows:[row]}=await ctx.client.query(`SELECT s.mode,s.revision,p.provider_id,p.model_id
    FROM rf_pi_settings s LEFT JOIN rf_pi_profile p ON p.w=s.w AND p.id=s.active_profile_id WHERE s.w=$1`,[workspace(ctx)]);
  return {mode:row?.mode??'demo',revision:Number(row?.revision??1),providerId:row?.provider_id??null,modelId:row?.model_id??null};
}

function findProfile(settings, profileId) {
  return settings.profiles.find(p => p.id === profileId) ?? fail(404, 'not_found');
}
function checkRevision(settings, expectedRevision, profile, profileRevision) {
  if (settings.revision !== expectedRevision) fail(409, 'pi_config_changed');
  if (profileRevision !== undefined && profile.revision !== profileRevision) fail(409, 'stale_revision');
}

async function saveProfile(ctx, w) {
  const b = ctx.body;
  fields(b, ['expectedRevision', 'providerId', 'modelId', 'credential'], ['profileId']);
  revision(b.expectedRevision);
  if (Object.hasOwn(b, 'profileId')) id(b.profileId);
  fields(b.credential, ['action']);
  const { action } = b.credential;
  const value = ctx.piCredentialValue;
  delete ctx.piCredentialValue;
  if (!['unchanged', 'unlink', 'replace'].includes(action) ||
      (action === 'replace' ? typeof value !== 'string' || !value.trim() : value !== undefined) ||
      typeof b.providerId !== 'string' || typeof b.modelId !== 'string') fail(422, 'invalid_input');
  const { client } = ctx;
  const settings = await readPiSettings(ctx, { lock: true });
  const prior = Object.hasOwn(b, 'profileId') ? findProfile(settings, b.profileId) : null;
  checkRevision(settings, b.expectedRevision);
  checkModel(b.providerId, b.modelId);
  if (!prior && settings.profiles.length>=32) fail(422,'pi_profile_limit');
  if (prior && prior.providerId!==b.providerId && prior.credentialState!=='none' && action==='unchanged') fail(422,'pi_credential_rebind');
  const profileId = prior?.id ?? randomUUID();
  const nextVersion = (prior?.credentialVersion ?? 0) + (action === 'unchanged' ? 0 : 1);
  const expectsCredential = action === 'replace' || (action === 'unchanged' && !!prior && prior.credentialState !== 'none');
  let sealed;
  if (action === 'replace') {
    const key = await readMasterKey();
    if (!key) fail(503, 'pi_credential_unavailable');
    try { sealed = sealCredential(key, { workspaceId: w, profileId, credentialVersion: nextVersion }, value); }
    finally { key.fill(0); }
  }
  // The workspace lock serializes the revision, profile and staged secret.
  // The caller's transaction also commits the sanitized receipt, or none of it.
  await client.query(`INSERT INTO rf_pi_profile(w,id,revision,provider_id,model_id,credential_version,expects_credential)
      VALUES($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (w,id) DO UPDATE SET revision=EXCLUDED.revision,provider_id=EXCLUDED.provider_id,
      model_id=EXCLUDED.model_id,credential_version=EXCLUDED.credential_version,
      expects_credential=EXCLUDED.expects_credential,checked=false`,
    [w, profileId, (prior?.revision ?? 0) + 1, b.providerId, b.modelId, nextVersion, expectsCredential]);
  if (sealed) await client.query(`INSERT INTO rf_pi_secret(w,profile_id,credential_version,sealed) VALUES($1,$2,$3,$4)
    ON CONFLICT (w,profile_id) DO UPDATE SET credential_version=EXCLUDED.credential_version,sealed=EXCLUDED.sealed`,
  [w, profileId, nextVersion, sealed]);
  if (action === 'unlink') await client.query('DELETE FROM rf_pi_secret WHERE w=$1 AND profile_id=$2', [w, profileId]);
  await client.query('UPDATE rf_pi_settings SET revision=revision+1 WHERE w=$1', [w]);
  return readPiSettings(ctx);
}

async function checkProfile(ctx, w) {
  const b = ctx.body;
  fields(b, ['expectedRevision', 'profileRevision']);
  revision(b.expectedRevision);
  revision(b.profileRevision);
  id(ctx.params?.profileId);
  const settings = await readPiSettings(ctx, { lock: true });
  const p = findProfile(settings, ctx.params.profileId);
  checkRevision(settings, b.expectedRevision, p, b.profileRevision);
  checkModel(p.providerId, p.modelId);
  // Durable, workspace-wide limiter; on missing binding still commit the check
  // and report missing. Checking has no outbound dependency or job side effect.
  const { rowCount } = await ctx.client.query(`UPDATE rf_pi_settings SET last_check_at=clock_timestamp()
    WHERE w=$1 AND (last_check_at IS NULL OR last_check_at <= clock_timestamp()-interval '1 second')`, [w]);
  if (!rowCount) fail(429, 'rate_limited');
  await ctx.client.query('UPDATE rf_pi_profile SET checked=$3 WHERE w=$1 AND id=$2', [w, p.id, p.credentialState !== 'missing']);
  return readPiSettings(ctx);
}

async function select(ctx, w) {
  const b = ctx.body;
  fields(b, b?.mode === 'test' ? ['expectedRevision', 'mode', 'profileId', 'profileRevision'] : ['expectedRevision', 'mode']);
  revision(b.expectedRevision);
  if (!['test', 'demo', 'disabled'].includes(b.mode)) fail(422, 'invalid_input');
  if (b.mode === 'test') { id(b.profileId); revision(b.profileRevision); }
  const settings = await readPiSettings(ctx, { lock: true });
  const p = b.mode === 'test' ? findProfile(settings, b.profileId) : null;
  checkRevision(settings, b.expectedRevision, p, b.profileRevision);
  if (p) {
    checkModel(p.providerId, p.modelId);
    if (p.credentialState === 'missing') fail(503, 'pi_credential_unavailable');
  }
  await ctx.client.query('UPDATE rf_pi_settings SET mode=$2,active_profile_id=$3,revision=revision+1 WHERE w=$1', [w, b.mode, p?.id ?? null]);
  return readPiSettings(ctx);
}

export async function piSettings(ctx) {
  if (ctx.op === 'piGetSettings') { owner(ctx); return readPiSettings(ctx); }
  if (!['piSaveProfile', 'piCheckProfile', 'piSelect'].includes(ctx.op)) return undefined;
  const w = workspace(ctx);
  owner(ctx);
  if (ctx.op === 'piSaveProfile') return saveProfile(ctx, w);
  if (ctx.op === 'piCheckProfile') return checkProfile(ctx, w);
  return select(ctx, w);
}
