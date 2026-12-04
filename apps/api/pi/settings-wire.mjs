// Settings wire definitions are separate from the legacy test job contract.
import Ajv from 'ajv';
import { GO_MODEL_IDS, GO_PROVIDER_ID } from '../../planner/opencode-go/models.mjs';

const id = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$' };
// Catalog model identifiers follow upstream provider naming (e.g. deepseek-v4.1-flash).
const modelId = { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$' };
const rev = { type: 'integer', minimum: 1 };
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const arr = items => ({ type: 'array', items });
const choice = (...values) => ({ enum: values });
const goProviderId = { const: GO_PROVIDER_ID };
const goModelId = choice(...GO_MODEL_IDS);
const testProviderId = { ...id, not: goProviderId };
const mutation = { oneOf: [obj({ action: choice('unchanged', 'unlink') }),
  obj({ action: { const: 'replace' }, value: { type: 'string', minLength: 1, maxLength: 4096 } })] };
const profileIdentity = { id, revision: rev, modelId };
const profile = { oneOf: [
  obj({ ...profileIdentity, providerId: testProviderId, credentialState: choice('none', 'stored', 'missing'),
    credentialVersion: { type: 'integer', minimum: 0 }, checkState: choice('unchecked', 'test_ok', 'missing') }),
  obj({ ...profileIdentity, modelId: goModelId, providerId: goProviderId, credentialState: { const: 'broker_managed' },
    credentialVersion: { const: 0 }, checkState: choice('unchecked', 'local_only'), entitlementState: { const: 'not_verified' } }),
] };
const settings = obj({ revision: rev, mode: choice('demo', 'test', 'go', 'disabled'), activeProfileId: { anyOf: [id, { type: 'null' }] },
  catalog: arr({ oneOf: [
    obj({ providerId: testProviderId, label: { type: 'string' }, modelIds: arr(modelId),
      endpoint: { const: 'local-deterministic' }, checkSupported: { type: 'boolean' } }),
    obj({ providerId: goProviderId, label: { type: 'string' }, modelIds: arr(goModelId),
      endpoint: { const: 'server-broker' }, checkSupported: { type: 'boolean' } }),
  ] }),
  profiles: arr(profile), liveEnabled: { const: false },
  // OpenCode Go is opt-in; this reports whether an operator provisioned a grant here.
  goEnabled: { type: 'boolean' } });
const save = { expectedRevision: rev, profileId: id, modelId };
const ajv = new Ajv({ strict: true });
const output = ajv.compile(settings);
export const piSettingsWire = Object.fromEntries(Object.entries({
  piGetSettings: null,
  piSaveProfile: { oneOf: [
    obj({ ...save, providerId: testProviderId, credential: mutation }, ['expectedRevision', 'providerId', 'modelId', 'credential']),
    obj({ ...save, providerId: goProviderId, modelId: goModelId }, ['expectedRevision', 'providerId', 'modelId']),
  ] },
  piCheckProfile: obj({ expectedRevision: rev, profileRevision: rev }),
  piSelect: { oneOf: [obj({ expectedRevision: rev, mode: choice('demo', 'disabled') }),
    obj({ expectedRevision: rev, mode: choice('test', 'go'), profileId: id, profileRevision: rev })] },
}).map(([operation, input]) => [operation, { validateBody: input && ajv.compile(input), output }]));
