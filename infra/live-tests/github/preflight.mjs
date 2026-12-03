import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { classicRequirements, producerRoster } from '../../../apps/api/github/rules.mjs';
import { baseRef, providerId, tokenId, utc } from '../../../apps/api/github/values.mjs';

const LIMIT = 16 * 1024;
const REQUIRED_CASES = Object.freeze([
  'fresh', 'head-observed', 'head-at-provider', 'base-observed', 'base-strict', 'base-requalified',
  'retarget-observed', 'retarget-after-read', 'ci-impostor', 'ci-missing', 'review-self',
  'review-changed', 'approval-revoked', 'policy-drift', 'ambiguous',
  'identity', 'rename', 'cross-repo', 'revoke', 'rotate', 'poll-permission',
]);

// Only return static codes. Never print the inventory, path, body or parser error.
class InvalidInventory extends Error {}
const need = (condition, code) => { if (!condition) throw new InvalidInventory(code); };
const shape = (obj, keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const id = s => typeof s === 'string' && providerId(Number(s)) === s;
const slug = s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(s);
const repoName = s => typeof s === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(s);
const unique = values => new Set(values).size === values.length;
const empty = value => Array.isArray(value) && value.length === 0;
const sameSet = (value, expected) => Array.isArray(value) && value.length === expected.length &&
  unique(value) && value.every(entry => expected.includes(entry));
const poll = { metadata: 'read', pull_requests: 'read', checks: 'read' };
const permissions = {
  observer: { ...poll, administration: 'read', contents: 'read' },
  writer: { metadata: 'read', pull_requests: 'read', contents: 'write' },
  producer: { metadata: 'read', checks: 'write' },
  impostor: { metadata: 'read', checks: 'write' },
};

function parse(text) {
  let value;
  try { value = JSON.parse(text); } catch { need(false, 'invalid_json'); }
  // JSON.parse silently uses the last occurrence of a duplicate key. Scan the
  // already valid JSON for duplicate (including escaped) keys at every depth.
  const stack = [];
  for (const [part, colon] of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"\s*(:)?|[{}]/g)) {
    if (part === '{') stack.push(new Set());
    else if (part === '}') stack.pop();
    else if (colon) {
      const key = JSON.parse(part.slice(0, -1));
      const keys = stack.at(-1);
      need(!keys.has(key), 'duplicate_key');
      keys.add(key);
    }
  }
  return value;
}

// Plan validation only: no adapter/broker import, networking, subprocesses,
// environment/credential lookup, evidence dereferencing, or write operations.
export function validateInventory(text, now = Date.now()) {
  try {
    need(typeof text === 'string' && Buffer.byteLength(text) <= LIMIT, 'inventory_size');
    const inv = parse(text);
    need(shape(inv, ['schemaVersion', 'mode', 'restApiVersion', 'account', 'scope', 'repositories',
      'apps', 'people', 'controls', 'cases']) && inv.schemaVersion === 1 &&
      ['synthetic', 'registered-plan'].includes(inv.mode) && inv.restApiVersion === '2026-03-10', 'inventory_schema');
    const { account, scope, repositories, apps, people, controls, cases } = inv;
    need(shape(account, ['owner', 'ownerId', 'plan']) && slug(account.owner) && id(account.ownerId) &&
      ['organization-team', 'organization-enterprise-cloud'].includes(account.plan), 'account');
    need(shape(scope, ['workspaceId', 'projectId', 'workerPrincipalId', 'secondObserverPrincipalId']) &&
      Object.values(scope).every(tokenId) && scope.workerPrincipalId !== scope.secondObserverPrincipalId, 'scope');
    need(shape(repositories, ['positive', 'negative']), 'repositories');
    const { positive, negative } = repositories;
    const repoFields = ['id', 'name', 'private', 'disposable'];
    need(shape(positive, [...repoFields, 'renameTo', 'targetRef', 'alternateRef', 'method', 'policy']) &&
      shape(negative, repoFields) && [positive, negative].every(repo => id(repo.id) && repoName(repo.name) &&
        repo.private === true && repo.disposable === true) && positive.id !== negative.id && repoName(positive.renameTo) &&
      unique([positive.name, negative.name, positive.renameTo].map(s => s.toLowerCase())), 'repositories');
    need(baseRef(positive.targetRef) && baseRef(positive.alternateRef) && positive.targetRef !== positive.alternateRef &&
      ![positive.targetRef, positive.alternateRef].some(ref => ref.startsWith('refs/')) && positive.method === 'merge', 'branches');

    need(shape(apps, Object.keys(permissions)), 'apps');
    for (const [role, expected] of Object.entries(permissions)) {
      const app = apps[role];
      need(shape(app, ['appId', 'installationId', 'actorId', 'selection', 'repositoryIds', 'permissions', 'attribution']) &&
        [app.appId, app.installationId, app.actorId].every(id) && app.appId !== '15368' && app.selection === 'selected' &&
        sameSet(app.repositoryIds, role === 'observer' ? [positive.id, negative.id] : [positive.id]) &&
        shape(app.permissions, Object.keys(expected)) && Object.entries(expected).every(([k, v]) => app.permissions[k] === v) &&
        app.attribution === (role === 'observer' ? 'shared' : 'dedicated'), 'app_profile');
    }
    need(['appId', 'installationId', 'actorId'].every(key => unique(Object.values(apps).map(app => app[key]))), 'app_isolation');

    need(shape(people, ['authorProviderId', 'reviewerProviderId', 'approverProviderId', 'custodianProviderId', 'witnessProviderId']) &&
      Object.values(people).every(id) && unique([...Object.values(people), ...Object.values(apps).map(app => app.actorId)]), 'people');
    need(shape(controls, ['registrationRef', 'isolationReviewRef', 'cleanupRef', 'validUntil']) &&
      [controls.registrationRef, controls.isolationReviewRef, controls.cleanupRef].every(tokenId) &&
      unique([controls.registrationRef, controls.isolationReviewRef, controls.cleanupRef]) &&
      (inv.mode === 'registered-plan' ? utc(controls.validUntil) > now : controls.validUntil === null), 'controls');

    const p = positive.policy;
    const roster = producerRoster([apps.producer.appId], apps.observer.appId);
    need(shape(p, ['profile', 'protected', 'repositoryRulesets', 'activeBranchRules', 'protection', 'immutableBaseRequired']) &&
      p.profile === 'classic_strict_v1' && p.protected === true && empty(p.repositoryRulesets) && empty(p.activeBranchRules) &&
      p.immutableBaseRequired === false && roster, 'policy');
    // This is a minimal declarative shape for both planned protected branches,
    // not arbitrary/sensitive API output (no URL or extra provider metadata).
    const protection = p.protection;
    need(shape(protection, ['enforce_admins', 'allow_force_pushes', 'allow_deletions', 'required_status_checks', 'required_pull_request_reviews']) &&
      [protection.enforce_admins, protection.allow_force_pushes, protection.allow_deletions].every(flag => shape(flag, ['enabled'])) &&
      shape(protection.required_status_checks, ['strict', 'contexts', 'checks']) &&
      shape(protection.required_pull_request_reviews, ['dismiss_stale_reviews', 'require_code_owner_reviews',
        'require_last_push_approval', 'required_approving_review_count', 'bypass_pull_request_allowances']), 'policy');
    const requirements = classicRequirements(protection, roster);
    need(requirements?.requiredApprovingReviewCount === 1 && requirements.requirements.length === 1, 'policy');
    need(sameSet(cases, REQUIRED_CASES), 'case_coverage');
    return { ok: true, code: inv.mode === 'synthetic' ? 'synthetic_plan_valid' : 'registered_plan_shape_valid', liveMerge: 'blocked' };
  } catch (error) {
    return { ok: false, code: error instanceof InvalidInventory ? error.message : 'inventory_unavailable', liveMerge: 'blocked' };
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  let result = { ok: false, code: 'inventory_unreadable', liveMerge: 'blocked' };
  let file;
  try {
    if (process.argv.length !== 3) throw Error();
    file = await open(process.argv[2], constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > LIMIT) throw Error();
    const bytes = Buffer.alloc(LIMIT + 1);
    let count = 0;
    while (count < bytes.length) {
      const { bytesRead } = await file.read(bytes, count, bytes.length - count, count);
      if (!bytesRead) break;
      count += bytesRead;
    }
    if (stat.size !== count || count > LIMIT) throw Error();
    result = validateInventory(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count)));
  } catch { /* closed: print only the static error result */ }
  finally {
    if (file) await file.close().catch(() => { result = { ok: false, code: 'inventory_unreadable', liveMerge: 'blocked' }; });
  }
  console.log(JSON.stringify(result));
  process.exitCode = result.ok ? 0 : 1;
}
