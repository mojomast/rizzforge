import { checkName, decimal, providerId, sha, utc } from './values.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const shape = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const enabled = (value, expected) => shape(value, ['enabled', 'url']) && value.enabled === expected;
const empty = value => Array.isArray(value) && value.length === 0;
const actionsAppId = '15368';

export function producerRoster(values, observerAppId) {
  if (!Array.isArray(values) || values.length === 0 || values.length > 100 ||
      !Array.from(values).every(id => decimal(id) && id !== observerAppId && id !== actionsAppId) ||
      new Set(values).size !== values.length) return null;
  return Object.freeze([...values].sort());
}

// Deliberately small classic-protection profile. Unknown fields may represent new
// bypass or merge behavior; expanding the profile requires reviewing that behavior.
export function classicRequirements(protection, trustedAppIds) {
  const unsupported = ['required_linear_history', 'block_creations', 'required_conversation_resolution',
    'required_signatures', 'lock_branch', 'allow_fork_syncing'];
  if (!shape(protection, ['url', 'name', 'protection_url', 'enabled', 'enforce_admins', 'required_status_checks',
    'required_pull_request_reviews', 'restrictions', 'allow_force_pushes', 'allow_deletions', ...unsupported]) ||
      (Object.hasOwn(protection, 'enabled') && protection.enabled !== true) ||
      !enabled(protection.enforce_admins, true) || !enabled(protection.allow_force_pushes, false) ||
      !enabled(protection.allow_deletions, false) ||
      (Object.hasOwn(protection, 'restrictions') && protection.restrictions !== null) ||
      unsupported.some(key => Object.hasOwn(protection, key) && !enabled(protection[key], false))) return null;

  const reviews = protection.required_pull_request_reviews;
  if (!shape(reviews, ['url', 'dismiss_stale_reviews', 'require_code_owner_reviews', 'required_approving_review_count',
    'require_last_push_approval', 'dismissal_restrictions', 'bypass_pull_request_allowances']) ||
      reviews.dismiss_stale_reviews !== true || reviews.require_last_push_approval !== true ||
      reviews.require_code_owner_reviews !== false || !Number.isInteger(reviews.required_approving_review_count) ||
      reviews.required_approving_review_count < 1 || reviews.required_approving_review_count > 6 ||
      (Object.hasOwn(reviews, 'dismissal_restrictions') && reviews.dismissal_restrictions !== null)) return null;
  const bypass = reviews.bypass_pull_request_allowances;
  // No inference from omitted bypass data (including omitted App allowances).
  if (!shape(bypass, ['users', 'teams', 'apps']) || ![bypass.users, bypass.teams, bypass.apps].every(empty)) return null;

  const rules = protection.required_status_checks;
  if (!shape(rules, ['url', 'contexts_url', 'strict', 'contexts', 'checks']) || rules.strict !== true ||
      !Array.isArray(rules.contexts) || !Array.isArray(rules.checks) || !rules.checks.length || rules.checks.length > 99 ||
      rules.contexts.length !== rules.checks.length || !Array.from(rules.contexts).every(checkName)) return null;
  const contexts = new Set(rules.contexts);
  if (contexts.size !== rules.contexts.length) return null;
  const requirements = [];
  for (const entry of rules.checks) {
    if (!shape(entry, ['context', 'app_id']) || !contexts.delete(entry.context)) return null;
    const appId = providerId(entry.app_id);
    if (!appId || !trustedAppIds.includes(appId)) return null;
    requirements.push({ name: entry.context, appId });
  }
  requirements.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { requirements, requiredApprovingReviewCount: reviews.required_approving_review_count };
}

export function verifyRequiredRuns(requirements, runs, headSha) {
  const evidence = [];
  const selected = new Set();
  for (const { name, appId } of requirements) {
    const matches = runs.filter(run => run.name === name);
    if (matches.length !== 1) return null;
    const [run] = matches;
    if (run.appId !== appId || run.appSlug?.toLowerCase() === 'github-actions' || !run.runId ||
        selected.has(run.runId) || runs.filter(candidate => candidate.runId === run.runId).length !== 1 ||
        run.headSha !== headSha || run.status !== 'completed' || run.conclusion !== 'success') return null;
    selected.add(run.runId);
    evidence.push(Object.freeze({ name, appId, runId: run.runId }));
  }
  return Object.freeze(evidence);
}

// This is not GitHub's effective-review algorithm. Only support a complete,
// unambiguous list of exact-head approvals, at most one per non-author user.
// Never infer that a later approval supersedes any earlier decision.
export function verifyReviewSet(reviews, headSha, authorId) {
  if (!Array.isArray(reviews) || reviews.length >= 100 || !sha(headSha) || !decimal(authorId)) return null;
  const ids = new Set(), reviewers = new Set(), evidence = [];
  for (const review of reviews) {
    const { reviewId, reviewerProviderId, reviewerType, commitSha, state, submittedAt } = review ?? {};
    if (!decimal(reviewId) || ids.has(reviewId) || !decimal(reviewerProviderId) || reviewers.has(reviewerProviderId) ||
        reviewerProviderId === authorId || reviewerType !== 'User' || commitSha !== headSha ||
        state !== 'APPROVED' || !Number.isFinite(utc(submittedAt))) return null;
    ids.add(reviewId);
    reviewers.add(reviewerProviderId);
    evidence.push(Object.freeze({ reviewId, reviewerProviderId, reviewerType, commitSha, state, submittedAt }));
  }
  // Compare identity/decision, not presentation order.
  return Object.freeze(evidence.sort((a, b) => a.reviewId < b.reviewId ? -1 : a.reviewId > b.reviewId ? 1 : 0));
}
